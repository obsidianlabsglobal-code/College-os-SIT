import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { excusedMark } from "./attendance-exceptions";
import { attendanceShare, meetsMinimum } from "./attendance-math";
import { db, transaction } from "./db";
import { writeRegistrations } from "./exams";
import { csv } from "./exports";
import { internalScore } from "./internal-marks";
import type { Scope } from "./scope";
import { phaseOrder, semesterJoin, semesterPhase, type SemesterPhase } from "./semester-dates";
import { studentName } from "./student-name";
import { stale } from "./workflow-error";

// SA-016 / SA-007: eligibility for the semester-end examination (SEE) per course offering. A read model: the published internal
// (CIE) marks as a share, scaled to the scheme's CIE maximum, and attendance after approved exceptions and excused bus delays,
// judged against the scheme's rule (db/970). The rule values are the college's to set and stay "unconfirmed" until someone
// records their source. A student in the condonation band, or their mentor, asks for condonation; the department head
// recommends and the principal decides. The department head freezes the list once per offering: the snapshot is kept and every
// not-eligible student is recorded on the course's published university sittings through the exam service.
const unavailable = stale;
type Q = Pick<PoolClient, "query">;

export type Status = "eligible" | "not_eligible" | "condonable";
export type CondonationState = "requested" | "recommended" | "approved" | "declined";
export type RuleValues = { cie_max_marks: number; cie_min_percent: number; attendance_min_percent: number; condonation_floor_percent: number };
export type Rule = RuleValues & { scheme_id: string; scheme: string; revision: number; confirmed: boolean; source: string | null; set_at: Date };
export const statusLabels: Record<Status, string> = { eligible: "Eligible", not_eligible: "Not eligible", condonable: "Condonation possible" };

/** Nothing speaks against the student: only the internal marks are still to come. The verdict and the frozen list stay as they are; this says
 * it in words, because "Not eligible" on a subject nobody has marked yet reads as a decision. Attendance below what can be condoned is one. */
export const marksToCome = (r: { status: Status | null; cie_percent: number | null; present: number; counted: number }, rule: RuleValues | null) =>
  r.status === "not_eligible" && r.cie_percent === null && !!rule && 100 * r.present >= rule.condonation_floor_percent * r.counted;
/** The word beside a subject or a student. */
export const standing = (r: Parameters<typeof marksToCome>[0], rule: RuleValues | null, frozen = false) =>
  r.status === null ? "Not assessed yet" : !frozen && marksToCome(r, rule) ? "Marks not published yet" : statusLabels[r.status];

/**
 * The verdict for one student and course, in plain words. `reason` is the short line staff and the CSV read; `next` tells the
 * student what to do. Attendance comparisons are exact integer arithmetic; the shown percentage is attendanceShare's.
 */
export function assess(cie: number | null, present: number, counted: number, rule: RuleValues, condonation: CondonationState | null) {
  const attendance = attendanceShare(present, counted);
  const attendanceOk = meetsMinimum(present, counted, rule.attendance_min_percent);
  const inBand = counted > 0 && !attendanceOk && 100 * present >= rule.condonation_floor_percent * counted;
  const cieOk = cie !== null && cie >= rule.cie_min_percent;
  const shortfalls: string[] = [];
  if (cie === null) shortfalls.push("no internal marks are published yet");
  else if (!cieOk) shortfalls.push(`internal marks are ${cie}%, below the ${rule.cie_min_percent}% needed`);
  if (!counted) shortfalls.push("no attendance is recorded yet");
  else if (inBand && !cieOk) shortfalls.push(`attendance is ${attendance}%, below the ${rule.attendance_min_percent}% needed`);
  else if (!attendanceOk && !inBand) shortfalls.push(`attendance is ${attendance}%, below the ${rule.condonation_floor_percent < rule.attendance_min_percent
    ? `${rule.condonation_floor_percent}% needed even with condonation` : `${rule.attendance_min_percent}% needed`}`);
  const notYet = (next: string) => ({ status: "not_eligible" as Status, reason: `Not yet: ${shortfalls.join(", and ")}`, next });
  if (shortfalls.length) return { attendance, ...notYet(cie === null && !counted ? "Check again once your teachers publish internal marks and attendance."
    : cie === null && attendanceOk ? "Nothing to do now. Check again once your teacher publishes the internal marks."
    : cie === null ? "Talk to your mentor or department head about your attendance."
    : !cieOk ? "Talk to your course teacher about your internal marks." : "Talk to your mentor or department head about your attendance.") };
  if (attendanceOk) return { attendance, status: "eligible" as Status, reason: "Eligible", next: "Nothing to do. Keep attending your classes." };
  const band = `attendance is ${attendance}%, below the ${rule.attendance_min_percent}% needed but within the ${rule.condonation_floor_percent}–${rule.attendance_min_percent}% condonation band`;
  if (condonation === "approved") return { attendance, status: "eligible" as Status, reason: `Eligible after condonation (attendance ${attendance}%)`,
    next: "Nothing to do. The principal approved your condonation." };
  if (condonation === "declined") return { attendance, status: "not_eligible" as Status, reason: `Not yet: ${band}, and condonation was declined`,
    next: "Talk to your mentor or department head." };
  return { attendance, status: "condonable" as Status, reason: `Condonation possible: ${band}`,
    next: condonation === "requested" ? "Your condonation request is waiting for the department head."
      : condonation === "recommended" ? "The department head recommended condonation. The principal decides next."
      : "Ask for condonation below with your reason, or ask your mentor to ask for you." };
}

