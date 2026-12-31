import { attendancePercentage, attendanceShare } from "./attendance-math";
import { courseFeedbackYear } from "./course-feedback";
import { db } from "./db";
import { dutyLabel, type Duty } from "./delegation";
import { internalScore, LOW_MARKS_PERCENT } from "./internal-marks";
import { viewerLocale } from "./locale-format";
import { rupees, stateLabels } from "./research-grants";
import type { Scope } from "./scope";
import { dateFormat } from "./time-format";

// What College OS already knows of one teacher's academic year (1 June to 31 May), counted from its own records and typed by nobody.
// Every fact says what it was counted from. A number that rests on too little says that in words and gives no share, because a college that
// has just begun to use the app would otherwise read as a teacher who did little.

export type YearFact = { key: "attendance" | "classes_held" | "courses" | "cie_pass" | "mentees" | "mentor_meetings" | "fdp_attended" | "grants" | "projects" | "papers" | "roles" | "feedback";
  label: string; /** Ready to read, for example "78%" or "4 of 5 held"; null: nothing recorded. */ value: string | null;
  /** The number itself (a share is its percent); null where nothing, or too little for a fair share, is recorded. */ count: number | null;
  /** One short sentence: what it is counted from. */ basis: string;
  /** The page behind it, when this reader may open it. */ href: string | null; items: { title: string; detail: string }[] };

/** SQL: the departments teacher `t` teaches in now, or named as their own on their profile. `$1` is the college. */
export const teacherDepartments = (t: string) => `(SELECT tc.department_id FROM roster tr JOIN offering tof ON (tof.institution_id,tof.id)=(tr.institution_id,tr.offering_id)
    JOIN course tc ON (tc.institution_id,tc.id)=(tof.institution_id,tof.course_id) WHERE tr.institution_id=$1 AND tr.account_id=${t} AND tr.role='faculty' AND tr.ended_at IS NULL
  UNION SELECT tp.department_id FROM faculty_profile tp WHERE tp.institution_id=$1 AND tp.account_id=${t} AND tp.department_id IS NOT NULL)`;

/** SQL: who may read teacher `t`'s profile and year: the teacher, the head of a department above, the principal. Nobody else, the office included.
 * `$1` college, `$2` reader, `$3` the reader's role. Both posts are read again here, so an ended one opens nothing. */
export const readsTeacher = (t: string) => `(EXISTS (SELECT 1 FROM membership tm WHERE tm.institution_id=$1 AND tm.account_id=${t} AND tm.role='faculty' AND tm.ended_at IS NULL)
  AND EXISTS (SELECT 1 FROM membership rm WHERE rm.institution_id=$1 AND rm.account_id=$2 AND rm.role=$3 AND rm.ended_at IS NULL
    AND (($3='faculty' AND rm.account_id=${t}) OR $3='principal' OR ($3='hod' AND rm.department_id IN ${teacherDepartments(t)}))))`;

/** The academic year a college-local day belongs to: the year it starts in, on 1 June. */
export const academicYearOf = (day: string) => Number(day.slice(0, 4)) - (Number(day.slice(5, 7)) < 6 ? 1 : 0);
/** "2026-27" */
export const yearLabel = (year: number) => `${year}-${String((year + 1) % 100).padStart(2, "0")}`;

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** At least this many classes, and half of those that took place, before a share is worth reading. */
const ENOUGH_CLASSES = 5;

type Row = {
  running: boolean;
  classes: { held: number; unmarked: number; cancelled: number; covered: number; present: number; marked: number };
  courses: { id: string; course: string; section: string; term: string; classes: number; students: number }[];
  marks: { offering: string; assessment: string; student: string; max_marks: number; weight: number | null; marks: number | null; absent: boolean }[];
  mentees: number; met: number; mentee_meetings: number; parent_meetings: number;
  fdp: { title: string; day: string; hours: number; state: string }[];
  grants: { title: string; state: keyof typeof stateLabels; awarded: number | null }[];
  projects: { title: string; state: string }[];
  papers: { title: string; place: string | null; year: number }[];
  roles: { role: string; what: string; n: number | null }[];
  feedback: Awaited<ReturnType<typeof courseFeedbackYear>>;
};

