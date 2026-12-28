import { db } from "./db";
import type { Scope } from "./scope";
import { semesterPhase } from "./semester-dates";
import { studentName } from "./student-name";
import { attendancePolicyInForce } from "./policies";
import { busDelayExcusedAbsence } from "./bus-delay-decisions";
import { ATTAIN_PERCENT } from "./outcomes";

// Department and leadership read models. Every query re-checks the caller's active post in SQL, so a revoked HOD,
// principal or faculty membership returns nothing even with a stale session. Counts come from records only.

export type Workload = { account: string; name: string; offerings: string[]; assignments: number; pending: number;
  awaiting: number; upcoming: number; unrecorded: number; mentees: number; upcoming_hours: number; hour_limit: number | null };

// Teaching and evaluation commitments per faculty member. `upcoming` = published classes in the next 7 days;
// `unrecorded` = published classes that ended in the last 7 days without an attendance record.
const workload = `SELECT u.id AS account,u.name,
    coalesce(array_agg(DISTINCT c.name || ' · ' || s.name ORDER BY c.name || ' · ' || s.name) FILTER (WHERE ${semesterPhase("o")}='current'),'{}') AS offerings,
    count(DISTINCT a.id)::int AS assignments,
    count(DISTINCT sub.id) FILTER (WHERE NOT EXISTS (SELECT 1 FROM grade g WHERE (g.institution_id,g.submission_id)=(sub.institution_id,sub.id)))::int AS pending,
    count(DISTINCT sub.id) FILTER (WHERE EXISTS (SELECT 1 FROM grade g WHERE (g.institution_id,g.submission_id)=(sub.institution_id,sub.id)
      AND g.published_at IS NULL AND g.superseded_at IS NULL))::int AS awaiting,
    (SELECT count(*)::int FROM class_session cs WHERE cs.institution_id=$1 AND cs.faculty_id=u.id AND cs.state='published'
      AND lower(cs.slot) BETWEEN now() AND now()+interval '7 days') AS upcoming,
    (SELECT coalesce(round(sum(extract(epoch FROM upper(cs.slot)-lower(cs.slot)))/3600.0,1),0)::float FROM class_session cs WHERE cs.institution_id=$1
      AND cs.faculty_id=u.id AND cs.state='published' AND lower(cs.slot) BETWEEN now() AND now()+interval '7 days') AS upcoming_hours,
    (SELECT l.weekly_hours::float FROM teaching_hour_limit l WHERE l.institution_id=$1 AND l.account_id=u.id) AS hour_limit,
    (SELECT count(*)::int FROM class_session cs WHERE cs.institution_id=$1 AND cs.faculty_id=u.id AND cs.state='published'
      AND upper(cs.slot) BETWEEN now()-interval '7 days' AND now()
      AND NOT EXISTS (SELECT 1 FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(cs.institution_id,cs.id))) AS unrecorded,
    (SELECT count(*)::int FROM mentor_assignment ma JOIN membership sm ON sm.institution_id=ma.institution_id AND sm.account_id=ma.student_id
      AND sm.role='student' AND sm.ended_at IS NULL WHERE ma.institution_id=$1 AND ma.mentor_id=u.id AND ma.ended_at IS NULL) AS mentees
  FROM roster r
  JOIN membership fm ON fm.institution_id=r.institution_id AND fm.account_id=r.account_id AND fm.role='faculty' AND fm.ended_at IS NULL
  JOIN "user" u ON u.id=r.account_id
  JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
  LEFT JOIN assignment a ON (a.institution_id,a.offering_id)=(o.institution_id,o.id) AND a.published_at IS NOT NULL
  LEFT JOIN submission sub ON (sub.institution_id,sub.assignment_id)=(a.institution_id,a.id)
  WHERE r.institution_id=$1 AND r.role='faculty' AND r.ended_at IS NULL`;

const hodDepartments = `SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL`;

/** DH-002 / DH-006: current faculty in the HOD's departments with their teaching and evaluation allocations. */
export async function departmentFaculty(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<Workload>(`${workload} AND c.department_id IN (${hodDepartments})
    GROUP BY u.id,u.name ORDER BY u.name`, [scope.institution, scope.account])).rows;
}

