import { cache } from "react";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { classesNeeded, classesSpare, meetsMinimum, termPlan } from "./attendance-math";
import { holidayOn, notReplaced } from "./academic-day";
import { batchVisible } from "./lab-batches";
import { semesterJoin } from "./semester-dates";
import { ownEligibility, statusLabels, type Status } from "./see-eligibility";

// Attendance insights for every role, from conducted classes' latest marks (db/930 views). Each subject is measured against its
// planning target when the office set one, else the college minimum (built-in 85%, VTU 2022 regulation 3.7). Present marks over recorded marks, as the
// student's Today page has always counted; formal eligibility (exceptions, excused absences) stays in lib/policies.ts.

export const BUILT_IN_MINIMUM = 85;
export const isBelow = (present: number, recorded: number, target: number) => recorded > 0 && 100 * present < target * recorded;

/** What to tell someone about one subject, in plain words. */
export function standingAdvice(present: number, recorded: number, target: number) {
  if (!recorded) return "No classes recorded yet.";
  const needed = classesNeeded(present, recorded, target);
  if (needed === null) return `${target}% can no longer be reached this term.`;
  if (needed > 0) return `Attend the next ${needed} class${needed === 1 ? "" : "es"} to reach ${target}%.`;
  const spare = classesSpare(present, recorded, target);
  return spare ? `You can miss ${spare} class${spare === 1 ? "" : "es"} and stay at ${target}% or above.` : `At ${target}% or above. Missing the next class would take you below.`;
}

/**
 * What a student should do for one subject in the rest of the term, in plain words. `minimum` is the exam rule (null: none set);
 * `remaining` the classes still scheduled (null: the rest of the term's timetable is not published). Present and counted are the
 * exam's figures: absences excused by an approved exception or bus delay are not counted.
 */
export function termAdvice(present: number, counted: number, remaining: number | null, minimum: number | null, floor: number | null) {
  if (minimum === null) return "The college hasn't set the attendance rule for this course's exam yet, so there is no number to aim for.";
  if (remaining === null) {
    const unpublished = "The rest of this term's timetable isn't published yet, so";
    if (!counted || meetsMinimum(present, counted, minimum)) return `${unpublished} the classes left can't be counted. ${!counted ? "No classes are counted yet." : `Right now you are at or above ${minimum}%.`}`;
    const needed = classesNeeded(present, counted, minimum);
    return needed === null ? `You have missed a class, so ${minimum}% can't be reached any more. Talk to your teacher ${floor !== null && floor < minimum ? "about condonation" : "or mentor now"}.`
      : `${unpublished} this counts classes in a row from now: attend the next ${needed === 1 ? "class" : `${needed} classes`} to reach ${minimum}%.`;
  }
  const plan = termPlan(present, counted, remaining, minimum);
  if (plan.best === null) return "No classes are recorded or scheduled for this course yet.";
  const s = (n: number) => `${n} class${n === 1 ? "" : "es"}`;
  if (plan.attend === null) {
    const condonable = floor !== null && floor < minimum && 100 * (present + remaining) >= floor * (counted + remaining);
    const next = condonable ? "Talk to your teacher about condonation." : floor === null ? `That is below the ${minimum}% minimum. Talk to your teacher or mentor now.`
      : `That is below the ${floor}% the college can condone. Talk to your teacher or mentor now.`;
    return remaining ? `Even attending all ${s(remaining)} left gets you only ${plan.best}%. ${next}` : `No more classes are scheduled this term, so you finish at ${plan.best}%. ${next}`;
  }
  if (!remaining) return `No more classes are scheduled this term. You finish at or above ${minimum}%.`;
  if (!plan.attend) return `You stay at ${minimum}% or above even if you miss all ${s(remaining)} left.`;
  return `Attend at least ${plan.attend} of the next ${s(remaining)} to reach ${minimum}%. ${plan.miss ? `You are safe even if you miss ${plan.miss}.` : "You can't miss any."}`;
}

export type AttendancePlan = { offering_id: string; course: string; present: number; counted: number; excused: number; minimum: number | null;
  minimum_source: string | null; remaining: number | null; advice: string;
  /** Of the classes left, those inside an approved exception: an absence there is not counted, so it makes no other absence possible. */ excused_ahead?: number;
  /** Classes that are over and have no attendance yet: in none of the figures. */ unmarked?: number;
  /** From the same eligibility row: its verdict, whether the department head froze the list, and whether condonation can be asked for now. */
  status: Status | null; frozen: boolean; can_ask_condonation: boolean };

