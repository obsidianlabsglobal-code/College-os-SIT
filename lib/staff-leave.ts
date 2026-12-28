import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { lockSchedule } from "./academic-day";
import { firstClash } from "./timetable-grid";
import { once } from "./send-once";
import { onlyFor, stale } from "./workflow-error";

// Staff leave and class cover. A teacher asks for leave; the HOD of their department approves or declines with a note, and
// leave longer than the college's threshold also needs the principal. For approved leave (or an absence the HOD records),
// the HOD gives each affected class to a free teacher. The substitute is told in the app, sees the class on Today and may
// record its attendance while the cover stands (lib/academic-day.ts activeCover).

// Built-in until the college sets its own. Not confirmed by the college: shown as "suggested" on the leave page.
export const BUILT_IN_KINDS = ["Casual leave", "On duty", "Earned leave", "Other"];
export const BUILT_IN_PRINCIPAL_AFTER = 3;
const ABSENCE = "Absence";
const NIL = "00000000-0000-0000-0000-000000000000";

const unavailable = stale;

// $1 institution. The department owning most of the subjects a teacher teaches now (ties: lowest id).
const homeDepartment = (account: string) => `(SELECT hc.department_id FROM roster hr JOIN membership hm USING (institution_id,account_id,role)
  JOIN offering ho ON (ho.institution_id,ho.id)=(hr.institution_id,hr.offering_id) JOIN course hc ON (hc.institution_id,hc.id)=(ho.institution_id,ho.course_id)
  WHERE hr.institution_id=$1 AND hr.account_id=${account} AND hr.role='faculty' AND hr.ended_at IS NULL AND hm.ended_at IS NULL
  GROUP BY hc.department_id ORDER BY count(*) DESC,hc.department_id LIMIT 1)`;
// $1 institution. A current teacher with at least one subject in one of `departments` (a uuid[] expression). The short names are its own
// (tr, tm, tof, tc): a caller hands in m.account_id, and an m in here would hide it (tests/hidden-aliases.test.ts).
const teachesIn = (account: string, departments: string) => `EXISTS (SELECT 1 FROM roster tr JOIN membership tm USING (institution_id,account_id,role)
  JOIN offering tof ON (tof.institution_id,tof.id)=(tr.institution_id,tr.offering_id) JOIN course tc ON (tc.institution_id,tc.id)=(tof.institution_id,tof.course_id)
  WHERE tr.institution_id=$1 AND tr.account_id=${account} AND tr.role='faculty' AND tr.ended_at IS NULL AND tm.ended_at IS NULL
    AND tc.department_id=ANY(${departments}))`;
const localDay = "(lower(s.slot) AT TIME ZONE i.timezone)::date";

type Querier = Pick<PoolClient, "query">;

async function lockActor(client: PoolClient, scope: Scope) {
  const { rows } = await client.query<{ department_id: string | null }>(`SELECT department_id FROM membership
    WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE`, [scope.institution, scope.account, scope.role]);
  if (!rows.length) throw unavailable();
  return rows.map(row => row.department_id).filter((d): d is string => !!d);
}

const member = (scope: Scope) => db.query<{ department_id: string | null }>(
  "SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL",
  [scope.institution, scope.account, scope.role]).then(r => r.rowCount ? r.rows.map(row => row.department_id).filter((d): d is string => !!d) : null);

export type LeavePolicy = { kinds: string[]; principalAfter: number; revision: number; builtIn: boolean };
async function loadPolicy(client: Querier, institution: string): Promise<LeavePolicy> {
  const { rows: [row] } = await client.query<{ kinds: string[]; principal_after_days: string; revision: number }>(
    "SELECT kinds,principal_after_days,revision FROM staff_leave_policy WHERE institution_id=$1", [institution]);
  return row ? { kinds: row.kinds, principalAfter: Number(row.principal_after_days), revision: row.revision, builtIn: false }
    : { kinds: BUILT_IN_KINDS, principalAfter: BUILT_IN_PRINCIPAL_AFTER, revision: 0, builtIn: true };
}
export async function leavePolicy(scope: Scope) {
  return (await member(scope)) ? loadPolicy(db, scope.institution) : null;
}