/** The department's evaluation totals, each submission once: two teachers sharing a subject both carry it in departmentFaculty. */
export async function departmentEvaluation(scope: Scope) {
  if (scope.role !== "hod") return { pending: 0, awaiting: 0 };
  return (await db.query<{ pending: number; awaiting: number }>(`SELECT coalesce(sum(w.pending),0)::int AS pending,coalesce(sum(w.awaiting),0)::int AS awaiting FROM (
      SELECT (NOT EXISTS (SELECT 1 FROM grade g WHERE (g.institution_id,g.submission_id)=(sub.institution_id,sub.id)))::int AS pending,
        EXISTS (SELECT 1 FROM grade g WHERE (g.institution_id,g.submission_id)=(sub.institution_id,sub.id) AND g.published_at IS NULL AND g.superseded_at IS NULL)::int AS awaiting
      FROM submission sub JOIN assignment a ON (a.institution_id,a.id)=(sub.institution_id,sub.assignment_id) AND a.published_at IS NOT NULL
      JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE sub.institution_id=$1 AND c.department_id IN (${hodDepartments})) w`, [scope.institution, scope.account])).rows[0];
}

/** FC-019: the caller's own commitments, from the same definition the HOD sees. */
export async function facultyWorkload(scope: Scope) {
  if (scope.role !== "faculty") return null;
  return (await db.query<Workload>(`${workload} AND r.account_id=$2 GROUP BY u.id,u.name`, [scope.institution, scope.account])).rows[0] ?? null;
}

export type SectionRoster = { offering: string; course: string; section: string; term: string; faculty: string[]; students: string[];
  classes: number; present: number; marked: number; target: number | null; target_source: string | null };

const rosterName = studentName("r.institution_id", "r.account_id");
// Attendance uses each class's latest revision only, so corrections replace rather than add to the record.
// The head's own offerings are chosen first, so the attendance of other departments' classes is never added up.
const sections = `WITH mine AS MATERIALIZED (SELECT o.* FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE o.institution_id=$1 AND c.department_id IN (${hodDepartments}) AND ${semesterPhase("o")}<>'earlier')
  SELECT o.id AS offering,c.name AS course,s.name AS section,t.name AS term,
    coalesce(array_agg(DISTINCT u.name ORDER BY u.name) FILTER (WHERE r.role='faculty'),'{}') AS faculty,
    coalesce(array_agg(DISTINCT ${rosterName} ORDER BY ${rosterName}) FILTER (WHERE r.role='student'),'{}') AS students,
    att.classes,att.present,att.marked,pt.percent AS target,pt.source AS target_source
  FROM mine o
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
  JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
  CROSS JOIN LATERAL (SELECT count(DISTINCT cs.id)::int AS classes,
      count(m.*) FILTER (WHERE m.status='present')::int AS present, count(m.*)::int AS marked
    FROM class_session cs
    JOIN LATERAL (SELECT max(revision) AS revision FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(cs.institution_id,cs.id)) lv ON lv.revision IS NOT NULL
    JOIN class_attendance_mark m ON (m.institution_id,m.session_id,m.revision)=(cs.institution_id,cs.id,lv.revision)
    WHERE (cs.institution_id,cs.offering_id)=(o.institution_id,o.id) AND cs.state IN ('published','conducted')) att
  LEFT JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.ended_at IS NULL
  LEFT JOIN "user" u ON u.id=r.account_id
  LEFT JOIN LATERAL (SELECT percent,source FROM attendance_planning_target p WHERE (p.institution_id,p.offering_id)=(o.institution_id,o.id)
    ORDER BY revision DESC LIMIT 1) pt ON true`;

/** DH-003 / DH-009: rosters by section with verified attendance (latest revision) beside the recorded planning target. */
export async function departmentSections(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<SectionRoster>(`${sections}
    GROUP BY o.id,c.name,s.name,t.name,att.classes,att.present,att.marked,pt.percent,pt.source ORDER BY c.name,s.name`,
  [scope.institution, scope.account])).rows;
}

export type DepartmentProfile = { id: string; name: string; offerings: number; faculty: number; students: number; assignments: number;
  submissions: number; results: number; present: number; marked: number };