/**
 * The student's plan for each course they are on now. Present, counted and the minimum come from the SEE eligibility read model
 * (lib/see-eligibility.ts), so this page and the eligibility page apply one rule; a course whose scheme has no exam rule falls back
 * to the minimum the college saved, never to a built-in number. The classes left are this term's published classes that have not started yet
 * (from now; dates are college-local) to the term end, not cancelled and not on a holiday, for the student's own lab batch. They are only
 * counted when the term end is set, no class of the term is still a draft, and the published timetable reaches the term's last week.
 */
export async function studentAttendancePlans(scope: Scope): Promise<AttendancePlan[]> {
  if (scope.role !== "student") return [];
  const [courses, minimum, schedule] = await Promise.all([ownEligibility(scope), attendanceMinimum(scope), db.query<{ offering_id: string; remaining: number | null; excused_ahead: number; unmarked: number }>(`
    SELECT o.id AS offering_id,CASE WHEN e.ends_on IS NULL THEN NULL WHEN d.today>e.ends_on THEN 0
        WHEN bool_or(s.state='draft' AND l.day BETWEEN d.today AND e.ends_on) OR coalesce(max(l.day) FILTER (WHERE s.state<>'draft'),'-infinity'::date)<e.ends_on-6 THEN NULL
        ELSE count(*) FILTER (WHERE s.state='published' AND lower(s.slot)>=clock_timestamp() AND l.day<=e.ends_on AND ${holidayOn("l.day")} IS NULL)::int END AS remaining,
        count(*) FILTER (WHERE s.state='published' AND upper(s.slot)>clock_timestamp() AND coalesce(l.day<=e.ends_on,true) AND ${holidayOn("l.day")} IS NULL AND EXISTS (SELECT 1 FROM attendance_exception x
          WHERE x.institution_id=$1 AND x.student_id=$2 AND x.state='approved' AND l.day BETWEEN x.starts_on AND x.ends_on))::int AS excused_ahead,
        count(*) FILTER (WHERE s.state='published' AND upper(s.slot)<=clock_timestamp() AND coalesce(l.day<=e.ends_on,true) AND ${holidayOn("l.day")} IS NULL)::int AS unmarked
    FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) JOIN institution i ON i.id=o.institution_id ${semesterJoin("o")}
    CROSS JOIN LATERAL (SELECT least(t.ends_on,w.last_day) AS ends_on) e
    CROSS JOIN LATERAL (SELECT (clock_timestamp() AT TIME ZONE i.timezone)::date AS today) d
    LEFT JOIN class_session s ON (s.institution_id,s.offering_id)=(o.institution_id,o.id) AND ${notReplaced("s")} AND ${batchVisible("s", "$2")}
    LEFT JOIN LATERAL (SELECT (lower(s.slot) AT TIME ZONE i.timezone)::date AS day) l ON true
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL
    GROUP BY o.id,e.ends_on,d.today`, [scope.institution, scope.account])]);
  const left = new Map(schedule.rows.map(r => [r.offering_id, r]));
  // Subjects of an earlier semester have nothing left to plan; the exam eligibility page keeps showing them.
  return courses.filter(course => course.phase === "current").flatMap(course => course.rows.map(row => {
    const rule = course.rule;
    const percent = rule ? rule.attendance_min_percent : minimum.builtIn ? null : minimum.percent;
    const source = rule ? `the exam rule for ${rule.scheme}${rule.confirmed ? "" : ", not yet confirmed by the college"}` : percent === null ? null : "the college minimum";
    const term = left.get(course.offering_id), remaining = term?.remaining ?? null;
    return { offering_id: course.offering_id, course: course.course, present: row.present, counted: row.counted, excused: row.excused, minimum: percent,
      minimum_source: source, remaining, excused_ahead: term?.excused_ahead ?? 0, unmarked: term?.unmarked ?? 0, status: row.status, frozen: !!course.frozen, can_ask_condonation: row.status === "condonable" && !row.condonation && !course.frozen,
      advice: course.frozen ? `The department head has frozen this course's exam eligibility list${row.status ? `: ${statusLabels[row.status]}` : ""}.`
        : termAdvice(row.present, row.counted, remaining, percent, rule ? rule.condonation_floor_percent : null) };
  }));
}