export type Condonation = { id: string; state: CondonationState; reason: string; requester_role: "student" | "mentor"; hod_reason: string | null;
  decision_reason: string | null; created_at: Date };
export type EligibilityRow = { student_id: string; name: string; usn: string | null; cie_percent: number | null; cie_scaled: number | null; present: number;
  counted: number; excused: number; attendance_percent: number | null; status: Status | null; reason: string; next: string; condonation: Condonation | null };
export type EligibilityCourse = { offering_id: string; course: string; section: string; term: string; phase: SemesterPhase; department_id: string; rule: Rule | null;
  frozen: { at: Date; by: string } | null; rows: EligibilityRow[] };

/** VTU B.E./B.Tech. 2022 regulations: CIE out of 50, at least 40% of it (4.2(5)), attendance 85% per course, condonable by up
 * to 10 points (3.7(1)). Used for a scheme whose name says VTU 2022 until the college saves its own values; never "confirmed". */
export const VTU_2022: RuleValues = { cie_max_marks: 50, cie_min_percent: 40, attendance_min_percent: 85, condonation_floor_percent: 75 };
export const VTU_2022_SOURCE = "Built in: VTU B.E. regulations 2022, clauses 3.7 and 4.2. Not yet confirmed by the college.";
export const isVtu2022 = (name: string) => /vtu/i.test(name) && /2022/.test(name);

async function rules(q: Q, institution: string) {
  const [saved, schemes] = await Promise.all([q.query<Rule>(`SELECT DISTINCT ON (r.scheme_id) r.scheme_id,sc.name AS scheme,r.revision,r.cie_max_marks,r.cie_min_percent,r.attendance_min_percent,
      r.condonation_floor_percent,r.confirmed,r.source,r.set_at
    FROM see_eligibility_rule r JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(r.institution_id,r.scheme_id)
    WHERE r.institution_id=$1 ORDER BY r.scheme_id,r.revision DESC`, [institution]),
  q.query<{ id: string; name: string; created_at: Date }>("SELECT id,name,now() AS created_at FROM academic_scheme WHERE institution_id=$1", [institution])]);
  const builtIn = schemes.rows.filter(sc => isVtu2022(sc.name) && !saved.rows.some(r => r.scheme_id === sc.id))
    .map((sc): Rule => ({ ...VTU_2022, scheme_id: sc.id, scheme: sc.name, revision: 0, confirmed: false, source: VTU_2022_SOURCE, set_at: sc.created_at }));
  return [...saved.rows, ...builtIn];
}

/** The read model for these offerings, optionally only for some students. Frozen offerings show the frozen snapshot. Given one student's account
 * instead of a list, it takes the subjects that student is on, so nothing has to be asked first. */