/** LE-002: department profiles with one shared definition per measure, for comparison by leadership. */
export async function departmentComparison(scope: Scope) {
  if (scope.role !== "principal") return [];
  return (await db.query<DepartmentProfile>(`WITH att AS (SELECT c.department_id,count(*) FILTER (WHERE m.status='present')::int AS present,count(*)::int AS marked
      FROM class_session cs JOIN offering o ON (o.institution_id,o.id)=(cs.institution_id,cs.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      CROSS JOIN LATERAL (SELECT max(revision) AS revision FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(cs.institution_id,cs.id)) lv
      JOIN class_attendance_mark m ON (m.institution_id,m.session_id,m.revision)=(cs.institution_id,cs.id,lv.revision)
      WHERE cs.institution_id=$1 AND cs.state IN ('published','conducted') GROUP BY c.department_id)
    SELECT d.id,d.name,
      (SELECT count(*)::int FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE c.institution_id=d.institution_id AND c.department_id=d.id) AS offerings,
      (SELECT count(DISTINCT r.account_id)::int FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE c.institution_id=d.institution_id AND c.department_id=d.id AND r.role='faculty' AND r.ended_at IS NULL) AS faculty,
      (SELECT count(DISTINCT r.account_id)::int FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE c.institution_id=d.institution_id AND c.department_id=d.id AND r.role='student' AND r.ended_at IS NULL) AS students,
      (SELECT count(*)::int FROM assignment a JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE c.institution_id=d.institution_id AND c.department_id=d.id AND a.published_at IS NOT NULL) AS assignments,
      (SELECT count(*)::int FROM submission sub JOIN assignment a ON (a.institution_id,a.id)=(sub.institution_id,sub.assignment_id) JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE c.institution_id=d.institution_id AND c.department_id=d.id) AS submissions,
      (SELECT count(DISTINCT g.submission_id)::int FROM grade g JOIN submission sub ON (sub.institution_id,sub.id)=(g.institution_id,g.submission_id)
        JOIN assignment a ON (a.institution_id,a.id)=(sub.institution_id,sub.assignment_id) JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE c.institution_id=d.institution_id AND c.department_id=d.id AND g.published_at IS NOT NULL) AS results,
      coalesce(att.present,0) AS present, coalesce(att.marked,0) AS marked
    FROM department d
    JOIN membership pm ON pm.institution_id=d.institution_id AND pm.account_id=$2 AND pm.role='principal' AND pm.ended_at IS NULL
    LEFT JOIN att ON att.department_id=d.id
    WHERE d.institution_id=$1 ORDER BY d.name`, [scope.institution, scope.account])).rows;
}

export type EscalatedRequest = { id: string; student: string; description: string; status: string; outcome: string | null;
  handler: string | null; created_at: Date; escalated_at: Date };

/** LE-009: requests escalated to this principal by the SLA rule, with the current decision recorded by the office. */
export async function escalatedRequests(scope: Scope) {
  if (scope.role !== "principal") return [];
  return (await db.query<EscalatedRequest>(`SELECT r.id,${studentName("r.institution_id", "r.student_id", "su.name")} AS student,r.description,r.status,r.outcome,h.name AS handler,r.created_at,
      min(n.created_at) AS escalated_at
    FROM notification n
    JOIN service_request r ON r.institution_id=n.institution_id AND r.id=n.entity_id
    JOIN "user" su ON su.id=r.student_id LEFT JOIN "user" h ON h.id=r.handled_by
    JOIN membership pm ON pm.institution_id=n.institution_id AND pm.account_id=$2 AND pm.role='principal' AND pm.ended_at IS NULL
    WHERE n.institution_id=$1 AND n.recipient_id=$2 AND n.kind='escalation'
    GROUP BY r.institution_id,r.id,su.name,h.name ORDER BY (r.status IN ('submitted','in_progress')) DESC,min(n.created_at) DESC LIMIT 50`,
  [scope.institution, scope.account])).rows;
}

export type Cohort = { term: string; section: string; students: number; submissions: number; results: number; score: number | null;
  present: number; marked: number };

/** LE-003: academic indicators per term and section, using the same definitions as the department comparison.
 * `score` is the mean percentage of each submission's latest published result. */