// cache(): a page's attendance panel, charts and plans ask for these with the same scope; each runs once per render.
export const attendanceMinimum = cache(async function attendanceMinimum(scope: Scope) {
  const { rows: [row] } = await db.query<{ percent: number; revision: number }>(
    "SELECT percent,revision FROM attendance_minimum WHERE institution_id=$1 ORDER BY revision DESC LIMIT 1", [scope.institution]);
  return row ? { ...row, builtIn: false } : { percent: BUILT_IN_MINIMUM, revision: 0, builtIn: true };
});

const minimumInput = z.object({ percent: z.coerce.number().int().min(1).max(100), revision: z.coerce.number().int().min(0).max(2147483646) });
const editors = ["admin", "hod", "principal"];

/** The office, a department head or the principal sets the college minimum. Audited (metadata only); a stale revision is refused. */
export async function saveAttendanceMinimum(scope: Scope, raw: unknown) {
  const input = minimumInput.parse(raw);
  const denied = () => new WorkflowError("Only the office, a department head or the principal can change the attendance minimum.");
  if (!editors.includes(scope.role)) throw denied();
  await transaction(async client => {
    const member = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw denied();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`attendance-minimum:${scope.institution}`]);
    const { rows: [current] } = await client.query<{ revision: number }>(
      "SELECT coalesce(max(revision),0) AS revision FROM attendance_minimum WHERE institution_id=$1", [scope.institution]);
    if (current.revision !== input.revision) throw new WorkflowError("The attendance minimum changed. Refresh and review the current value.");
    await client.query("INSERT INTO attendance_minimum (institution_id,revision,percent,actor_id) VALUES ($1,$2,$3,$4)",
      [scope.institution, input.revision + 1, input.percent, scope.account]);
    await audit(client, scope, scope.institution, "attendance.minimum", input.revision + 1);
  });
}

const active = (role: string) => `EXISTS (SELECT 1 FROM membership am WHERE am.institution_id=$1 AND am.account_id=$2 AND am.role='${role}' AND am.ended_at IS NULL)`;
// Which offerings and students each role may see. Aliases: o offering, c course, r the student's active roster row.
const reach = {
  student: `${active("student")} AND r.account_id=$2`,
  teacher: `${active("faculty")} AND EXISTS (SELECT 1 FROM roster f WHERE f.institution_id=$1 AND f.offering_id=o.id AND f.account_id=$2
    AND f.role='faculty' AND f.ended_at IS NULL)`,
  mentor: `${active("faculty")} AND EXISTS (SELECT 1 FROM section_mentor sm WHERE sm.institution_id=$1 AND sm.section_id=o.section_id
    AND sm.account_id=$2 AND sm.ended_at IS NULL)`,
  hod: `c.department_id IN (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL)`,
  principal: active("principal"),
  office: active("admin"),
} as const;
type Reach = keyof typeof reach;

export type Standing = { student: string; name: string; offering: string; course: string; section: string; department: string;
  present: number; recorded: number; target: number; college_minimum: boolean };
export type Week = { student: string; offering: string; week: string; present: number; recorded: number };

const scoped = `FROM roster r JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,'student') AND m.ended_at IS NULL
  JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
  JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
  -- Once a class has started its next semester, the figures here are that semester's; the old ones stay on the exam eligibility page.
  JOIN offering_semester semester ON (semester.institution_id,semester.offering_id)=(o.institution_id,o.id) AND semester.phase<>'earlier'
  JOIN "user" u ON u.id=r.account_id`;

// SQL: the newest saved roll of class `s` as `latest.revision`. Over the whole college one grouped read is quicker than a look-up per class.
const newestRoll = (who: Reach) => who === "principal" || who === "office"
  ? "JOIN (SELECT v.session_id,max(v.revision) AS revision FROM class_attendance_revision v WHERE v.institution_id=$1 GROUP BY v.session_id) latest ON latest.session_id=s.id"
  : "CROSS JOIN LATERAL (SELECT max(v.revision) AS revision FROM class_attendance_revision v WHERE v.institution_id=$1 AND v.session_id=s.id) latest";

/** Present and recorded per student, offering and college-local week (Monday) for the current and previous seven weeks, and in one row
 * without a week what came before them: where the running totals of the weekly trend start. The class's week and newest saved roll are
 * found once per class, then its marks are counted: every other figure here comes from these totals, so the marks are read once. */