// $1 college, $2 reader, $3 reader's role, $4 teacher, $5 the year it starts in.
const own = "s.institution_id=$1 AND s.faculty_id=$4 AND s.teacher_pending IS NULL AND s.state<>'draft' AND s.slot && y.span AND lower(s.slot)>=lower(y.span)";
const cover = (who: string) => `EXISTS (SELECT 1 FROM class_substitution cs JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id) AND cl.state='approved'
  WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.ended_at IS NULL AND cs.substitute_id${who})`;
/** Rows as one JSON list, in the order of the named columns; none is an empty list. */
const list = (columns: string, from: string, order: string) => `coalesce((SELECT json_agg(x ORDER BY ${order}) FROM (SELECT ${columns} FROM ${from}) x),'[]'::json)`;
/** Something that ran from `starts` until `ends` (NULL: still running) and touched the year. One taken back before it began ran at no time. */
const during = (starts: string, ends: string) => `tstzrange(${starts},CASE WHEN ${ends} IS NOT NULL THEN greatest(${starts},${ends}) END,'[)') && y.span`;

const facts = `WITH y AS MATERIALIZED (SELECT i.id,i.timezone,make_date($5,6,1) AS first,make_date($5+1,6,1) AS next,
      tstzrange(make_date($5,6,1)::timestamp AT TIME ZONE i.timezone,make_date($5+1,6,1)::timestamp AT TIME ZONE i.timezone,'[)') AS span
    FROM institution i WHERE i.id=$1 AND ${readsTeacher("$4")}),
  now_ AS (SELECT y.span @> now() AS running FROM y),
  taught AS MATERIALIZED (
    SELECT s.institution_id,s.id,s.offering_id,s.state,upper(s.slot)<=now() AS over,false AS covered FROM y JOIN class_session s ON ${own}
      WHERE NOT ${cover("<>$4")} AND NOT (s.state='cancelled' AND s.change_reason IN ('Replaced by an uploaded timetable','Timetable upload undone'))
    UNION ALL SELECT s.institution_id,s.id,s.offering_id,s.state,upper(s.slot)<=now(),true FROM y JOIN class_session s ON s.institution_id=$1 AND s.state<>'draft' AND lower(s.slot)<@y.span
      WHERE s.id IN (SELECT mine.session_id FROM class_substitution mine WHERE mine.institution_id=$1 AND mine.substitute_id=$4 AND mine.ended_at IS NULL) AND ${cover("=$4")}),
  -- A subject is the teacher's own by a class of theirs in the year, not by covering one; in the running year also by being on its list.
  handled AS MATERIALIZED (SELECT DISTINCT s.offering_id FROM y JOIN class_session s ON ${own} AND s.state<>'cancelled'
    UNION SELECT r.offering_id FROM roster r,now_ WHERE now_.running AND r.institution_id=$1 AND r.account_id=$4 AND r.role='faculty' AND r.ended_at IS NULL)
  SELECT now_.running,
    (SELECT json_build_object('held',count(*) FILTER (WHERE t.state='conducted'),'unmarked',count(*) FILTER (WHERE t.state='published' AND t.over),
        'cancelled',count(*) FILTER (WHERE t.state='cancelled' AND t.over),'covered',count(*) FILTER (WHERE t.state='conducted' AND t.covered),
        'present',coalesce(sum(k.present),0),'marked',coalesce(sum(k.marked),0)) FROM taught t
      LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE m.status='present') AS present,count(*) AS marked FROM class_attendance_mark m WHERE t.state='conducted' AND (m.institution_id,m.session_id)=(t.institution_id,t.id)
        AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(t.institution_id,t.id))) k ON true) AS classes,
    ${list(`o.id,c.name AS course,sec.name AS section,tm.name AS term,(SELECT count(*) FROM taught t WHERE t.offering_id=o.id AND t.state='conducted') AS classes,
        (SELECT count(*) FROM roster r WHERE r.institution_id=$1 AND r.offering_id=o.id AND r.role='student' AND r.ended_at IS NULL) AS students`,
      `handled h JOIN offering o ON o.institution_id=$1 AND o.id=h.offering_id JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id) JOIN academic_term tm ON (tm.institution_id,tm.id)=(o.institution_id,o.term_id)`, "course,section,id")} AS courses,
    ${list("a.offering_id AS offering,a.id AS assessment,m.student_id AS student,a.max_marks,a.weight,m.marks::float8 AS marks,m.absent",
      `internal_assessment a JOIN handled h ON h.offering_id=a.offering_id CROSS JOIN LATERAL (SELECT DISTINCT ON (im.student_id) im.student_id,im.marks,im.absent FROM internal_mark im
          WHERE im.institution_id=$1 AND im.assessment_id=a.id ORDER BY im.student_id,im.revision DESC) m
        WHERE a.institution_id=$1 AND a.published_at IS NOT NULL AND coalesce(a.held_on,(a.published_at AT TIME ZONE y.timezone)::date)>=y.first
          AND coalesce(a.held_on,(a.published_at AT TIME ZONE y.timezone)::date)<y.next`, "offering,assessment")} AS marks,
    (SELECT count(DISTINCT a.student_id)::int FROM mentor_assignment a WHERE a.institution_id=$1 AND a.mentor_id=$4 AND ${during("a.started_at", "a.ended_at")}) AS mentees,
    (SELECT json_build_array(count(*),count(DISTINCT a.student_id)) FROM proctor_meeting p JOIN mentor_assignment a ON (a.institution_id,a.id)=(p.institution_id,p.assignment_id)
      WHERE p.institution_id=$1 AND a.mentor_id=$4 AND p.met_on>=y.first AND p.met_on<y.next) AS met_pair,
    ((SELECT count(*) FROM parent_teacher_meeting p WHERE p.institution_id=$1 AND p.scheduled_by=$4 AND p.cancelled_at IS NULL AND p.starts_at<@y.span AND p.starts_at<=now()
        AND EXISTS (SELECT 1 FROM parent_teacher_outcome po WHERE (po.institution_id,po.meeting_id)=(p.institution_id,p.id)))
      +(SELECT count(*) FROM guardian_meeting g WHERE g.institution_id=$1 AND g.faculty_id=$4 AND g.starts_at<@y.span AND g.attendance_recorded_at IS NOT NULL))::int AS parent_meetings,
    -- Training and funding: only what this reader's own pages show them (lib/faculty-records.ts, lib/research-grants.ts).
    ${list("r.title,to_char(r.completed_on,'YYYY-MM-DD') AS day,r.hours::float8 AS hours,r.state",
      `development_record r WHERE r.institution_id=$1 AND r.faculty_id=$4 AND r.state<>'returned' AND r.completed_on>=y.first AND r.completed_on<y.next
        AND ($2=$4 OR $3='hod' AND EXISTS (SELECT 1 FROM membership vh WHERE vh.institution_id=$1 AND vh.account_id=$2 AND vh.role='hod' AND vh.ended_at IS NULL AND vh.department_id=r.department_id))`, "day DESC,title")} AS fdp,
    ${list("g.title,g.state,g.awarded_paise::float8 AS awarded", `grant_application g WHERE g.institution_id=$1 AND g.applicant_id=$4 AND g.state NOT IN ('draft','withdrawn')
      AND (g.created_at<@y.span OR EXISTS (SELECT 1 FROM grant_step gs WHERE gs.institution_id=$1 AND gs.application_id=g.id AND gs.action IN ('submitted','awarded') AND gs.at<@y.span))
      AND ($2=$4 OR $3='hod' AND EXISTS (SELECT 1 FROM membership vh WHERE vh.institution_id=$1 AND vh.account_id=$2 AND vh.role='hod' AND vh.ended_at IS NULL AND vh.department_id=g.department_id) AND EXISTS (SELECT 1 FROM grant_step gh WHERE gh.institution_id=$1 AND gh.application_id=g.id AND gh.action='submitted')
        OR $3='principal' AND EXISTS (SELECT 1 FROM grant_step gh WHERE gh.institution_id=$1 AND gh.application_id=g.id AND gh.action='hod_approved'))`, "title")} AS grants,
    -- A project shared only with its department stays there: a head of another department and the principal do not learn of it here either.
    ${list("p.title,p.state", `research_project p WHERE p.institution_id=$1 AND p.lead_id=$4 AND p.state IN ('approved','completed') AND p.created_at<upper(y.span)
      AND (p.state='approved' OR EXISTS (SELECT 1 FROM research_milestone rm WHERE rm.institution_id=$1 AND rm.project_id=p.id AND rm.done_at>=lower(y.span)))
      AND ($2=$4 OR p.disclosure='institution' OR ($3='hod' AND p.department_id IN (SELECT hm.department_id FROM membership hm WHERE hm.institution_id=$1 AND hm.account_id=$2 AND hm.role='hod' AND hm.ended_at IS NULL)))`, "title")} AS projects,
    ${list("w.title,w.place,w.year,w.month", `faculty_work_item w WHERE w.institution_id=$1 AND w.account_id=$4 AND w.kind IN ('journal','conference','book')
      AND w.year-(coalesce(w.month,6)<6)::int=$5`, "year DESC,month DESC NULLS LAST,title")} AS papers,
    ${list("z.role,z.what,z.n", `(
        SELECT 1 AS at,'Head of department' AS role,d.name AS what,NULL::int AS n FROM membership m JOIN department d ON (d.institution_id,d.id)=(m.institution_id,m.department_id)
          WHERE now_.running AND m.institution_id=$1 AND m.account_id=$4 AND m.role='hod' AND m.ended_at IS NULL
        UNION ALL SELECT 2,'Class mentor',s.name,NULL FROM section_mentor sm JOIN section s ON (s.institution_id,s.id)=(sm.institution_id,sm.section_id)
          WHERE sm.institution_id=$1 AND sm.account_id=$4 AND ${during("sm.assigned_at", "sm.ended_at")}
        UNION SELECT 3,CASE cg.kind WHEN 'advisor' THEN 'Club adviser' WHEN 'lead' THEN 'Club lead' ELSE 'Club officer' END,p.name,NULL FROM club_grant cg JOIN club_proposal p ON (p.institution_id,p.id)=(cg.institution_id,cg.club_id)
          WHERE cg.institution_id=$1 AND cg.account_id=$4 AND ${during("cg.valid_from", "least(cg.ended_at,cg.valid_until)")}
        UNION ALL SELECT 4,'Service activity coordinator',v.title,NULL FROM service_activity v WHERE v.institution_id=$1 AND v.coordinator_id=$4 AND v.coordinator_role='faculty' AND v.starts_on<y.next AND v.ends_on>=y.first
        UNION ALL SELECT 5,'Invigilator','',count(DISTINCT q.slot)::int FROM (SELECT e.slot FROM exam_sitting e WHERE e.institution_id=$1 AND e.invigilator_id=$4 AND e.state='published'
            UNION ALL SELECT v.slot FROM exam_seating_invigilator v WHERE v.institution_id=$1 AND v.account_id=$4 AND v.live) q WHERE lower(q.slot)<@y.span AND upper(q.slot)<=now() HAVING count(*)>0
        UNION SELECT 6,'duty:'||d.duty,'',NULL FROM delegation d WHERE d.institution_id=$1 AND d.delegate_id=$4 AND d.starts_at<=now() AND ${during("d.starts_at", "least(d.expires_at,d.revoked_at)")}
        UNION SELECT 7,'In charge of',cr.name,NULL FROM resource_custodian rc JOIN campus_resource cr ON (cr.institution_id,cr.id)=(rc.institution_id,rc.resource_id)
          WHERE rc.institution_id=$1 AND rc.account_id=$4 AND ${during("rc.starts_at", "least(rc.ends_at,rc.revoked_at)")}
        UNION SELECT 8,'Office desk',sd.desk,NULL FROM service_desk_member sd WHERE sd.institution_id=$1 AND sd.account_id=$4 AND ${during("sd.added_at", "sd.removed_at")}
        -- These two are kept without dates, so they are known only for the running year.
        UNION ALL SELECT 9,'Bus route teacher',rt.label,NULL FROM transport_route_teacher tt JOIN transport_route rt ON (rt.institution_id,rt.id)=(tt.institution_id,tt.route_id) WHERE now_.running AND tt.institution_id=$1 AND tt.faculty_id=$4
        UNION ALL SELECT 10,'Team coach',st.name,NULL FROM sport_team st WHERE now_.running AND st.institution_id=$1 AND st.coach_id=$4) z`, "role,what")} AS roles
  FROM y,now_`;