export async function cohortProgress(scope: Scope) {
  if (scope.role !== "principal") return [];
  return (await db.query<Cohort>(`WITH latest AS (
      SELECT DISTINCT ON (g.submission_id) o.term_id,o.section_id,g.marks,a.max_marks FROM grade g
      JOIN submission sub ON (sub.institution_id,sub.id)=(g.institution_id,g.submission_id)
      JOIN assignment a ON (a.institution_id,a.id)=(sub.institution_id,sub.assignment_id)
      JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
      WHERE g.institution_id=$1 AND g.published_at IS NOT NULL ORDER BY g.submission_id,g.revision DESC),
    scored AS (SELECT term_id,section_id,count(*)::int AS results,round(avg(100.0*marks/max_marks)::numeric,1)::float8 AS score FROM latest GROUP BY term_id,section_id),
    submitted AS (SELECT o.term_id,o.section_id,count(*)::int AS submissions FROM submission sub JOIN assignment a ON (a.institution_id,a.id)=(sub.institution_id,sub.assignment_id)
      JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) WHERE o.institution_id=$1 GROUP BY o.term_id,o.section_id),
    marks AS (SELECT o.term_id,o.section_id,count(*) FILTER (WHERE m.status='present')::int AS present,count(*)::int AS marked FROM class_session cs
      JOIN offering o ON (o.institution_id,o.id)=(cs.institution_id,cs.offering_id)
      CROSS JOIN LATERAL (SELECT max(revision) AS revision FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(cs.institution_id,cs.id)) lv
      JOIN class_attendance_mark m ON (m.institution_id,m.session_id,m.revision)=(cs.institution_id,cs.id,lv.revision)
      WHERE cs.institution_id=$1 AND cs.state IN ('published','conducted') GROUP BY o.term_id,o.section_id)
    SELECT t.name AS term,s.name AS section,count(DISTINCT r.account_id)::int AS students,coalesce(max(su.submissions),0) AS submissions,
      coalesce(max(sc.results),0) AS results,max(sc.score) AS score,coalesce(max(m.present),0) AS present,coalesce(max(m.marked),0) AS marked
    FROM offering o
    JOIN membership pm ON pm.institution_id=o.institution_id AND pm.account_id=$2 AND pm.role='principal' AND pm.ended_at IS NULL
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    LEFT JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='student' AND r.ended_at IS NULL
    LEFT JOIN submitted su ON (su.term_id,su.section_id)=(t.id,s.id) LEFT JOIN scored sc ON (sc.term_id,sc.section_id)=(t.id,s.id)
    LEFT JOIN marks m ON (m.term_id,m.section_id)=(t.id,s.id)
    WHERE o.institution_id=$1
    GROUP BY t.id,t.name,s.id,s.name ORDER BY t.name,s.name`, [scope.institution, scope.account])).rows;
}

// DH-009 / LE-018: each active student's rate per course, counted exactly as SA-007 eligibility counts it: conducted classes, each
// class's latest attendance revision, absences inside an HOD-approved exception or accepted as bus-delay excused left out. NULL when every recorded class is excused.
// The rate is not rounded: 84.97% is below 85%, as in every other attendance decision.
// `courses` narrows it to the offerings (alias o) the reader may see, so a department head's page does not read the whole college.
// MATERIALIZED: the planner expects few rows here and would otherwise work the rates out again for every course.
const studentRates = (courses: string) => `classes AS MATERIALIZED (SELECT cs.id,cs.offering_id,latest.revision,(lower(cs.slot) AT TIME ZONE 'Asia/Kolkata')::date AS day
    FROM class_session cs CROSS JOIN LATERAL (SELECT max(revision) AS revision FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(cs.institution_id,cs.id)) latest
    WHERE cs.institution_id=$1 AND cs.state='conducted'
      AND cs.offering_id IN (SELECT o.id FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE o.institution_id=$1 AND ${courses})),
  rates AS (SELECT cs.offering_id,m.student_id,count(*) FILTER (WHERE m.status='present') AS present,
      count(*) FILTER (WHERE NOT (m.status='absent' AND EXISTS (SELECT 1 FROM attendance_exception e WHERE e.institution_id=m.institution_id
        AND e.student_id=m.student_id AND e.state='approved' AND cs.day BETWEEN e.starts_on AND e.ends_on)
        OR (m.status='absent' AND ${busDelayExcusedAbsence("m")}))) AS counted
    FROM classes cs JOIN class_attendance_mark m ON m.institution_id=$1 AND m.session_id=cs.id AND m.revision>=cs.revision -- the newest roll has the highest number
    GROUP BY cs.offering_id,m.student_id),
  rated AS MATERIALIZED (SELECT x.offering_id,x.student_id,CASE WHEN x.counted>0 THEN 100.0*x.present/x.counted END AS rate FROM rates x
    JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=($1,x.offering_id,x.student_id) AND r.role='student' AND r.ended_at IS NULL),
  pol AS (${attendancePolicyInForce})`;
// The minimum for offering `o`: the policy's rule for the course's scheme, else its general minimum.
const offeringMinimum = `LEFT JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
  LEFT JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(t.institution_id,t.scheme_id)
  LEFT JOIN policy_scheme_threshold st ON (st.institution_id,st.policy_id,st.version,st.scheme_id)=(o.institution_id,pol.id,pol.version,t.scheme_id)`;