async function load(q: Q, institution: string, offerings: string[] | string, students: string[] | null = null): Promise<EligibilityCourse[]> {
  if (!offerings.length) return [];
  const args = [institution, offerings], these = typeof offerings === "string" ? `ARRAY(SELECT eo.id FROM roster er JOIN offering eo ON (eo.institution_id,eo.id)=(er.institution_id,er.offering_id)
    WHERE er.institution_id=$1 AND er.account_id=$2 AND er.role='student' AND er.ended_at IS NULL AND ${semesterPhase("eo")}<>'next')` : "$2";
  const [meta, roster, marks, condonations, frozen, schemeRules] = await Promise.all([
    q.query<{ offering_id: string; course: string; section: string; term: string; phase: SemesterPhase; department_id: string; scheme_id: string; frozen_at: Date | null; frozen_by: string | null }>(
      `SELECT o.id AS offering_id,c.name AS course,s.name AS section,t.name AS term,w.phase,c.department_id,t.scheme_id,f.frozen_at,fu.name AS frozen_by
       FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
       JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) ${semesterJoin("o")}
       LEFT JOIN see_eligibility_freeze f ON (f.institution_id,f.offering_id)=(o.institution_id,o.id) LEFT JOIN "user" fu ON fu.id=f.frozen_by
       WHERE o.institution_id=$1 AND o.id=ANY(${these}) ORDER BY ${phaseOrder("w.phase")},t.created_at DESC,c.name,s.name`, args),
    q.query<{ offering_id: string; student_id: string; name: string; usn: string | null; present: number; recorded: number; excused: number }>(
      // Present, recorded and excused in one pass over these courses' conducted classes, each class by its newest saved roll.
      `WITH st AS (SELECT s.offering_id,m.student_id,count(*) FILTER (WHERE m.status='present')::int AS present,count(*)::int AS recorded,
           count(*) FILTER (WHERE m.status='absent' AND ${excusedMark})::int AS excused
         FROM class_session s CROSS JOIN LATERAL (SELECT max(v.revision) AS revision FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id)) latest
         JOIN class_attendance_mark m ON (m.institution_id,m.session_id,m.revision)=(s.institution_id,s.id,latest.revision)
         WHERE s.institution_id=$1 AND s.offering_id=ANY(${these}) AND s.state='conducted' AND ($3::text[] IS NULL OR m.student_id=ANY($3))
         GROUP BY s.offering_id,m.student_id)
       SELECT r.offering_id,r.account_id AS student_id,${studentName("$1", "r.account_id")} AS name,p.usn,coalesce(st.present,0) AS present,
         coalesce(st.recorded,0) AS recorded,coalesce(st.excused,0) AS excused
       FROM roster r JOIN membership sm ON (sm.institution_id,sm.account_id,sm.role)=(r.institution_id,r.account_id,'student') AND sm.ended_at IS NULL
       JOIN "user" u ON u.id=r.account_id LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(r.institution_id,r.account_id)
       LEFT JOIN st ON (st.offering_id,st.student_id)=(r.offering_id,r.account_id)
       WHERE r.institution_id=$1 AND r.offering_id=ANY(${these}) AND r.role='student' AND r.ended_at IS NULL AND ($3::text[] IS NULL OR r.account_id=ANY($3))
       ORDER BY p.usn NULLS LAST,name`, [...args, students]),
    q.query<{ offering_id: string; id: string; max_marks: number; weight: number | null; student_id: string | null; marks: string | null; absent: boolean | null }>(
      `SELECT a.offering_id,a.id,a.max_marks,a.weight,l.student_id,l.marks,l.absent FROM internal_assessment a
       LEFT JOIN LATERAL (SELECT DISTINCT ON (m.student_id) m.student_id,m.marks,m.absent FROM internal_mark m
         WHERE (m.institution_id,m.assessment_id)=(a.institution_id,a.id) AND ($3::text[] IS NULL OR m.student_id=ANY($3)) ORDER BY m.student_id,m.revision DESC) l ON true
       WHERE a.institution_id=$1 AND a.offering_id=ANY(${these}) AND a.published_at IS NOT NULL`, [...args, students]),
    q.query<Condonation & { offering_id: string; student_id: string }>(
      `SELECT DISTINCT ON (k.offering_id,k.student_id) k.offering_id,k.student_id,k.id,k.state,k.reason,k.requester_role,k.hod_reason,k.decision_reason,k.created_at
       FROM attendance_condonation k WHERE k.institution_id=$1 AND k.offering_id=ANY(${these}) AND ($3::text[] IS NULL OR k.student_id=ANY($3)) ORDER BY k.offering_id,k.student_id,k.created_at DESC`, [...args, students]),
    q.query<{ offering_id: string; student_id: string; status: "eligible" | "not_eligible"; cie_percent: string | null; attendance_percent: string | null; reason: string }>(
      `SELECT offering_id,student_id,status,cie_percent,attendance_percent,reason FROM see_eligibility_entry WHERE institution_id=$1 AND offering_id=ANY(${these}) AND ($3::text[] IS NULL OR student_id=ANY($3))`, [...args, students]),
    rules(q, institution),
  ]);
  return meta.rows.map(o => {
    const rule = schemeRules.find(r => r.scheme_id === o.scheme_id) ?? null;
    const assessments = new Map<string, { max_marks: number; weight: number | null; marks: Map<string, { marks: number | null; absent: boolean }> }>();
    for (const m of marks.rows.filter(m => m.offering_id === o.offering_id)) {
      const a = assessments.get(m.id) ?? { max_marks: m.max_marks, weight: m.weight, marks: new Map() };
      if (m.student_id) a.marks.set(m.student_id, { marks: m.marks === null ? null : Number(m.marks), absent: !!m.absent });
      assessments.set(m.id, a);
    }
    const rows = roster.rows.filter(r => r.offering_id === o.offering_id).map((r): EligibilityRow => {
      const score = internalScore([...assessments.values()].map(a => ({ max_marks: a.max_marks, weight: a.weight, ...(a.marks.get(r.student_id) ?? { marks: null, absent: false }) })));
      const cie = score.counted ? score.weighted ?? score.percent : null;
      const counted = r.recorded - r.excused;
      const condonation = condonations.rows.find(k => k.offering_id === o.offering_id && k.student_id === r.student_id) ?? null;
      const base = { student_id: r.student_id, name: r.name, usn: r.usn, present: r.present, counted, excused: r.excused, condonation,
        cie_percent: cie, cie_scaled: cie !== null && rule ? Math.round(cie * rule.cie_max_marks / 10) / 10 : null };
      const snapshot = frozen.rows.find(f => f.offering_id === o.offering_id && f.student_id === r.student_id);
      if (snapshot) return { ...base, cie_percent: snapshot.cie_percent === null ? null : Number(snapshot.cie_percent),
        cie_scaled: snapshot.cie_percent !== null && rule ? Math.round(Number(snapshot.cie_percent) * rule.cie_max_marks / 10) / 10 : null,
        attendance_percent: snapshot.attendance_percent === null ? null : Number(snapshot.attendance_percent), status: snapshot.status, reason: snapshot.reason,
        next: snapshot.status === "eligible" ? "Nothing to do. The department head has frozen the list." : "The list is final. Talk to your department head if you think it is wrong." };
      if (!rule) return { ...base, attendance_percent: attendanceShare(r.present, counted), status: null,
        reason: "The college has not set the eligibility rule for this scheme yet.", next: "Nothing to do yet." };
      const verdict = assess(cie, r.present, counted, rule, condonation?.state ?? null);
      return { ...base, attendance_percent: verdict.attendance, status: verdict.status, reason: verdict.reason, next: verdict.next };
    });
    return { offering_id: o.offering_id, course: o.course, section: o.section, term: o.term, phase: o.phase, department_id: o.department_id, rule,
      frozen: o.frozen_at ? { at: o.frozen_at, by: o.frozen_by! } : null, rows };
  });
}