const policyInput = z.object({
  revision: z.number().int().min(0),
  kinds: z.array(z.string().trim().min(1).max(40)).min(1, "Keep at least one kind of leave.").max(12)
    .refine(list => new Set(list.map(k => k.toLowerCase())).size === list.length, "Give each kind of leave a different name."),
  principalAfter: z.number().min(0.5, "Use at least half a day.").max(60).multipleOf(0.5, "Use whole or half days."),
});
/** The office or the principal sets the leave kinds and the principal's threshold. A stale revision is refused. */
export async function saveLeavePolicy(scope: Scope, raw: unknown) {
  const input = policyInput.parse(raw);
  if (scope.role !== "admin" && scope.role !== "principal") throw onlyFor("admin", "principal");
  await transaction(async client => {
    await lockActor(client, scope);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`leave-policy:${scope.institution}`]);
    const current = await loadPolicy(client, scope.institution);
    if (current.revision !== input.revision) throw new WorkflowError("The leave settings changed. Refresh and review them.");
    await client.query(`INSERT INTO staff_leave_policy (institution_id,kinds,principal_after_days,updated_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id) DO UPDATE SET kinds=EXCLUDED.kinds,principal_after_days=EXCLUDED.principal_after_days,
        revision=staff_leave_policy.revision+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [scope.institution, input.kinds, input.principalAfter, scope.account]);
    await audit(client, scope, scope.institution, "leave.policy_saved", current.revision + 1);
  });
}

export const leaveDays = (from: string, to: string, halfDay: boolean) => halfDay ? 0.5 : (Date.parse(to) - Date.parse(from)) / 86400000 + 1;

const requestInput = z.object({
  kind: z.string("Choose the kind of leave.").trim().min(1, "Choose the kind of leave.").max(40, "Choose one of the kinds listed."),
  from: z.iso.date("Choose the first day."), to: z.iso.date("Choose the last day."), halfDay: z.boolean(),
  reason: z.string("Enter a reason.").trim().min(1, "Enter a reason.").max(500, "Use at most 500 letters."),
}).refine(v => v.to >= v.from, { message: "The last day must not be before the first day.", path: ["to"] })
  .refine(v => !v.halfDay || v.from === v.to, { message: "A half day is a single day.", path: ["halfDay"] })
  .refine(v => leaveDays(v.from, v.to, false) <= 60, { message: "Ask for at most 60 days at a time.", path: ["to"] });

/** Leave is often asked for afterwards; the same time back as a student's missed days (lib/attendance-exceptions.ts). */
export const LEAVE_BACK_DAYS = 60;
const inReach = async (client: Querier, institution: string, from: string) => {
  const { rows: [d] } = await client.query<{ early: boolean }>(`SELECT $2::date<(clock_timestamp() AT TIME ZONE timezone)::date-${LEAVE_BACK_DAYS} AS early FROM institution WHERE id=$1`, [institution, from]);
  const words = `Choose a day in the last ${LEAVE_BACK_DAYS} days, or later.`;
  if (d.early) throw new WorkflowError(words, { from: words });
};

/** A teacher asks for leave. It goes to the HOD of the department they teach for. */
export async function requestLeave(scope: Scope, raw: unknown, key?: string) {
  const v = requestInput.parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(client => once(client, scope, "leave-request", key, v, async () => {
    await lockActor(client, scope);
    // One request at a time from one person, so two for the same day cannot both pass the check below.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`leave:${scope.institution}:${scope.account}`]);
    await inReach(client, scope.institution, v.from);
    const policy = await loadPolicy(client, scope.institution);
    if (!policy.kinds.includes(v.kind)) throw new WorkflowError("Choose one of the kinds of leave listed.", { kind: "Choose one of the kinds of leave listed." });
    const { rows: [home] } = await client.query<{ department_id: string | null }>(`SELECT ${homeDepartment("$2")} AS department_id`, [scope.institution, scope.account]);
    if (!home?.department_id) throw new WorkflowError("You have no subjects yet, so there is no department head to ask. Ask the office to add your subjects.");
    const overlap = await client.query(`SELECT 1 FROM staff_leave WHERE institution_id=$1 AND account_id=$2 AND state<>'declined'
      AND daterange(starts_on,ends_on,'[]') && daterange($3::date,$4::date,'[]')`, [scope.institution, scope.account, v.from, v.to]);
    if (overlap.rowCount) throw new WorkflowError("You already have leave on some of these days.", { from: "You already have leave on some of these days. See Your leave below." });
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO staff_leave
        (institution_id,account_id,department_id,kind,starts_on,ends_on,half_day,reason,needs_principal,requested_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$2) RETURNING id`,
    [scope.institution, scope.account, home.department_id, v.kind, v.from, v.to, v.halfDay, v.reason, leaveDays(v.from, v.to, v.halfDay) > policy.principalAfter]);
    await audit(client, scope, row.id, "leave.requested");
    return row.id;
  }));
}