export type Compliance = { offering: string; measured: number; below: number; policy: string; version: number; threshold: number;
  scheme: string | null; scheme_rule: boolean };
/** DH-009: per section, how many students with recorded classes are below the attendance minimum in force for that course,
 * using the same policy, scheme minimum, exceptions and exact comparison as the student's eligibility. Empty when no policy is approved. */
export async function sectionCompliance(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<Compliance>(`WITH ${studentRates(`c.department_id IN (${hodDepartments})`)}
    SELECT r.offering_id AS offering,count(*)::int AS measured,count(*) FILTER (WHERE r.rate < coalesce(st.threshold,pol.threshold))::int AS below,
      pol.title AS policy,pol.version,coalesce(st.threshold,pol.threshold) AS threshold,sc.name AS scheme,(st.threshold IS NOT NULL) AS scheme_rule
    FROM rated r CROSS JOIN pol JOIN offering o ON (o.institution_id,o.id)=($1,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    ${offeringMinimum}
    WHERE c.department_id IN (${hodDepartments})
    GROUP BY r.offering_id,pol.title,pol.version,pol.threshold,st.threshold,sc.name`, [scope.institution, scope.account])).rows;
}

/** Who a decision scenario covers: the principal sees the whole college; a HOD (Bible p18 scenario compare) only their departments' subjects (alias c). */
function scenarioReach(scope: Scope) {
  return scope.role === "hod"
    ? `c.department_id IN (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL)`
    : `EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL)`;
}

/** LE-018: compare a proposed attendance minimum with the one in force, per section, on the same rates as eligibility.
 * Assumptions, stated on the page: rates so far, no future classes; the proposal replaces every scheme minimum. Read-only. */
export async function thresholdScenario(scope: Scope, proposed: number) {
  if ((scope.role !== "principal" && scope.role !== "hod") || !Number.isInteger(proposed) || proposed < 1 || proposed > 100) return null;
  const { rows } = await db.query<{ course: string; section: string; measured: number; below_current: number | null; below_proposed: number; current: number | null;
    scheme_rule: boolean }>(`WITH ${studentRates(scenarioReach(scope))}
    SELECT c.name AS course,s.name AS section,count(*)::int AS measured,
      (count(*) FILTER (WHERE r.rate < coalesce(st.threshold,pol.threshold)))::int AS below_current,
      count(*) FILTER (WHERE r.rate < $3)::int AS below_proposed,max(coalesce(st.threshold,pol.threshold)) AS current,bool_or(st.threshold IS NOT NULL) AS scheme_rule
    FROM rated r JOIN offering o ON (o.institution_id,o.id)=($1,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    LEFT JOIN pol ON true ${offeringMinimum}
    WHERE ${scenarioReach(scope)}
    GROUP BY c.name,s.name ORDER BY c.name,s.name`, [scope.institution, scope.account, proposed]);
  return rows.map(r => ({ ...r, below_current: r.current === null ? null : r.below_current, scheme_rule: Boolean(r.scheme_rule) }));
}

/** Design Bible row 134: every student's rate per course · section, sorted and without names, so the scenario slider can count
 * who falls below any proposed minimum as it moves. Same rates and reach as thresholdScenario; nothing else is read. */
export async function thresholdCurves(scope: Scope) {
  if (scope.role !== "principal" && scope.role !== "hod") return [];
  return (await db.query<{ course: string; section: string; points: number[] | null }>(`WITH ${studentRates(scenarioReach(scope))}
    SELECT c.name AS course,s.name AS section,array_agg(r.rate::float8 ORDER BY r.rate) FILTER (WHERE r.rate IS NOT NULL) AS points
    FROM rated r JOIN offering o ON (o.institution_id,o.id)=($1,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE ${scenarioReach(scope)}
    GROUP BY c.name,s.name ORDER BY c.name,s.name`, [scope.institution, scope.account])).rows.map(r => ({ course: r.course, section: r.section, values: r.points ?? [] }));
}

/** LE-018: a second decision — a proposed cut-off for extra academic support. Each student's mean of their latest published results
 * per course, compared with the outcome attainment line (ATTAIN_PERCENT) and the proposed cut-off. Read-only, principal only. */