const active = (role: string) => `EXISTS (SELECT 1 FROM membership am WHERE am.institution_id=$1 AND am.account_id=$2 AND am.role='${role}' AND am.ended_at IS NULL)`;
// The reader heads the department of offering o's course.
const heads = `EXISTS (SELECT 1 FROM course hc JOIN membership hm ON hm.institution_id=hc.institution_id AND hm.department_id=hc.department_id
  WHERE (hc.institution_id,hc.id)=(o.institution_id,o.course_id) AND hm.account_id=$2 AND hm.role='hod' AND hm.ended_at IS NULL)`;
const teaches = `${active("faculty")} AND EXISTS (SELECT 1 FROM roster tr WHERE (tr.institution_id,tr.offering_id)=(o.institution_id,o.id) AND tr.account_id=$2
  AND tr.role='faculty' AND tr.ended_at IS NULL)`;
const enrolled = (student: string) => `EXISTS (SELECT 1 FROM roster er JOIN membership em ON (em.institution_id,em.account_id,em.role)=(er.institution_id,er.account_id,'student')
  AND em.ended_at IS NULL WHERE (er.institution_id,er.offering_id)=(o.institution_id,o.id) AND er.account_id=${student} AND er.role='student' AND er.ended_at IS NULL)`;

async function offeringsWhere(q: Q, scope: Scope, condition: string, extra: unknown[] = []) {
  return (await q.query<{ id: string }>(`SELECT o.id FROM offering o WHERE o.institution_id=$1 AND ${semesterPhase("o")}<>'next' AND ${condition}`, [scope.institution, scope.account, ...extra])).rows.map(r => r.id);
}