/** The teacher takes back their own request while the department head has not decided. The record stays, marked as taken back. */
export function takeBackLeave(scope: Scope, raw: unknown) {
  const { leave } = z.object({ leave: z.uuid() }).parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    await lockActor(client, scope);
    const { rows: [row] } = await client.query<{ state: string; withdrawn: boolean }>(`SELECT state,withdrawn_at IS NOT NULL AS withdrawn FROM staff_leave
      WHERE institution_id=$1 AND id=$2 AND account_id=$3 AND requested_by=$3 FOR UPDATE`, [scope.institution, leave, scope.account]);
    if (!row) throw stale();
    if (row.withdrawn) return;
    if (row.state !== "pending") throw new WorkflowError("Your department head has already decided this request, so it cannot be taken back. Talk to them if your plans changed.");
    await client.query("UPDATE staff_leave SET state='declined',withdrawn_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [scope.institution, leave]);
    await audit(client, scope, leave, "leave.withdrawn");
  });
}

const decisionInput = z.object({ leave: z.uuid(), decision: z.enum(["approve", "decline"]), note: z.string().trim().max(500).default("") })
  .refine(v => v.decision === "approve" || v.note, { message: "Say why you are declining. The teacher sees this.", path: ["note"] });

/** The HOD decides a pending request of their department; the principal decides one the HOD passed on. */
export async function decideLeave(scope: Scope, raw: unknown) {
  const v = decisionInput.parse(raw);
  if (scope.role !== "hod" && scope.role !== "principal") throw onlyFor("hod", "principal");
  return transaction(async client => {
    const departments = await lockActor(client, scope);
    const { rows: [leave] } = await client.query<{ state: string; needs_principal: boolean; department_id: string; account_id: string; hod_by: string | null; principal_by: string | null; withdrawn: boolean }>(
      "SELECT state,needs_principal,department_id,account_id,hod_by,principal_by,withdrawn_at IS NOT NULL AS withdrawn FROM staff_leave WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, v.leave]);
    if (!leave || leave.account_id === scope.account) throw stale();
    const note = v.note || null;
    let state: string;
    // The same person's second press of the same decision: it stands, and nothing is written again.
    const agrees = v.decision === "decline" ? leave.state === "declined" : leave.state === "approved" || (scope.role === "hod" && leave.state === "with_principal");
    const decidedBy = scope.role === "hod" ? leave.hod_by : leave.principal_by;
    if (agrees && decidedBy === scope.account && (scope.role !== "hod" || departments.includes(leave.department_id))) return leave.state;
    if (leave.withdrawn && scope.role === "hod" && departments.includes(leave.department_id)) throw new WorkflowError("The teacher took this request back, so there is nothing to decide.");
    if (scope.role === "hod") {
      if (leave.state !== "pending" || !departments.includes(leave.department_id)) throw new WorkflowError("This request was already decided or is not in your department.");
      state = v.decision === "decline" ? "declined" : leave.needs_principal ? "with_principal" : "approved";
      await client.query("UPDATE staff_leave SET state=$3,hod_by=$4,hod_note=$5,hod_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
        [scope.institution, v.leave, state, scope.account, note]);
    } else {
      if (leave.state !== "with_principal") throw new WorkflowError("This request is not waiting for the principal.");
      state = v.decision === "decline" ? "declined" : "approved";
      await client.query("UPDATE staff_leave SET state=$3,principal_by=$4,principal_note=$5,principal_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
        [scope.institution, v.leave, state, scope.account, note]);
    }
    await audit(client, scope, v.leave, `leave.${state}`);
    return state;
  });
}

const absenceInput = z.object({ teacher: z.string().min(1).max(100), date: z.iso.date("Choose the day."), halfDay: z.boolean(),
  reason: z.string().trim().max(500).default("") });
/** The HOD records a single absence (no request), approved at once, so its classes can be covered. */
export async function recordAbsence(scope: Scope, raw: unknown) {
  const v = absenceInput.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  return transaction(async client => {
    const departments = await lockActor(client, scope);
    await inReach(client, scope.institution, v.date);
    const { rows: [teacher] } = await client.query<{ department_id: string }>(`SELECT ${homeDepartment("$2")} AS department_id
      WHERE ${teachesIn("$2", "$3::uuid[]")}`, [scope.institution, v.teacher, departments]);
    if (!teacher || v.teacher === scope.account) throw new WorkflowError("Choose a teacher of your department.");
    const department = departments.includes(teacher.department_id) ? teacher.department_id : departments[0];
    const existing = await client.query<{ id: string }>(`SELECT id FROM staff_leave WHERE institution_id=$1 AND account_id=$2 AND state='approved'
      AND $3::date BETWEEN starts_on AND ends_on ORDER BY created_at LIMIT 1`, [scope.institution, v.teacher, v.date]);
    if (existing.rows[0]) return existing.rows[0].id;
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO staff_leave (institution_id,account_id,department_id,kind,starts_on,ends_on,
        half_day,reason,needs_principal,state,requested_by,hod_by,hod_at) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,false,'approved',$8,$8,clock_timestamp()) RETURNING id`,
    [scope.institution, v.teacher, department, ABSENCE, v.date, v.halfDay, v.reason || "Recorded by the department head", scope.account]);
    await audit(client, scope, row.id, "leave.absence_recorded");
    return row.id;
  });
}

export type LeaveClass = { id: string; course: string; section: string; start: Date; finish: Date; state: string; substitute: string | null };
export type LeaveRow = { id: string; teacher: string; teacher_id: string; kind: string; starts_on: string; ends_on: string; half_day: boolean; reason: string;
  state: "pending" | "with_principal" | "approved" | "declined" | "withdrawn"; needs_principal: boolean; hod_note: string | null; principal_note: string | null;
  recorded_by_hod: boolean; created_at: Date; classes: LeaveClass[] };

// The teacher's classes on the leave's days (published or held), with any active cover.
const leaveSelect = `SELECT l.id,u.name AS teacher,l.account_id AS teacher_id,l.kind,to_char(l.starts_on,'YYYY-MM-DD') AS starts_on,
    to_char(l.ends_on,'YYYY-MM-DD') AS ends_on,l.half_day,l.reason,CASE WHEN l.withdrawn_at IS NOT NULL THEN 'withdrawn' ELSE l.state END AS state,l.needs_principal,l.hod_note,l.principal_note,
    l.requested_by<>l.account_id AS recorded_by_hod,l.created_at,
    coalesce((SELECT json_agg(json_build_object('id',s.id,'course',c.name,'section',sec.name||coalesce(' · '||lb.name,''),'start',lower(s.slot),
        'finish',upper(s.slot),'state',s.state,'substitute',(SELECT su.name FROM class_substitution cs JOIN "user" su ON su.id=cs.substitute_id
          WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.ended_at IS NULL)) ORDER BY lower(s.slot),s.id)
      FROM class_session s JOIN institution i ON i.id=s.institution_id
      JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id) LEFT JOIN lab_batch lb ON (lb.institution_id,lb.id)=(s.institution_id,s.batch_id)
      WHERE s.institution_id=l.institution_id AND s.faculty_id=l.account_id AND s.state IN ('published','conducted')
        AND ${localDay} BETWEEN l.starts_on AND l.ends_on),'[]') AS classes
  FROM staff_leave l JOIN "user" u ON u.id=l.account_id`;
const parse = (rows: LeaveRow[]) => rows.map(row => ({ ...row, created_at: new Date(row.created_at),
  classes: row.classes.map(c => ({ ...c, start: new Date(c.start), finish: new Date(c.finish) })) }));

/** A teacher's own leave, newest first. */
export async function myLeave(scope: Scope) {
  if (scope.role !== "faculty" || !(await member(scope))) return [];
  return parse((await db.query<LeaveRow>(`${leaveSelect} WHERE l.institution_id=$1 AND l.account_id=$2 ORDER BY l.starts_on DESC,l.created_at DESC LIMIT 60`,
    [scope.institution, scope.account])).rows);
}

/** What waits for this person's decision: the HOD's department requests, or the requests passed to the principal. */
export async function leaveQueue(scope: Scope) {
  const departments = await member(scope);
  if (!departments) return [];
  if (scope.role === "hod") return parse((await db.query<LeaveRow>(`${leaveSelect}
    WHERE l.institution_id=$1 AND l.state='pending' AND l.department_id=ANY($2::uuid[]) AND l.account_id<>$3 ORDER BY l.starts_on,l.created_at`,
  [scope.institution, departments, scope.account])).rows);
  if (scope.role === "principal") return parse((await db.query<LeaveRow>(`${leaveSelect}
    WHERE l.institution_id=$1 AND l.state='with_principal' ORDER BY l.starts_on,l.created_at`, [scope.institution])).rows);
  return [];
}

/** HOD: the department's leave (approved, or still waiting) touching the seven days from `monday`, and approved leave still needing cover. */
export async function departmentLeave(scope: Scope, monday: string) {
  const departments = await member(scope);
  if (scope.role !== "hod" || !departments) return null;
  const [week, teachers] = await Promise.all([
    db.query<LeaveRow>(`${leaveSelect} WHERE l.institution_id=$1 AND l.department_id=ANY($2::uuid[]) AND l.state<>'declined'
      AND daterange(l.starts_on,l.ends_on,'[]') && daterange($3::date,$3::date+6,'[]') ORDER BY u.name,l.starts_on`, [scope.institution, departments, monday]),
    db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL AND m.account_id<>$3 AND ${teachesIn("m.account_id", "$2::uuid[]")}
      ORDER BY u.name,u.id`, [scope.institution, departments, scope.account]),
  ]);
  return { week: parse(week.rows), teachers: teachers.rows };
}