const tallies = cache(async function tallies(scope: Scope, who: Reach) {
  return (await db.query<Omit<Week, "week"> & { week: string | null }>(`WITH seen AS MATERIALIZED (SELECT r.account_id AS student,o.id AS offering ${scoped}
      WHERE r.institution_id=$1 AND r.role='student' AND r.ended_at IS NULL AND ${reach[who]}),
    classes AS MATERIALIZED (SELECT s.id,s.offering_id,latest.revision,
        CASE WHEN lower(s.slot) >= (date_trunc('week',now() AT TIME ZONE i.timezone)-interval '49 days') AT TIME ZONE i.timezone
          THEN date_trunc('week',lower(s.slot) AT TIME ZONE i.timezone)::date END AS week
      FROM class_session s JOIN institution i ON i.id=s.institution_id
      ${newestRoll(who)}
      WHERE s.institution_id=$1 AND s.state='conducted' AND s.offering_id IN (SELECT offering FROM seen)),
    sums AS (SELECT c.offering_id,m.student_id,c.week,count(*) FILTER (WHERE m.status='present')::int AS present,count(*)::int AS recorded
      FROM classes c JOIN class_attendance_mark m ON m.institution_id=$1 AND m.session_id=c.id AND m.revision>=c.revision ${who === "student" ? "AND m.student_id=$2" : ""}
      GROUP BY c.offering_id,m.student_id,c.week)
    SELECT seen.student,seen.offering,to_char(sums.week,'YYYY-MM-DD') AS week,sums.present,sums.recorded
    FROM seen JOIN sums ON (sums.offering_id,sums.student_id)=(seen.offering,seen.student)`, [scope.institution, scope.account])).rows;
});
const dated = (rows: Awaited<ReturnType<typeof tallies>>) => rows.filter((r): r is Week => r.week !== null).sort((a, b) => a.week < b.week ? -1 : a.week > b.week ? 1 : 0);

/** Each student on each subject this role may see, by subject, class and name. `standing` adds the totals and leaves out subjects with no recorded class. */
const people = cache(async function people(scope: Scope, who: Reach) {
  return (await db.query<Omit<Standing, "present" | "recorded">>(`SELECT r.account_id AS student,${studentName("$1", "r.account_id")} AS name,
      o.id AS offering,c.name AS course,sec.name AS section,d.name AS department,t.target,t.college_minimum
    ${scoped}
    JOIN attendance_offering_target t ON (t.institution_id,t.offering_id)=(o.institution_id,o.id)
    WHERE r.institution_id=$1 AND r.role='student' AND r.ended_at IS NULL AND ${reach[who]}
    ORDER BY c.name,sec.name,name,r.account_id`, [scope.institution, scope.account])).rows;
});
function standing(rows: Awaited<ReturnType<typeof people>>, counted: Awaited<ReturnType<typeof tallies>>) {
  const totals = new Map<string, { present: number; recorded: number }>();
  for (const row of counted) {
    const t = totals.get(`${row.student}|${row.offering}`) ?? { present: 0, recorded: 0 };
    t.present += row.present; t.recorded += row.recorded;
    totals.set(`${row.student}|${row.offering}`, t);
  }
  return rows.flatMap((row): Standing[] => { const t = totals.get(`${row.student}|${row.offering}`); return t ? [{ ...row, ...t }] : []; });
}
const standings = async (scope: Scope, who: Reach) => standing(...await Promise.all([people(scope, who), tallies(scope, who)]));

/** Sum weeks into a time-ordered series (oldest first), optionally for one student and/or offering. */
export function series(rows: readonly Week[], filter: { student?: string; offering?: string } = {}) {
  const totals = new Map<string, { present: number; recorded: number }>();
  for (const row of rows) {
    if ((filter.student && row.student !== filter.student) || (filter.offering && row.offering !== filter.offering)) continue;
    const t = totals.get(row.week) ?? { present: 0, recorded: 0 };
    t.present += row.present; t.recorded += row.recorded;
    totals.set(row.week, t);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([week, t]) => ({ week, ...t }));
}

export async function studentInsights(scope: Scope) {
  if (scope.role !== "student") return null;
  const [names, every, minimum] = await Promise.all([people(scope, "student"), tallies(scope, "student"), attendanceMinimum(scope)]);
  const subjects = standing(names, every), trend = dated(every);
  return { subjects, trend: series(trend), minimum: minimum.percent };
}