/** The department head's offerings, or a teacher's own classes. Everyone else: none. */
export async function eligibilityCourses(scope: Scope) {
  if (scope.role === "hod") return load(db, scope.institution, await offeringsWhere(db, scope, heads));
  if (scope.role === "faculty") return load(db, scope.institution, await offeringsWhere(db, scope, teaches));
  return [];
}

export type NeedsRow = { student_id: string; name: string; usn: string | null; internal: boolean; attendance: boolean; condonable: boolean; reason: string; cie_scaled: number | null; attendance_percent: number | null };
/**
 * One list for a department head or a teacher, from the lists they already read: the students of each subject of this semester who are not eligible as it stands,
 * and what is short. A student with nothing against them but marks still to come is not on it. The verdicts are those of each subject's own list; no rule is added.
 */
export function needsList(courses: EligibilityCourse[]) {
  const now = courses.filter(c => c.phase !== "earlier");
  return { unset: now.filter(c => !c.rule).length, courses: now.flatMap(c => {
    const rule = c.rule;
    if (!rule) return [];
    const rows = c.rows.filter(r => r.status && r.status !== "eligible" && (c.frozen || !marksToCome(r, rule))).map((r): NeedsRow => ({ student_id: r.student_id, name: r.name, usn: r.usn, reason: r.reason,
      internal: r.cie_percent !== null && r.cie_percent < rule.cie_min_percent, attendance: r.attendance_percent !== null && r.attendance_percent < rule.attendance_min_percent && r.condonation?.state !== "approved",
      condonable: r.status === "condonable", cie_scaled: r.cie_scaled, attendance_percent: r.attendance_percent }));
    return rows.length ? [{ offering_id: c.offering_id, course: c.course, section: c.section, rule, frozen: !!c.frozen, rows }] : [];
  }) };
}

/** A student's own status per course they are on now. */
export async function ownEligibility(scope: Scope) {
  if (scope.role !== "student") return [];
  return load(db, scope.institution, await offeringsWhere(db, scope, `${active("student")} AND ${enrolled("$2")}`), [scope.account]);
}

/** One student's row in each subject they are on, for a page that shows several records of one student at once. It checks nobody: the caller
 * decides which subjects the reader may see (lib/student-record-page.ts). */
export const eligibilityOf = (institution: string, student: string) => load(db, institution, student, [student]);

/** A mentor's current mentees, each course row where they are not plainly eligible (so the mentor can act). */
export async function menteeEligibility(scope: Scope) {
  if (scope.role !== "faculty") return [];
  const { rows: mentees } = await db.query<{ student_id: string }>(`SELECT a.student_id FROM mentor_assignment a WHERE a.institution_id=$1 AND a.mentor_id=$2
    AND a.ended_at IS NULL AND ${active("faculty")}`, [scope.institution, scope.account]);
  if (!mentees.length) return [];
  const ids = mentees.map(m => m.student_id);
  const offerings = (await db.query<{ id: string }>(`SELECT DISTINCT o.id FROM offering o JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id)
    WHERE o.institution_id=$1 AND r.account_id=ANY($2) AND r.role='student' AND r.ended_at IS NULL AND ${semesterPhase("o")}<>'next'`, [scope.institution, ids])).rows.map(r => r.id);
  return (await load(db, scope.institution, offerings, ids)).flatMap(c => c.rows.filter(r => r.status && r.status !== "eligible")
    .map(r => ({ ...r, offering_id: c.offering_id, course: c.course, section: c.section, rule: c.rule, frozen: !!c.frozen })));
}