const TEACHER = /^.{1,100}$/;

/** What College OS already knows of one teacher's academic year (1 June to 31 May; `year` is the year it starts). Only for the teacher, the head
 * of a department they teach in or chose, and the principal; null for anyone else. */
export async function teachingYear(scope: Scope, teacher: string, year: number): Promise<{ teacher: string; year: number; facts: YearFact[] } | null> {
  if (!["faculty", "hod", "principal"].includes(scope.role) || !Number.isInteger(year) || year < 2000 || year > 2100 || !TEACHER.test(teacher)) return null;
  const { rows: [row] } = await db.query<Omit<Row, "met" | "mentee_meetings" | "feedback"> & { met_pair: [number, number] }>(facts, [scope.institution, scope.account, scope.role, teacher, year]);
  if (!row) return null;
  const [mentee_meetings, met] = row.met_pair, feedback = await courseFeedbackYear(scope, teacher, year);
  return { teacher, year, facts: read({ ...row, mentee_meetings, met, feedback }, scope, teacher, year) };
}

function read(r: Row, scope: Scope, teacher: string, year: number): YearFact[] {
  const query = new URLSearchParams({ institution: scope.institution, role: scope.role }).toString();
  const mine = scope.role === "faculty", head = scope.role === "hod";
  const page = (allowed: boolean, path: string, part = "") => allowed ? `${path}?${query}${part}` : null;
  const profile = `/teacher-profile?${query}${mine ? "" : `&teacher=${encodeURIComponent(teacher)}`}&year=${year}`;

  const { held, unmarked, cancelled, covered, present, marked } = r.classes, took = held + unmarked, planned = took + cancelled;
  const fewClasses = held < ENOUGH_CLASSES || held * 2 < took;
  const classes: YearFact = { key: "classes_held", label: "Classes held", count: planned ? held : null, href: page(mine || head, "/overview"),
    // Without a roll nobody knows whether the class took place, so those are never called missed.
    value: !planned ? null : unmarked * 2 > took ? `Attendance taken in ${held} of ${took}` : `${held} of ${planned} held`,
    basis: !planned ? "No classes on the timetable so far this year." : unmarked
      ? `Held means attendance was taken in College OS. ${some(unmarked, "class has", "classes have")} no attendance here, so this may count too few.`
      : "Classes on the timetable so far this year. Held means attendance was taken.",
    items: planned ? [{ title: "Attendance taken", detail: some(held, "class", "classes") }, ...unmarked ? [{ title: "No attendance taken in College OS", detail: some(unmarked, "class", "classes") }] : [],
      ...cancelled ? [{ title: "Cancelled", detail: some(cancelled, "class", "classes") }] : [], ...covered ? [{ title: "Taken for a colleague", detail: some(covered, "class", "classes") }] : []] : [] };
  const share = attendanceShare(present, marked);
  const attendance: YearFact = { key: "attendance", label: "Student attendance", href: classes.href, items: [],
    value: share === null ? null : fewClasses ? `Marked for ${held} of ${some(took, "class", "classes")}` : `${attendancePercentage(present, marked)}%`, count: fewClasses ? null : share,
    basis: share === null ? "No attendance taken in College OS this year." : fewClasses ? `Too few for a fair share: attendance is marked for ${held} of ${some(took, "class", "classes")}.`
      : `Students present, out of all marks in ${some(held, "class", "classes")}${unmarked ? `. ${unmarked} more ${unmarked === 1 ? "has" : "have"} no attendance here` : ""}.` };

  const subjects = new Set(r.courses.map(c => c.course)).size, places = r.courses.reduce((n, c) => n + c.students, 0);
  const courses: YearFact = { key: "courses", label: "Subjects taught", value: r.courses.length ? `${some(subjects, "subject")}, ${some(r.courses.length, "class", "classes")}` : null,
    count: r.courses.length ? subjects : null, basis: r.courses.length ? "Subjects on the timetable or the subject list this year." : "No subject given in College OS this year.",
    href: page(mine, "/timetable") ?? page(head, "/subjects"), items: r.courses.map(c => ({ title: `${c.course} · ${c.section}`, detail: `${c.term}, ${some(c.classes, "class", "classes")} held` })) };

  const scored = new Map<string, Row["marks"]>();
  for (const m of r.marks) { const key = `${m.offering} ${m.student}`; scored.set(key, [...scored.get(key) ?? [], m]); }
  const results = [...scored].map(([key, marks]) => ({ offering: key.slice(0, 36), score: internalScore(marks) })).filter(x => x.score.percent !== null);
  const passed = (rows: typeof results) => rows.filter(x => (x.score.weighted ?? x.score.percent!) >= LOW_MARKS_PERCENT).length;
  const all = Math.max(places, results.length), fewMarks = results.length * 2 < all, tests = new Set(r.marks.map(m => m.assessment)).size;
  const cie: YearFact = { key: "cie_pass", label: "Internal marks", href: page(mine || head, "/marks"),
    value: !results.length ? null : fewMarks ? `Published for ${results.length} of ${all}` : `${Math.round(100 * passed(results) / results.length)}% passing`,
    count: !results.length || fewMarks ? null : Math.round(100 * passed(results) / results.length),
    basis: !results.length ? "No internal marks published this year." : fewMarks ? `Too few for a fair share: marks are published for ${results.length} of ${all}, one for each student in each subject.`
      : `Students with ${LOW_MARKS_PERCENT}% or more, from ${some(tests, "published test")} and ${some(results.length, "result")}, one for each student in each subject.`,
    items: r.courses.flatMap(c => { const rows = results.filter(x => x.offering === c.id); return rows.length ? [{ title: `${c.course} · ${c.section}`, detail: `${passed(rows)} of ${rows.length} passing` }] : []; }) };

  const met = r.mentee_meetings + r.parent_meetings, checked = r.fdp.filter(x => x.state === "verified"), waiting = r.fdp.length - checked.length;
  const hours = checked.reduce((n, x) => n + x.hours, 0), awarded = r.grants.filter(g => g.state === "awarded"), money = awarded.reduce((n, g) => n + (g.awarded ?? 0), 0);
  const waits = waiting ? ` ${waiting} more ${waiting === 1 ? "waits" : "wait"} for that check.` : "";
  return [courses, classes, attendance, cie,
    { key: "mentees", label: "Students mentored", value: r.mentees ? some(r.mentees, "student") : null, count: r.mentees || null, items: [],
      basis: r.mentees ? "Students paired with this mentor at any time this year." : "No students given to mentor this year.", href: page(mine, "/mentoring") ?? page(head, "/mentoring/diary") },
    { key: "mentor_meetings", label: "Mentor meetings", value: met ? some(met, "meeting") : null, count: met || null, href: page(mine || head, "/mentoring/diary"),
      basis: met ? `Written in the proctor diary, with ${r.met} of ${some(r.mentees, "student")}, and meetings with parents.` : "No meeting written in the proctor diary this year.",
      items: [...r.mentee_meetings ? [{ title: "With students", detail: some(r.mentee_meetings, "meeting") }] : [], ...r.parent_meetings ? [{ title: "With parents", detail: some(r.parent_meetings, "meeting") }] : []] },
    { key: "fdp_attended", label: "Training and development", value: checked.length ? `${some(hours, "hour")} in ${some(checked.length, "programme")}` : null, count: checked.length || null,
      basis: `${checked.length ? "Checked by a head of department." : waiting ? "Nothing checked by a head of department yet." : mine ? "No training recorded this year." : "No training this year that your own pages show you."}${waits}`,
      href: page(mine || head, "/growth", "#dev-title"), items: checked.map(x => ({ title: x.title, detail: `${some(x.hours, "hour")}, finished ${dateFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${x.day}T00:00:00Z`))}` })) },
    { key: "grants", label: "Research funding", value: r.grants.length ? `${some(r.grants.length, "application")}${awarded.length ? `, ${rupees(money)} awarded` : ""}` : null, count: r.grants.length || null,
      basis: r.grants.length ? "Applications sent or awarded this year." : mine ? "No funding application sent this year." : "No funding application this year that your own pages show you.", href: page(true, "/growth"),
      items: r.grants.map(g => ({ title: g.title, detail: `${stateLabels[g.state]}${g.awarded ? `, ${rupees(g.awarded)}` : ""}` })) },
    { key: "projects", label: "Research projects", value: r.projects.length ? some(r.projects.length, "project") : null, count: r.projects.length || null,
      basis: r.projects.length ? `Led and approved, running this year.${mine ? "" : " Projects kept inside their department are shown only there."}` : mine ? "No approved project led this year." : "No approved project shared with you this year.",
      href: page(true, "/growth", "#research-title"), items: r.projects.map(p => ({ title: p.title, detail: p.state === "completed" ? "Completed" : "Running" })) },
    { key: "papers", label: "Papers and books", value: r.papers.length ? some(r.papers.length, "entry", "entries") : null, count: r.papers.length || null,
      basis: r.papers.length ? "Added by the teacher on their profile." : "Nothing added on the profile for this year.", href: `${profile}#work`,
      items: r.papers.map(p => ({ title: p.title, detail: [p.place, p.year].filter(Boolean).join(", ") })) },
    { key: "roles", label: "Other duties", value: r.roles.length ? some(r.roles.length, "duty", "duties") : null, count: r.roles.length || null, href: null,
      basis: r.roles.length ? "Duties given in College OS during this year." : "No other duty given in College OS this year.",
      items: r.roles.map(x => ({ title: x.role.startsWith("duty:") ? dutyLabel[x.role.slice(5) as Duty] : x.role, detail: x.n ? some(x.n, "exam sitting") : x.what })) },
    { key: "feedback", label: "Student feedback", value: r.feedback ? `${r.feedback.favourable}% say it goes well` : null, count: r.feedback?.favourable ?? null, href: page(true, "/feedback"), items: [],
      basis: r.feedback ? `${some(r.feedback.answers, "answer")} without names, from ${some(r.feedback.courses, "class round")} that ${r.feedback.courses === 1 ? "has" : "have"} closed.` : "No feedback round with enough answers this year." },
  ];
}