/** The teacher's own classes: per-student standing, the latest ten conducted classes' marks, and who is below. */
export async function teacherInsights(scope: Scope) {
  if (scope.role !== "faculty") return [];
  const [rows, sessions] = await Promise.all([standings(scope, "teacher"), db.query<{ offering: string; session: string; held_at: Date; student: string; status: string }>(
    `SELECT x.offering_id AS offering,x.id AS session,x.held_at,l.student_id AS student,l.status
     FROM (SELECT s.offering_id,s.id,lower(s.slot) AS held_at,row_number() OVER (PARTITION BY s.offering_id ORDER BY lower(s.slot) DESC,s.id) AS n
       FROM class_session s JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
       WHERE s.institution_id=$1 AND s.state='conducted' AND ${reach.teacher}) x
     LEFT JOIN attendance_latest_mark l ON (l.institution_id,l.session_id)=($1,x.id)
     WHERE x.n<=10 ORDER BY x.held_at,x.id`, [scope.institution, scope.account])]);
  const offerings = new Map<string, { offering: string; label: string; target: number; college_minimum: boolean; students: Standing[];
    sessions: { id: string; held_at: Date }[]; marks: Record<string, Record<string, string>> }>();
  for (const row of rows) {
    const entry = offerings.get(row.offering) ?? { offering: row.offering, label: `${row.course} · ${row.section}`, target: row.target,
      college_minimum: row.college_minimum, students: [], sessions: [], marks: {} };
    entry.students.push(row);
    offerings.set(row.offering, entry);
  }
  for (const mark of sessions.rows) {
    const entry = offerings.get(mark.offering);
    if (!entry) continue;
    if (!entry.sessions.some(s => s.id === mark.session)) entry.sessions.push({ id: mark.session, held_at: mark.held_at });
    if (mark.student) (entry.marks[mark.student] ??= {})[mark.session] = mark.status;
  }
  return [...offerings.values()].map(entry => ({ ...entry,
    atRisk: entry.students.filter(s => isBelow(s.present, s.recorded, s.target))
      .map(s => ({ ...s, needed: classesNeeded(s.present, s.recorded, s.target) }))
      .sort((a, b) => a.present / a.recorded - b.present / b.recorded) }));
}

/** A class mentor's mentees: every student on the roll of an offering in a section they mentor, per subject with weekly trend. */
export async function mentorInsights(scope: Scope) {
  if (scope.role !== "faculty") return [];
  const [names, every] = await Promise.all([people(scope, "mentor"), tallies(scope, "mentor")]);
  const rows = standing(names, every), trend = dated(every);
  const mentees = new Map<string, { student: string; name: string; section: string; subjects: (Standing & { trend: ReturnType<typeof series> })[] }>();
  for (const row of rows) {
    const entry = mentees.get(row.student) ?? { student: row.student, name: row.name, section: row.section, subjects: [] };
    entry.subjects.push({ ...row, trend: series(trend, { student: row.student, offering: row.offering }) });
    mentees.set(row.student, entry);
  }
  return [...mentees.values()].map(m => ({ ...m, trend: series(trend, { student: m.student }),
    below: m.subjects.filter(s => isBelow(s.present, s.recorded, s.target)).length }))
    .sort((a, b) => b.below - a.below || a.name.localeCompare(b.name));
}

type Group = { key: string; label: string; students: number; present: number; recorded: number; shortage: number };
function group(rows: readonly Standing[], key: (row: Standing) => string, label: (row: Standing) => string): Group[] {
  const groups = new Map<string, Group & { ids: Set<string>; short: Set<string> }>();
  for (const row of rows) {
    const g = groups.get(key(row)) ?? { key: key(row), label: label(row), students: 0, present: 0, recorded: 0, shortage: 0, ids: new Set(), short: new Set() };
    g.ids.add(row.student); g.present += row.present; g.recorded += row.recorded;
    if (isBelow(row.present, row.recorded, row.target)) g.short.add(row.student);
    groups.set(g.key, g);
  }
  return [...groups.values()].map(({ ids, short, ...g }) => ({ ...g, students: ids.size, shortage: short.size }));
}