export type QueueItem = { id: string; offering_id: string; course: string; section: string; student: string; usn: string | null; attendance_percent: number;
  reason: string; requester_role: "student" | "mentor"; requested_by: string; state: CondonationState; hod_reason: string | null; decision_reason: string | null; created_at: Date };
/** Condonation requests: the department head's open ones (then recent decisions), the principal's recommended ones (then recent). */
export async function condonationQueue(scope: Scope): Promise<QueueItem[]> {
  if (scope.role !== "hod" && scope.role !== "principal") return [];
  const who = scope.role === "hod" ? `${heads} AND (k.state='requested' OR k.hod_at > now() - interval '30 days')`
    : `${active("principal")} AND (k.state='recommended' OR k.decided_at > now() - interval '30 days')`;
  return (await db.query<QueueItem & { attendance_percent: string }>(`SELECT k.id,k.offering_id,c.name AS course,s.name AS section,${studentName("$1", "k.student_id")} AS student,
      p.usn,k.attendance_percent,k.reason,k.requester_role,${studentName("$1", "ru.id", "ru.name")} AS requested_by,k.state,k.hod_reason,k.decision_reason,k.created_at
    FROM attendance_condonation k JOIN offering o ON (o.institution_id,o.id)=(k.institution_id,k.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN "user" u ON u.id=k.student_id JOIN "user" ru ON ru.id=k.requested_by LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(k.institution_id,k.student_id)
    WHERE k.institution_id=$1 AND ${who}
    ORDER BY k.state NOT IN ('requested','recommended'),k.created_at DESC`, [scope.institution, scope.account])).rows
    .map(r => ({ ...r, attendance_percent: Number(r.attendance_percent) }));
}

/** Every scheme of the college with its rule in force. Read by staff who see eligibility; set by the office or a department head. */
export async function eligibilityRules(scope: Scope) {
  if (!["admin", "hod", "principal"].includes(scope.role)) return null;
  const { rows: schemes } = await db.query<{ id: string; name: string }>(`SELECT sc.id,sc.name FROM academic_scheme sc WHERE sc.institution_id=$1
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL) ORDER BY sc.name`,
  [scope.institution, scope.account, scope.role]);
  const current = await rules(db, scope.institution);
  return { editable: scope.role !== "principal", schemes: schemes.map(s => ({ ...s, rule: current.find(r => r.scheme_id === s.id) ?? null })) };
}

async function lockMember(client: PoolClient, scope: Scope, roles: Scope["role"][]) {
  if (!roles.includes(scope.role) || !(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, scope.role])).rowCount) throw unavailable();
}
const percent = z.coerce.number().int().min(0).max(100);
const ruleInput = z.object({ scheme: z.uuid(), revision: z.coerce.number().int().min(0), cie_max_marks: z.coerce.number().int().min(1).max(200),
  cie_min_percent: percent, attendance_min_percent: percent.min(1), condonation_floor_percent: percent,
  confirmed: z.literal("yes").optional(), source: z.string().trim().max(300).optional() })
  .refine(v => v.condonation_floor_percent <= v.attendance_min_percent, { message: "The condonation band must start at or below the attendance minimum." })
  .refine(v => !v.confirmed || !!v.source, { message: "Name the source (for example the university circular) to mark the values confirmed." });