export type CoverClass = LeaveClass & { substitute_id: string | null; ended: boolean; free: { id: string; name: string }[] };
/** HOD: one approved leave of their department, each affected class with the teachers free at that time. */
export async function coverPlan(scope: Scope, leave: string) {
  const departments = await member(scope);
  if (scope.role !== "hod" || !departments || !z.uuid().safeParse(leave).success) return null;
  const { rows: [row] } = await db.query<LeaveRow>(`${leaveSelect} WHERE l.institution_id=$1 AND l.id=$2 AND l.department_id=ANY($3::uuid[])`,
    [scope.institution, leave, departments]);
  if (!row) return null;
  const { rows } = await db.query<CoverClass>(`SELECT s.id,upper(s.slot)<=now() AS ended,
      (SELECT cs.substitute_id FROM class_substitution cs WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.ended_at IS NULL) AS substitute_id,
      coalesce((SELECT json_agg(json_build_object('id',u.id,'name',u.name) ORDER BY u.name,u.id) FROM membership m JOIN "user" u ON u.id=m.account_id
        WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL AND m.account_id<>s.faculty_id AND ${teachesIn("m.account_id", "$3::uuid[]")}
          AND ${freeAt("m.account_id")}),'[]') AS free
    FROM class_session s JOIN institution i ON i.id=s.institution_id JOIN staff_leave l ON l.institution_id=s.institution_id AND l.id=$2
    WHERE s.institution_id=$1 AND s.faculty_id=l.account_id AND s.state IN ('published','conducted') AND ${localDay} BETWEEN l.starts_on AND l.ends_on`,
  [scope.institution, leave, departments]);
  const extra = new Map(rows.map(r => [r.id, r]));
  const [parsed] = parse([row]);
  return { ...parsed, classes: parsed.classes.map(c => ({ ...c, substitute_id: extra.get(c.id)?.substitute_id ?? null, ended: !!extra.get(c.id)?.ended,
    free: extra.get(c.id)?.free ?? [] })) as CoverClass[] };
}