/** HOD: their departments by class and by subject, the named shortage list, and held classes still without attendance today. */
export async function hodInsights(scope: Scope) {
  if (scope.role !== "hod") return null;
  const [rows, unmarked] = await Promise.all([standings(scope, "hod"), db.query<{ teacher: string; course: string; section: string; start: Date }>(
    `SELECT u.name AS teacher,c.name AS course,sec.name AS section,lower(s.slot) AS start
     FROM class_session s JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
     JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
     JOIN "user" u ON u.id=s.faculty_id JOIN institution i ON i.id=s.institution_id
     WHERE s.institution_id=$1 AND ${reach.hod} AND s.state='published' AND upper(s.slot)<=clock_timestamp()
       AND lower(s.slot)>=date_trunc('day',clock_timestamp() AT TIME ZONE i.timezone) AT TIME ZONE i.timezone
       AND EXISTS (SELECT 1 FROM roster sr JOIN membership sm ON (sm.institution_id,sm.account_id,sm.role)=(sr.institution_id,sr.account_id,'student') AND sm.ended_at IS NULL
         WHERE (sr.institution_id,sr.offering_id)=(s.institution_id,s.offering_id) AND sr.role='student' AND sr.ended_at IS NULL)
     ORDER BY u.name,lower(s.slot)`, [scope.institution, scope.account])]);
  const byTeacher = new Map<string, typeof unmarked.rows>();
  for (const row of unmarked.rows) byTeacher.set(row.teacher, [...(byTeacher.get(row.teacher) ?? []), row]);
  return {
    byClass: group(rows, r => `${r.department}|${r.section}`, r => r.section),
    bySubject: group(rows, r => r.offering, r => `${r.course} · ${r.section}`),
    shortage: rows.filter(r => isBelow(r.present, r.recorded, r.target)).map(r => ({ ...r, needed: classesNeeded(r.present, r.recorded, r.target) })),
    unmarked: [...byTeacher].map(([teacher, classes]) => ({ teacher, classes })),
  };
}

/** Principal: department KPIs and the college's weekly trend. */
export async function principalInsights(scope: Scope) {
  if (scope.role !== "principal") return null;
  const [names, every] = await Promise.all([people(scope, "principal"), tallies(scope, "principal")]);
  const rows = standing(names, every), trend = dated(every);
  return { departments: group(rows, r => r.department, r => r.department), college: group(rows, () => "college", () => "College")[0] ?? null, trend: series(trend) };
}

// ---- Charts (10 Dec): the same records, shaped for the role home pages' charts. ----

const reachFor = (role: Scope["role"]): Reach | null =>
  role === "student" ? "student" : role === "faculty" ? "teacher" : role === "hod" ? "hod" : role === "principal" ? "principal" : role === "admin" ? "office" : null;

/** Present and recorded marks per college-local day for the last 14 days, over what this role may see. */
export async function dailyAttendance(scope: Scope) {
  const who = reachFor(scope.role);
  if (!who) return [];
  return (await db.query<{ day: string; present: number; recorded: number }>(`WITH classes AS MATERIALIZED (SELECT s.id,s.offering_id,latest.revision,
        (lower(s.slot) AT TIME ZONE i.timezone)::date AS day
      FROM class_session s JOIN institution i ON i.id=s.institution_id
      CROSS JOIN LATERAL (SELECT max(v.revision) AS revision FROM class_attendance_revision v WHERE v.institution_id=$1 AND v.session_id=s.id) latest
      WHERE s.institution_id=$1 AND s.state='conducted' AND lower(s.slot) > now()-interval '15 days'),
    seen AS MATERIALIZED (SELECT r.account_id AS student,o.id AS offering ${scoped}
      WHERE r.institution_id=$1 AND r.role='student' AND r.ended_at IS NULL AND ${reach[who]})
    SELECT to_char(k.day,'YYYY-MM-DD') AS day,count(*) FILTER (WHERE m.status='present')::int AS present,count(*)::int AS recorded
    FROM classes k JOIN institution i ON i.id=$1 JOIN class_attendance_mark m ON m.institution_id=$1 AND m.session_id=k.id AND m.revision>=k.revision
    JOIN seen ON (seen.offering,seen.student)=(k.offering_id,m.student_id)
    WHERE k.day > (clock_timestamp() AT TIME ZONE i.timezone)::date - 14
    GROUP BY 1 ORDER BY 1`, [scope.institution, scope.account])).rows;
}