/** The office or a department head sets a scheme's values as a new revision; a stale revision is refused. */
export async function saveEligibilityRule(scope: Scope, raw: unknown) {
  const input = ruleInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, ["admin", "hod"]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`see-rule:${scope.institution}:${input.scheme}`]);
    const { rows: [head] } = await client.query<{ revision: number }>("SELECT coalesce(max(revision),0) AS revision FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2",
      [scope.institution, input.scheme]);
    if (head.revision !== input.revision) throw new WorkflowError("The rule changed. Refresh and review the current values.");
    try {
      await client.query(`INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,attendance_min_percent,condonation_floor_percent,confirmed,source,set_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [scope.institution, input.scheme, head.revision + 1, input.cie_max_marks, input.cie_min_percent, input.attendance_min_percent,
        input.condonation_floor_percent, !!input.confirmed, input.source || null, scope.account]);
    } catch (error) {
      if ((error as { code?: string }).code === "23503") throw new WorkflowError("Choose a scheme of this college.");
      throw error;
    }
    await audit(client, scope, input.scheme, "see_eligibility.rule_saved", head.revision + 1);
  });
}

async function frozenCheck(client: PoolClient, scope: Scope, offering: string) {
  if ((await client.query("SELECT 1 FROM see_eligibility_freeze WHERE institution_id=$1 AND offering_id=$2", [scope.institution, offering])).rowCount)
    throw new WorkflowError("The department head has already frozen this course's eligibility list.");
}
const lockOffering = (client: PoolClient, scope: Scope, offering: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`see-eligibility:${scope.institution}:${offering}`]);

const requestInput = z.object({ offering: z.uuid(), student: z.string().min(1).max(100).optional(),
  reason: z.string().trim().min(1, "Give a reason for the condonation request.").max(500) });
/** A student in the condonation band asks for condonation for one course; a mentor may ask for a current mentee. */
export async function requestCondonation(scope: Scope, raw: unknown) {
  const input = requestInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, ["student", "faculty"]);
    const student = scope.role === "student" ? scope.account : input.student;
    if (!student || (scope.role === "student" && input.student && input.student !== scope.account)) throw unavailable();
    if (scope.role === "faculty" && !(await client.query(`SELECT 1 FROM mentor_assignment WHERE institution_id=$1 AND mentor_id=$2 AND student_id=$3 AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, student])).rowCount) throw unavailable();
    await lockOffering(client, scope, input.offering);
    await frozenCheck(client, scope, input.offering);
    const [row] = (await load(client, scope.institution, [input.offering], [student]))[0]?.rows ?? [];
    if (!row) throw unavailable();
    if (row.status !== "condonable" || row.condonation) throw new WorkflowError("Condonation can be asked only while attendance is inside the condonation band and no request is open.");
    const { rows: [k] } = await client.query<{ id: string }>(`INSERT INTO attendance_condonation (institution_id,offering_id,student_id,requested_by,requester_role,reason,attendance_percent)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.offering, student, scope.account, scope.role === "student" ? "student" : "mentor",
      input.reason, row.attendance_percent]);
    await audit(client, scope, k.id, "condonation.requested", undefined, student);
    return k.id;
  });
}

const reviewInput = z.object({ condonation: z.uuid(), decision: z.enum(["recommend", "decline"]), reason: z.string().trim().min(1, "Give a reason.").max(500) });
/** The head of the course's department recommends a request to the principal or declines it, with a reason. */
export async function reviewCondonation(scope: Scope, raw: unknown) {
  const input = reviewInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, ["hod"]);
    const { rows: [k] } = await client.query<{ offering_id: string; student_id: string; state: string }>(`SELECT k.offering_id,k.student_id,k.state FROM attendance_condonation k
      JOIN offering o ON (o.institution_id,o.id)=(k.institution_id,k.offering_id) WHERE k.institution_id=$1 AND k.id=$3 AND ${heads} AND k.student_id<>$2 FOR UPDATE OF k`,
    [scope.institution, scope.account, input.condonation]);
    if (!k) throw unavailable();
    await lockOffering(client, scope, k.offering_id);
    await frozenCheck(client, scope, k.offering_id);
    if (k.state !== "requested") throw new WorkflowError("This request is already reviewed.");
    const state = input.decision === "recommend" ? "recommended" : "declined";
    await client.query("UPDATE attendance_condonation SET state=$3,hod_by=$4,hod_at=clock_timestamp(),hod_reason=$5 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.condonation, state, scope.account, input.reason]);
    await audit(client, scope, input.condonation, `condonation.${state}`, undefined, k.student_id);
  });
}

const decideInput = z.object({ condonation: z.uuid(), decision: z.enum(["approve", "decline"]), reason: z.string().trim().min(1, "Give a reason.").max(500) });
/** The principal approves or declines a recommended request, with a reason. An approval counts the student as eligible. */
export async function decideCondonation(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, ["principal"]);
    const { rows: [k] } = await client.query<{ offering_id: string; student_id: string; state: string }>(
      "SELECT offering_id,student_id,state FROM attendance_condonation WHERE institution_id=$1 AND id=$2 AND student_id<>$3 FOR UPDATE",
      [scope.institution, input.condonation, scope.account]);
    if (!k) throw unavailable();
    await lockOffering(client, scope, k.offering_id);
    await frozenCheck(client, scope, k.offering_id);
    if (k.state !== "recommended") throw new WorkflowError(k.state === "requested" ? "The department head has not reviewed this request yet." : "This request is already decided.");
    const state = input.decision === "approve" ? "approved" : "declined";
    await client.query("UPDATE attendance_condonation SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.condonation, state, scope.account, input.reason]);
    await audit(client, scope, input.condonation, `condonation.${state}`, undefined, k.student_id);
  });
}

/**
 * The head of the course's department freezes the offering's list, once. Students still waiting on condonation are frozen as not
 * eligible. Every not-eligible student is recorded "not eligible" with the plain reason on each published university sitting of
 * the course, through the exam service. All in one transaction: a refusal anywhere leaves nothing frozen.
 */
export async function freezeEligibility(scope: Scope, raw: unknown) {
  const input = z.object({ offering: z.uuid(), confirm: z.literal("yes", "Tick the box to confirm you reviewed the list.") }).parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, ["hod"]);
    if (!(await offeringsWhere(client, scope, `o.id=$3 AND ${heads}`, [input.offering])).length) throw unavailable();
    await lockOffering(client, scope, input.offering);
    await frozenCheck(client, scope, input.offering);
    const [course] = await load(client, scope.institution, [input.offering]);
    if (!course.rule) throw new WorkflowError("Set the eligibility rule for this course's scheme before freezing the list.");
    const entries = course.rows.map(r => r.status === "condonable"
      ? { ...r, status: "not_eligible" as const, reason: `${r.reason.replace(/^Condonation possible: /, "Not yet: ")}, and condonation was not approved before the list was frozen`.slice(0, 300) }
      : { ...r, status: r.status as "eligible" | "not_eligible", reason: r.reason.slice(0, 300) });
    await client.query(`INSERT INTO see_eligibility_freeze (institution_id,offering_id,scheme_id,rule_revision,frozen_by) VALUES ($1,$2,$3,$4,$5)`,
      [scope.institution, input.offering, course.rule.scheme_id, course.rule.revision, scope.account]);
    for (const e of entries) await client.query(`INSERT INTO see_eligibility_entry (institution_id,offering_id,student_id,status,condoned,cie_percent,attendance_percent,reason)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [scope.institution, input.offering, e.student_id, e.status, e.condonation?.state === "approved" && e.status === "eligible",
      e.cie_percent, e.attendance_percent, e.reason]);
    const blocked = entries.filter(e => e.status === "not_eligible");
    const { rows: sittings } = await client.query<{ id: string }>(`SELECT id FROM exam_sitting WHERE institution_id=$1 AND offering_id=$2 AND kind='external' AND state='published'
      ORDER BY lower(slot),id`, [scope.institution, input.offering]);
    const byReason = new Map<string, typeof blocked>();
    for (const e of blocked) byReason.set(e.reason, [...byReason.get(e.reason) ?? [], e]);
    for (const sitting of sittings) for (const [note, group] of byReason)
      await writeRegistrations(client, scope, { sitting: sitting.id, students: group.map(e => e.student_id), status: "not_eligible", note });
    await audit(client, scope, input.offering, "see_eligibility.frozen", course.rule.revision);
    return { eligible: entries.length - blocked.length, notEligible: blocked.length, sittings: sittings.length };
  });
}

/** A private CSV of one offering's list, for its department head or a teacher of it. Null for anyone else. */
export async function eligibilitySheet(scope: Scope, offering: string) {
  if (!z.uuid().safeParse(offering).success) return null;
  const course = (await eligibilityCourses(scope)).find(c => c.offering_id === offering);
  if (!course) return null;
  await transaction(async client => { await lockMember(client, scope, ["hod", "faculty"]); await audit(client, scope, offering, "see_eligibility.exported"); });
  const max = course.rule?.cie_max_marks;
  return { name: `${course.course}-${course.section}`.replace(/[^\w-]+/g, "-").toLowerCase(), body: csv([
    ["Student", "USN", max ? `Internal marks (out of ${max})` : "Internal marks", "Internal %", "Attendance %", "Excused absences", "Status", "Reason", "Frozen"],
    ...course.rows.map(r => [r.name, r.usn, r.cie_scaled, r.cie_percent, r.attendance_percent, r.excused, r.status ? statusLabels[r.status] : "Not assessed", r.reason,
      course.frozen ? "Yes" : "No"])]) };
}