// $1 institution; `s` the class to cover, `i` its institution. Free: no class of their own at that time (draft, published or held,
// as the timetable grid checks), no other cover at that time, and not on approved leave that day.
const freeAt = (account: string) => `NOT EXISTS (SELECT 1 FROM class_session o WHERE o.institution_id=$1 AND o.faculty_id=${account}
    AND o.state IN ('draft','published','conducted') AND o.slot && s.slot)
  AND NOT EXISTS (SELECT 1 FROM class_substitution oc JOIN class_session o ON (o.institution_id,o.id)=(oc.institution_id,oc.session_id)
    WHERE oc.institution_id=$1 AND oc.substitute_id=${account} AND oc.ended_at IS NULL AND o.id<>s.id AND o.state IN ('published','conducted') AND o.slot && s.slot)
  AND NOT EXISTS (SELECT 1 FROM staff_leave ol WHERE ol.institution_id=$1 AND ol.account_id=${account} AND ol.state='approved'
    AND ${localDay} BETWEEN ol.starts_on AND ol.ends_on)`;

const coverInput = z.object({ leave: z.uuid(), session: z.uuid(), substitute: z.string().min(1).max(100) });
/** HOD: give one affected class to a free teacher of the department (replacing any earlier cover) and tell them in the app. */
export async function assignCover(scope: Scope, raw: unknown) {
  const v = coverInput.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  return transaction(async client => {
    const departments = await lockActor(client, scope);
    await lockSchedule(client, scope.institution);
    const { rows: [target] } = await client.query<{ slot: string; faculty_id: string }>(`SELECT s.slot::text,s.faculty_id FROM class_session s
      JOIN institution i ON i.id=s.institution_id JOIN staff_leave l ON l.institution_id=s.institution_id AND l.id=$2
      WHERE s.institution_id=$1 AND s.id=$3 AND s.faculty_id=l.account_id AND s.state='published' AND upper(s.slot)>now()
        AND l.state='approved' AND l.department_id=ANY($4::uuid[]) AND ${localDay} BETWEEN l.starts_on AND l.ends_on
      FOR UPDATE OF s FOR SHARE OF l`, [scope.institution, v.leave, v.session, departments]);
    if (!target) throw new WorkflowError("This class can no longer be covered. It may have ended or changed; refresh the page.");
    const { rows: [sub] } = await client.query<{ name: string }>(`SELECT u.name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL AND $2<>$3 AND ${teachesIn("$2", "$4::uuid[]")}
      FOR SHARE OF m`, [scope.institution, v.substitute, target.faculty_id, departments]);
    if (!sub) throw new WorkflowError("Choose a teacher of your department.");
    // The timetable grid's own clash check for the substitute's classes, then covers and leave.
    const clash = await firstClash(client, scope.institution, { slots: [target.slot], section: NIL, faculty: v.substitute, room: NIL, batch: null, skip: [],
      states: ["draft", "published", "conducted"] });
    const busy = clash || (await client.query(`SELECT 1 FROM class_session s JOIN institution i ON i.id=s.institution_id
      WHERE s.institution_id=$1 AND s.id=$3 AND NOT (${freeAt("$2")})`, [scope.institution, v.substitute, v.session])).rowCount;
    if (busy) throw new WorkflowError(`${sub.name} is not free at that time. Choose another teacher.`);
    await client.query("UPDATE class_substitution SET ended_at=clock_timestamp(),ended_by=$3 WHERE institution_id=$1 AND session_id=$2 AND ended_at IS NULL",
      [scope.institution, v.session, scope.account]);
    await client.query("INSERT INTO class_substitution (institution_id,session_id,leave_id,substitute_id,assigned_by) VALUES ($1,$2,$3,$4,$5)",
      [scope.institution, v.session, v.leave, v.substitute, scope.account]);
    await audit(client, scope, v.session, "class.cover_assigned", undefined, v.substitute);
    await client.query(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
      SELECT $1,$2,(SELECT max(id) FROM audit_event WHERE institution_id=$1 AND entity_id=$3 AND action='class.cover_assigned' AND actor_id=$4),'cover',$3,
        left('You are taking '||c.name||' · '||sec.name||' on '||to_char(lower(s.slot) AT TIME ZONE i.timezone,'Dy DD Mon, FMHH12:MI AM')||' (cover)',300)
      FROM class_session s JOIN institution i ON i.id=s.institution_id JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
      WHERE s.institution_id=$1 AND s.id=$3`, [scope.institution, v.substitute, v.session, scope.account]);
    return sub.name;
  });
}

const endInput = z.object({ session: z.uuid() });
/** HOD: take back a cover (the substitute loses the class at once). */
export async function endCover(scope: Scope, raw: unknown) {
  const v = endInput.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  return transaction(async client => {
    const departments = await lockActor(client, scope);
    const { rowCount } = await client.query(`UPDATE class_substitution cs SET ended_at=clock_timestamp(),ended_by=$3
      FROM staff_leave l WHERE cs.institution_id=$1 AND cs.session_id=$2 AND cs.ended_at IS NULL
        AND (l.institution_id,l.id)=(cs.institution_id,cs.leave_id) AND l.department_id=ANY($4::uuid[])`,
    [scope.institution, v.session, scope.account, departments]);
    if (!rowCount) throw new WorkflowError("This class has no cover to remove.");
    await audit(client, scope, v.session, "class.cover_ended");
  });
}