export async function supportCutoffScenario(scope: Scope, proposed: number) {
  if ((scope.role !== "principal" && scope.role !== "hod") || !Number.isInteger(proposed) || proposed < 1 || proposed > 100) return null;
  return (await db.query<{ course: string; section: string; assessed: number; below_line: number; below_proposed: number }>(`WITH latest AS (
      SELECT DISTINCT ON (g.submission_id) a.offering_id,sub.student_id,g.marks,a.max_marks FROM grade g
      JOIN submission sub ON (sub.institution_id,sub.id)=(g.institution_id,g.submission_id)
      JOIN assignment a ON (a.institution_id,a.id)=(sub.institution_id,sub.assignment_id)
      WHERE g.institution_id=$1 AND g.published_at IS NOT NULL ORDER BY g.submission_id,g.revision DESC),
    means AS (SELECT l.offering_id,l.student_id,100.0*sum(l.marks)/nullif(sum(l.max_marks),0) AS mean FROM latest l
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=($1,l.offering_id,l.student_id) AND r.role='student' AND r.ended_at IS NULL
      GROUP BY l.offering_id,l.student_id)
    SELECT c.name AS course,s.name AS section,count(*)::int AS assessed,count(*) FILTER (WHERE m.mean < ${ATTAIN_PERCENT})::int AS below_line,
      count(*) FILTER (WHERE m.mean < $3)::int AS below_proposed
    FROM means m JOIN offering o ON (o.institution_id,o.id)=($1,m.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE m.mean IS NOT NULL AND ${scenarioReach(scope)}
    GROUP BY c.name,s.name ORDER BY c.name,s.name`, [scope.institution, scope.account, proposed])).rows;
}

/** Design Bible row 134: every student's mean of latest published results per course · section, sorted and without names, for the
 * support cut-off slider. Same results, rosters and reach as supportCutoffScenario. */
export async function supportCurves(scope: Scope) {
  if (scope.role !== "principal" && scope.role !== "hod") return [];
  return (await db.query<{ course: string; section: string; points: number[] }>(`WITH latest AS (
      SELECT DISTINCT ON (g.submission_id) a.offering_id,sub.student_id,g.marks,a.max_marks FROM grade g
      JOIN submission sub ON (sub.institution_id,sub.id)=(g.institution_id,g.submission_id)
      JOIN assignment a ON (a.institution_id,a.id)=(sub.institution_id,sub.assignment_id)
      WHERE g.institution_id=$1 AND g.published_at IS NOT NULL ORDER BY g.submission_id,g.revision DESC),
    means AS (SELECT l.offering_id,l.student_id,100.0*sum(l.marks)/nullif(sum(l.max_marks),0) AS mean FROM latest l
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=($1,l.offering_id,l.student_id) AND r.role='student' AND r.ended_at IS NULL
      GROUP BY l.offering_id,l.student_id)
    SELECT c.name AS course,s.name AS section,array_agg(m.mean::float8 ORDER BY m.mean) AS points
    FROM means m JOIN offering o ON (o.institution_id,o.id)=($1,m.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE m.mean IS NOT NULL AND ${scenarioReach(scope)}
    GROUP BY c.name,s.name ORDER BY c.name,s.name`, [scope.institution, scope.account])).rows.map(r => ({ course: r.course, section: r.section, values: r.points }));
}

export type SignupApprovals = { section: string; pending: number; oldest: Date | null; decided: number };
/** AGHD-005: student sign-up requests for sections taught in the HOD's departments, decided by those sections' teachers.
 * Counts and age only: no student is named. */
export async function departmentSignupApprovals(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<SignupApprovals>(`SELECT s.name AS section,count(*) FILTER (WHERE r.state='pending')::int AS pending,
      min(r.created_at) FILTER (WHERE r.state='pending') AS oldest,
      count(*) FILTER (WHERE r.state<>'pending' AND r.decided_at > clock_timestamp()-interval '30 days')::int AS decided
    FROM signup_request r JOIN section s ON (s.institution_id,s.id)=(r.institution_id,r.section_id)
    WHERE r.institution_id=$1 AND EXISTS (SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE (o.institution_id,o.section_id)=(r.institution_id,r.section_id) AND c.department_id IN (${hodDepartments}))
      AND (r.state='pending' OR r.decided_at > clock_timestamp()-interval '30 days')
    GROUP BY s.id,s.name ORDER BY min(r.created_at) FILTER (WHERE r.state='pending') NULLS LAST,s.name LIMIT 100`, [scope.institution, scope.account])).rows;
}