/** Everything a home page's attendance charts need: by class, by subject, per-student totals (for bands) and the minimum. */
export async function attendanceCharts(scope: Scope) {
  const who = reachFor(scope.role);
  if (!who) return null;
  const [names, days, minimum, every] = await Promise.all([people(scope, who), dailyAttendance(scope), attendanceMinimum(scope), tallies(scope, who)]);
  const rows = standing(names, every);
  const weekRows = dated(every), opening = every.filter(r => r.week === null);
  const perStudent = new Map<string, { present: number; recorded: number }>();
  for (const r of rows) {
    const t = perStudent.get(r.student) ?? { present: 0, recorded: 0 };
    t.present += r.present; t.recorded += r.recorded; perStudent.set(r.student, t);
  }
  const byOffering = new Map(rows.map(r => [r.offering, r]));   // looked up once for every student, course and week
  const targetOf = (offering: string) => byOffering.get(offering)?.target ?? minimum.percent;
  return {
    minimum: minimum.percent, days,
    byClass: group(rows, r => `${r.department}|${r.section}`, r => r.section),
    byDepartment: group(rows, r => r.department, r => r.department),
    bySubject: group(rows, r => r.offering, r => `${r.course} · ${r.section}`).map(g => ({ ...g, target: targetOf(g.key) })),
    students: [...perStudent.values()],
    weeks: series(weekRows),
    shortageWeeks: shortageByWeek(weekRows, offering => targetOf(offering), opening),
    subjectClasses: subjectAcrossClasses(rows),
    subjectWeeks: who === "student" ? weekRows.map(w => ({ ...w, course: byOffering.get(w.offering)?.course ?? "Subject",
      target: targetOf(w.offering) })) : [],
    // Bible p19 heatmap: each class (section), week by week, for the HOD, principal and office.
    classWeeks: who === "student" ? [] : classByWeek(weekRows, offering => byOffering.get(offering)?.section, targetOf),
  };
}

/** Sum weekly marks per class (section); the target shown is the strictest subject minimum in that class. */
export function classByWeek(rows: readonly Week[], sectionOf: (offering: string) => string | undefined, targetOf: (offering: string) => number) {
  const cells = new Map<string, { offering: string; course: string; week: string; present: number; recorded: number; target: number }>();
  for (const w of rows) {
    const section = sectionOf(w.offering);
    if (!section) continue;
    const key = `${section}|${w.week}`;
    const c = cells.get(key) ?? { offering: section, course: section, week: w.week, present: 0, recorded: 0, target: 0 };
    c.present += w.present; c.recorded += w.recorded; c.target = Math.max(c.target, targetOf(w.offering));
    cells.set(key, c);
  }
  return [...cells.values()];
}

/** Students below their subject's target at the end of each recorded week (running totals from the start of term, `opening` holding the
 * marks from before the first week given, so the last week agrees with the shortage list and a student who recovers drops out). */
export function shortageByWeek(rows: readonly Week[], targetOf: (offering: string) => number, opening: readonly Omit<Week, "week">[] = []) {
  const weeksSeen = [...new Set(rows.map(r => r.week))].sort();
  const running = new Map(opening.map(o => [`${o.student}|${o.offering}`, { ...o }]));
  return weeksSeen.map(week => {
    for (const r of rows.filter(r => r.week === week)) {
      const key = `${r.student}|${r.offering}`;
      const t = running.get(key) ?? { present: 0, recorded: 0, offering: r.offering, student: r.student };
      t.present += r.present; t.recorded += r.recorded; running.set(key, t);
    }
    const below = new Set([...running.values()].filter(t => isBelow(t.present, t.recorded, targetOf(t.offering))).map(t => t.student));
    const students = new Set([...running.values()].map(t => t.student));
    return { week, below: below.size, students: students.size };
  });
}

/** Each subject (by name) with its attendance in every class that takes it, for grouped bars. Only subjects marked in some class. */
export function subjectAcrossClasses(rows: readonly Standing[]) {
  const bySubject = new Map<string, Map<string, { present: number; recorded: number; students: Set<string> }>>();
  for (const r of rows) {
    const classes = bySubject.get(r.course) ?? new Map();
    const t = classes.get(r.section) ?? { present: 0, recorded: 0, students: new Set<string>() };
    t.present += r.present; t.recorded += r.recorded; t.students.add(r.student);
    classes.set(r.section, t); bySubject.set(r.course, classes);
  }
  return [...bySubject].filter(([, classes]) => [...classes.values()].some(c => c.recorded > 0))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([subject, classes]) => ({ subject, classes: [...classes].sort(([a], [b]) => a.localeCompare(b))
      .map(([section, t]) => ({ section, present: t.present, recorded: t.recorded, students: t.students.size })) }));
}
