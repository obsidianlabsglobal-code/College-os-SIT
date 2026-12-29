import type { PoolClient } from "pg";
import { z } from "zod";
import { WorkflowError } from "./assignments";
import { requestCategories, type RequestCategory } from "./connected";
import { db, transaction } from "./db";
import { marksPercent, publishedMarksOf, type PublishedMarks } from "./published-marks";
import type { Scope } from "./scope";
import { tellDeciders } from "./waiting";
import { studentName } from "./student-name";
import { notSuspendedSql } from "./suspension-sql";
import { tripServiceStateSql } from "./transport/service-state";
import { once } from "./send-once";

// GU-001 to GU-011, built against the PROPOSED policy in docs/GUARDIAN_POLICY_PROPOSAL.md, which no college has approved.
// Nothing works for a college until its office records that the college approved a guardian policy (the switch). A guardian
// signs in with their own account, never the student's; the office checks identity offline and records only the outcome.
// Every guardian read runs in one transaction that locks and re-checks the switch, the verified relationship, a live grant for
// that record type and the student's current membership, writes a metadata-only audit event, then reads. Nothing is cached.

export const recordTypes = ["progress", "attendance", "notices", "messages", "service_requests", "transport", "meetings"] as const;
export type RecordType = typeof recordTypes[number];
export const recordLabel: Record<RecordType, string> = {
  progress: "Progress summary (published results)", attendance: "Attendance records", notices: "Notices for guardians",
  messages: "Messages with my teachers", service_requests: "Service requests on my behalf", transport: "Bus route and today's trips",
  meetings: "Meetings with my teachers",
};
export const relationships = ["parent", "legal_guardian", "other_family", "sponsor"] as const;
export const relationshipLabel: Record<typeof relationships[number], string> = { parent: "Parent", legal_guardian: "Legal guardian", other_family: "Other family member", sponsor: "Sponsor" };
export const evidenceTypes = ["government_photo_id", "college_admission_record", "birth_certificate", "guardianship_order", "other"] as const;
export const evidenceLabel: Record<typeof evidenceTypes[number], string> = {
  government_photo_id: "Government photo ID", college_admission_record: "College admission record", birth_certificate: "Birth certificate",
  guardianship_order: "Court or guardianship order", other: "Other document",
};
export const MAX_GRANT_DAYS = 180;
export const MAX_OPEN_LINKS = 3;

/** A signed-in person acting as a guardian: only their own account, never a workspace role. */
export type GuardianActor = { id: string; email: string };

const unavailable = () => new WorkflowError("This is not available.");
const switchedOff = () => new WorkflowError("Guardian access is switched off at this college.");

/** SQL: the college's guardian switch, from its latest recorded decision. Off when nothing is recorded. */
export const guardianGateSql = (institution: string) => `coalesce((SELECT gp.state='approved' FROM guardian_policy_decision gp
  WHERE gp.institution_id=${institution} ORDER BY gp.seq DESC LIMIT 1),false)`;

/** SQL: the student is a current, unsuspended student of the college in a switched-on department. */
const studentCurrentSql = (institution: string, student: string) => `(EXISTS (SELECT 1 FROM membership sm WHERE sm.institution_id=${institution}
    AND sm.account_id=${student} AND sm.role='student' AND sm.ended_at IS NULL AND ${notSuspendedSql("sm.institution_id", "sm.account_id")})
  AND (EXISTS (SELECT 1 FROM membership am JOIN department ad ON (ad.institution_id,ad.id)=(am.institution_id,am.department_id) AND ad.active
      WHERE am.institution_id=${institution} AND am.account_id=${student} AND am.role='student' AND am.ended_at IS NULL)
    OR EXISTS (SELECT 1 FROM roster ar JOIN offering ao ON (ao.institution_id,ao.id)=(ar.institution_id,ar.offering_id)
      JOIN course ac ON (ac.institution_id,ac.id)=(ao.institution_id,ao.course_id)
      JOIN department ad ON (ad.institution_id,ad.id)=(ac.institution_id,ac.department_id) AND ad.active
      WHERE ar.institution_id=${institution} AND ar.account_id=${student} AND ar.role='student' AND ar.ended_at IS NULL)))`;

/** SQL: a link is active — accepted by the guardian, confirmed by the student, identity verified by the office, not ended, the
 * college switch on, the student current, and the guardian holding no membership of the college (separate identity). */
export const linkActiveSql = (l: string) => `(${l}.ended_at IS NULL AND ${l}.guardian_id IS NOT NULL AND ${l}.student_confirmed_at IS NOT NULL
  AND ${l}.identity_outcome='verified' AND ${guardianGateSql(`${l}.institution_id`)} AND ${studentCurrentSql(`${l}.institution_id`, `${l}.student_id`)}
  AND NOT EXISTS (SELECT 1 FROM membership gm WHERE gm.institution_id=${l}.institution_id AND gm.account_id=${l}.guardian_id AND gm.ended_at IS NULL))`;

/** SQL: a grant row is live now and covers the record type (SQL expression). */
const grantLiveSql = (g: string, type: string) => `(${g}.revoked_at IS NULL AND clock_timestamp() >= ${g}.starts_at
  AND clock_timestamp() < ${g}.expires_at AND ${type}=ANY(${g}.record_types))`;

/** SQL: `guardian` holds an active link at `institution` with a live transport grant (bus alerts on their phone), optionally
 * for one `student`. The same checks as holdTransportAccess in lib/transport/guardian-map.ts, without the read audit. */
export const guardianTransportSql = (institution: string, guardian: string, student?: string) => `EXISTS (SELECT 1 FROM guardian_link gtl
  JOIN guardian_grant gtg ON (gtg.institution_id,gtg.link_id)=(gtl.institution_id,gtl.id)
  WHERE gtl.institution_id=${institution} AND gtl.guardian_id=${guardian}${student ? ` AND gtl.student_id=${student}` : ""}
    AND ${linkActiveSql("gtl")} AND ${grantLiveSql("gtg", "'transport'")})`;

/** SQL: `account` is one of the student's authorized teachers: their current mentor or a current teacher of a course they are on. */
export const authorizedFacultySql = (institution: string, student: string, account: string) => `(EXISTS (SELECT 1 FROM membership fm
    WHERE fm.institution_id=${institution} AND fm.account_id=${account} AND fm.role IN ('faculty','hod') AND fm.ended_at IS NULL
      AND ${notSuspendedSql("fm.institution_id", "fm.account_id")})
  AND (EXISTS (SELECT 1 FROM mentor_assignment ma WHERE ma.institution_id=${institution} AND ma.student_id=${student} AND ma.mentor_id=${account} AND ma.ended_at IS NULL)
    OR EXISTS (SELECT 1 FROM roster fr JOIN roster sr ON (sr.institution_id,sr.offering_id)=(fr.institution_id,fr.offering_id)
      WHERE fr.institution_id=${institution} AND fr.account_id=${account} AND fr.role='faculty' AND fr.ended_at IS NULL
        AND sr.account_id=${student} AND sr.role='student' AND sr.ended_at IS NULL)))`;

async function log(client: Pick<PoolClient, "query">, institution: string, actor: string, entity: string, action: string, subject?: string) {
  await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id) VALUES ($1,$2,$3,$4,$5)",
    [institution, actor, entity, action, subject ?? null]);
  await tellDeciders(client, institution, actor, entity, action);
}

async function holdMember(client: PoolClient, scope: Scope, role: "admin" | "student") {
  if (scope.role !== role) throw unavailable();
  const { rowCount } = await client.query(`SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
    AND ${notSuspendedSql("m.institution_id", "m.account_id")} FOR SHARE OF m`, [scope.institution, scope.account, role]);
  if (!rowCount) throw unavailable();
}

async function holdGateOn(client: PoolClient, institution: string) {
  const { rows: [row] } = await client.query<{ on: boolean }>(`SELECT ${guardianGateSql("$1")} AS on`, [institution]);
  if (!row.on) throw switchedOff();
}

// ---------------------------------------------------------------------------------------------------------------------------
// The switch (office only).

export type PolicyDecision = { id: string; state: "approved" | "withdrawn"; approved_by: string | null; approved_on: string | null;
  policy_version: string | null; policy_reference: string | null; reason: string | null; recorded_by: string; recorded_at: Date };

/** Whether guardian access is on at this college. Any current member may know; only the office sees the decision history. */
export async function guardianPolicy(scope: Scope) {
  const { rows: [row] } = await db.query<{ on: boolean; member: boolean }>(`SELECT ${guardianGateSql("$1")} AS on,
    EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL) AS member`,
  [scope.institution, scope.account, scope.role]);
  if (!row.member) return { on: false, history: [] as PolicyDecision[] };
  const history = scope.role !== "admin" ? [] : (await db.query<PolicyDecision>(`SELECT d.id,d.state,d.approved_by,to_char(d.approved_on,'YYYY-MM-DD') AS approved_on,
      d.policy_version,d.policy_reference,d.reason,u.name AS recorded_by,d.recorded_at
    FROM guardian_policy_decision d JOIN "user" u ON u.id=d.recorded_by WHERE d.institution_id=$1 ORDER BY d.seq DESC LIMIT 20`, [scope.institution])).rows;
  return { on: row.on, history };
}

const approvalInput = z.object({ approvedBy: z.string().trim().min(2).max(160), approvedOn: z.iso.date(),
  version: z.string().trim().min(1).max(60), reference: z.string().trim().min(1).max(300) });
/** The office records that the college approved a guardian policy: who, when, which version and where its text is kept. */
export function recordGuardianPolicyApproval(scope: Scope, raw: unknown) {
  const input = approvalInput.parse(raw);
  return transaction(async client => {
    await holdMember(client, scope, "admin");
    const { rowCount: past } = await client.query("SELECT 1 FROM institution WHERE id=$1 AND $2::date <= (clock_timestamp() AT TIME ZONE timezone)::date",
      [scope.institution, input.approvedOn]);
    if (!past) throw new WorkflowError("The approval date cannot be in the future.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guardian_policy_decision
      (institution_id,state,approved_by,approved_on,policy_version,policy_reference,recorded_by) VALUES ($1,'approved',$2,$3,$4,$5,$6) RETURNING id`,
    [scope.institution, input.approvedBy, input.approvedOn, input.version, input.reference, scope.account]);
    await log(client, scope.institution, scope.account, row.id, "guardian.policy_approved");
    return row.id;
  });
}

/** The office switches guardian access off again, with a reason. Every guardian read stops at once. */
export function withdrawGuardianPolicy(scope: Scope, raw: unknown) {
  const { reason } = z.object({ reason: z.string().trim().min(1).max(300) }).parse(raw);
  return transaction(async client => {
    await holdMember(client, scope, "admin");
    await holdGateOn(client, scope.institution);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guardian_policy_decision (institution_id,state,reason,recorded_by)
      VALUES ($1,'withdrawn',$2,$3) RETURNING id`, [scope.institution, reason, scope.account]);
    await log(client, scope.institution, scope.account, row.id, "guardian.policy_withdrawn");
    return row.id;
  });
}

// ---------------------------------------------------------------------------------------------------------------------------
// Relationships (GU-001, GU-002).

const emailInput = z.string().trim().toLowerCase().regex(/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/, "Enter a valid email.");

/** Refuses an email that belongs to the student, or to anyone who holds a membership of this college: a guardian account is separate. */
async function holdSeparateEmail(client: PoolClient, institution: string, student: string, email: string) {
  const { rows: [row] } = await client.query<{ own: boolean; member: boolean }>(`SELECT
      EXISTS (SELECT 1 FROM "user" WHERE id=$2 AND lower(email)=$3) AS own,
      EXISTS (SELECT 1 FROM "user" u JOIN membership m ON m.account_id=u.id AND m.institution_id=$1 AND m.ended_at IS NULL WHERE lower(u.email)=$3) AS member`,
  [institution, student, email]);
  if (row.own) throw new WorkflowError("A guardian needs their own email, not yours.");
  if (row.member) throw new WorkflowError("That email belongs to someone with a college account. A guardian needs a separate email.");
}

async function holdLinkRoom(client: PoolClient, institution: string, student: string) {
  const { rows: [row] } = await client.query<{ open: number }>(`SELECT count(*)::int AS open FROM guardian_link
    WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL`, [institution, student]);
  if (row.open >= MAX_OPEN_LINKS) throw new WorkflowError(`A student can have at most ${MAX_OPEN_LINKS} guardian links open.`);
}

const inviteInput = z.object({ email: emailInput, relationship: z.enum(relationships) });
/** GU-002: the student invites a guardian by email. The invitation counts as the student's confirmation. */
export function inviteGuardian(scope: Scope, raw: unknown) {
  const input = inviteInput.parse(raw);
  return transaction(async client => {
    await holdMember(client, scope, "student");
    await holdGateOn(client, scope.institution);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('guardian_link:' || $1 || ':' || $2))", [scope.institution, scope.account]);
    await holdSeparateEmail(client, scope.institution, scope.account, input.email);
    await holdLinkRoom(client, scope.institution, scope.account);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guardian_link
      (institution_id,student_id,guardian_email,relationship,initiated_by,created_by,student_confirmed_at)
      VALUES ($1,$2,$3,$4,'student',$2,clock_timestamp()) ON CONFLICT DO NOTHING RETURNING id`,
    [scope.institution, scope.account, input.email, input.relationship]);
    if (!row) throw new WorkflowError("You have already invited this email.");
    await log(client, scope.institution, scope.account, row.id, "guardian.invited", scope.account);
    return row.id;
  });
}

const officeLinkInput = z.object({ student: z.string().min(1).max(100), email: emailInput, relationship: z.enum(relationships) });
/** GU-002: the office records a relationship it has evidence for. It needs the student's own confirmation before it can be used. */
export function recordGuardianRelationship(scope: Scope, raw: unknown) {
  const input = officeLinkInput.parse(raw);
  return transaction(async client => {
    await holdMember(client, scope, "admin");
    await holdGateOn(client, scope.institution);
    const { rows: [ok] } = await client.query<{ ok: boolean }>(`SELECT ${studentCurrentSql("$1", "$2")} AS ok`, [scope.institution, input.student]);
    if (!ok.ok) throw new WorkflowError("Choose a current student.");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('guardian_link:' || $1 || ':' || $2))", [scope.institution, input.student]);
    await holdSeparateEmail(client, scope.institution, input.student, input.email);
    await holdLinkRoom(client, scope.institution, input.student);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guardian_link
      (institution_id,student_id,guardian_email,relationship,initiated_by,created_by) VALUES ($1,$2,$3,$4,'office',$5) ON CONFLICT DO NOTHING RETURNING id`,
    [scope.institution, input.student, input.email, input.relationship, scope.account]);
    if (!row) throw new WorkflowError("This student already has an open link with that email.");
    await log(client, scope.institution, scope.account, row.id, "guardian.relationship_recorded", input.student);
    return row.id;
  });
}

/** GU-002: the student confirms a relationship the office recorded. */
export function confirmGuardianLink(scope: Scope, link: unknown) {
  const id = z.uuid().parse(link);
  return transaction(async client => {
    await holdMember(client, scope, "student");
    await holdGateOn(client, scope.institution);
    const { rowCount } = await client.query(`UPDATE guardian_link SET student_confirmed_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2 AND student_id=$3 AND ended_at IS NULL AND student_confirmed_at IS NULL`, [scope.institution, id, scope.account]);
    if (!rowCount) throw unavailable();
    await log(client, scope.institution, scope.account, id, "guardian.student_confirmed", scope.account);
  });
}

const identityInput = z.object({ link: z.uuid(), evidence: z.enum(evidenceTypes), outcome: z.enum(["verified", "not_verified"]) });
/** GU-001: the office records the outcome of an offline identity check of the person who accepted. No document is stored.
 * "Not verified" ends the link. */
export function checkGuardianIdentity(scope: Scope, raw: unknown) {
  const input = identityInput.parse(raw);
  return transaction(async client => {
    await holdMember(client, scope, "admin");
    await holdGateOn(client, scope.institution);
    const { rows: [row] } = await client.query<{ student_id: string }>(`UPDATE guardian_link SET evidence_type=$3,identity_outcome=$4,
        identity_checked_by=$5,identity_checked_at=clock_timestamp(),
        ended_at=CASE WHEN $4='not_verified' THEN clock_timestamp() END,ended_by=CASE WHEN $4='not_verified' THEN $5 END,
        end_reason=CASE WHEN $4='not_verified' THEN 'not_verified' END
      WHERE institution_id=$1 AND id=$2 AND ended_at IS NULL AND guardian_id IS NOT NULL AND identity_outcome IS NULL
        AND student_id<>$5 AND guardian_id<>$5 RETURNING student_id`,
    [scope.institution, input.link, input.evidence, input.outcome, scope.account]);
    if (!row) throw new WorkflowError("This link is not waiting for an identity check.");
    await log(client, scope.institution, scope.account, input.link, `guardian.identity_${input.outcome}`, row.student_id);
  });
}

/** GU-002 / GU-004: the student or the office ends a link; every grant under it stops at once. */
export function endGuardianLink(scope: Scope, link: unknown) {
  const id = z.uuid().parse(link);
  const role = scope.role;
  if (role !== "student" && role !== "admin") throw unavailable();
  return transaction(async client => {
    await holdMember(client, scope, role);
    const { rows: [row] } = await client.query<{ student_id: string }>(`UPDATE guardian_link SET ended_at=clock_timestamp(),ended_by=$3,
        end_reason=CASE WHEN $4='student' THEN 'student_ended' ELSE 'office_ended' END
      WHERE institution_id=$1 AND id=$2 AND ended_at IS NULL AND ($4='admin' OR student_id=$3) RETURNING student_id`,
    [scope.institution, id, scope.account, scope.role]);
    if (!row) throw unavailable();
    await log(client, scope.institution, scope.account, id, "guardian.link_ended", row.student_id);
  });
}

// ---------------------------------------------------------------------------------------------------------------------------
// Grants (GU-003, GU-004).

const grantInput = z.object({ link: z.uuid(), types: z.array(z.enum(recordTypes)).min(1).max(recordTypes.length),
  categories: z.array(z.enum(requestCategories)).max(requestCategories.length).default([]),
  purpose: z.string().trim().min(3).max(300), days: z.coerce.number().int().min(1).max(MAX_GRANT_DAYS) });
/** GU-003: the student grants exactly the chosen record types, for a purpose, until an expiry of at most 180 days. */
export function grantGuardianAccess(scope: Scope, raw: unknown) {
  const input = grantInput.parse(raw);
  const types = [...new Set(input.types)], categories = types.includes("service_requests") ? [...new Set(input.categories)] : [];
  if (types.includes("service_requests") && !categories.length) throw new WorkflowError("Choose which kinds of request your guardian may start.");
  return transaction(async client => {
    await holdMember(client, scope, "student");
    const { rows: [link] } = await client.query<{ id: string }>(`SELECT l.id FROM guardian_link l WHERE l.institution_id=$1 AND l.id=$2 AND l.student_id=$3
      AND ${linkActiveSql("l")} FOR UPDATE OF l`, [scope.institution, input.link, scope.account]);
    if (!link) throw new WorkflowError("This guardian link is not active yet.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guardian_grant (institution_id,link_id,record_types,request_categories,purpose,granted_by,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+make_interval(days=>$7)) RETURNING id`,
    [scope.institution, input.link, types, categories, input.purpose, scope.account, input.days]);
    await log(client, scope.institution, scope.account, row.id, "guardian.grant_given", scope.account);
    return row.id;
  });
}

/** GU-004: the student revokes a grant. The next guardian read is refused (reads lock and re-check the grant). */
export function revokeGuardianGrant(scope: Scope, grant: unknown) {
  const id = z.uuid().parse(grant);
  return transaction(async client => {
    await holdMember(client, scope, "student");
    const { rowCount } = await client.query(`UPDATE guardian_grant g SET revoked_at=clock_timestamp(),revoked_by=$3
      FROM guardian_link l WHERE g.institution_id=$1 AND g.id=$2 AND (l.institution_id,l.id)=(g.institution_id,g.link_id) AND l.student_id=$3
        AND g.revoked_at IS NULL AND clock_timestamp() < g.expires_at`, [scope.institution, id, scope.account]);
    if (!rowCount) throw new WorkflowError("This grant is not active.");
    await log(client, scope.institution, scope.account, id, "guardian.grant_revoked", scope.account);
  });
}

// ---------------------------------------------------------------------------------------------------------------------------
// Workspace read models (student, office, teachers).

export type LinkState = "waiting_for_guardian" | "waiting_for_student" | "waiting_for_check" | "active" | "paused" | "ended";
const linkStateSql = (l: string) => `CASE WHEN ${l}.ended_at IS NOT NULL THEN 'ended' WHEN ${l}.student_confirmed_at IS NULL THEN 'waiting_for_student'
  WHEN ${l}.guardian_id IS NULL THEN 'waiting_for_guardian' WHEN ${l}.identity_outcome IS NULL THEN 'waiting_for_check'
  WHEN ${linkActiveSql(l)} THEN 'active' ELSE 'paused' END`;
export type GrantRow = { id: string; record_types: RecordType[]; request_categories: RequestCategory[]; purpose: string; starts_at: Date; expires_at: Date;
  revoked_at: Date | null; live: boolean; last_used: Date | null };
export type StudentLink = { id: string; guardian_email: string; guardian_name: string | null; relationship: typeof relationships[number];
  initiated_by: "student" | "office"; state: LinkState; end_reason: string | null; created_at: Date; grants: GrantRow[] };

/** The student's own guardian links, with every grant they gave (their consent history) and when each was last used. */
export async function myGuardianLinks(scope: Scope): Promise<StudentLink[]> {
  if (scope.role !== "student") return [];
  return (await db.query<StudentLink>(`SELECT l.id,l.guardian_email,l.guardian_name,l.relationship,l.initiated_by,${linkStateSql("l")} AS state,l.end_reason,l.created_at,
      coalesce((SELECT json_agg(json_build_object('id',g.id,'record_types',g.record_types,'request_categories',g.request_categories,'purpose',g.purpose,
        'starts_at',g.starts_at,'expires_at',g.expires_at,'revoked_at',g.revoked_at,
        'live',g.revoked_at IS NULL AND clock_timestamp() < g.expires_at,
        'last_used',(SELECT max(e.occurred_at) FROM audit_event e WHERE e.institution_id=g.institution_id AND e.entity_id=g.id AND e.action LIKE 'guardian.used.%'))
        ORDER BY g.starts_at DESC) FROM guardian_grant g WHERE (g.institution_id,g.link_id)=(l.institution_id,l.id)),'[]') AS grants
    FROM guardian_link l WHERE l.institution_id=$1 AND l.student_id=$2
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY (l.ended_at IS NULL) DESC,l.created_at DESC LIMIT 30`, [scope.institution, scope.account])).rows.map(row => ({
    ...row, grants: row.grants.map(g => ({ ...g, starts_at: new Date(g.starts_at), expires_at: new Date(g.expires_at),
      revoked_at: g.revoked_at ? new Date(g.revoked_at) : null, last_used: g.last_used ? new Date(g.last_used) : null })) }));
}

export type OfficeLink = { id: string; student: string; guardian_email: string; guardian_name: string | null; relationship: typeof relationships[number];
  initiated_by: "student" | "office"; state: LinkState; evidence_type: typeof evidenceTypes[number] | null; checked_by: string | null; created_at: Date };
/** The office's view: links waiting for an identity check first, then the rest. Grants and records are never shown here. */
export async function officeGuardianLinks(scope: Scope): Promise<OfficeLink[]> {
  if (scope.role !== "admin") return [];
  return (await db.query<OfficeLink>(`SELECT l.id,${studentName("l.institution_id", "l.student_id", "s.name")} AS student,l.guardian_email,l.guardian_name,l.relationship,l.initiated_by,${linkStateSql("l")} AS state,
      l.evidence_type,c.name AS checked_by,l.created_at
    FROM guardian_link l JOIN "user" s ON s.id=l.student_id LEFT JOIN "user" c ON c.id=l.identity_checked_by
    WHERE l.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY (l.ended_at IS NULL AND l.guardian_id IS NOT NULL AND l.identity_outcome IS NULL) DESC,(l.ended_at IS NULL) DESC,l.created_at DESC LIMIT 200`,
  [scope.institution, scope.account])).rows;
}

/** Current students the office may record a relationship for. */
export async function guardianStudentOptions(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,${studentName("$1", "u.id")} AS name FROM membership m JOIN "user" u ON u.id=m.account_id
    WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL
      AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role='admin' AND a.ended_at IS NULL)
    ORDER BY name`, [scope.institution, scope.account])).rows;
}

export type TeacherThread = { link: string; student: string; guardian: string; relationship: typeof relationships[number];
  messages: { id: string; from_guardian: boolean; body: string; sent_at: Date }[] };
export type TeacherMeeting = { id: string; student: string; guardian: string; topic: string; starts_at: Date; state: string; place: string | null; note: string | null; past: boolean };

const teacherScope = (scope: Scope) => scope.role === "faculty" || scope.role === "hod";
/** GU-008 / GU-011: what a teacher sees — conversations and meeting requests from guardians of students they currently teach or
 * mentor, and only while the student's grant for that channel is live. */
export async function teacherGuardianInbox(scope: Scope): Promise<{ threads: TeacherThread[]; meetings: TeacherMeeting[] }> {
  if (!teacherScope(scope)) return { threads: [], meetings: [] };
  const args = [scope.institution, scope.account, scope.role];
  const me = "EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)";
  const open = (type: string) => `${linkActiveSql("l")} AND ${authorizedFacultySql("l.institution_id", "l.student_id", "$2")}
    AND EXISTS (SELECT 1 FROM guardian_grant g WHERE (g.institution_id,g.link_id)=(l.institution_id,l.id) AND ${grantLiveSql("g", `'${type}'`)})`;
  const [threads, meetings] = await Promise.all([
    db.query<TeacherThread>(`SELECT l.id AS link,${studentName("l.institution_id", "l.student_id", "s.name")} AS student,l.guardian_name AS guardian,l.relationship,
        json_agg(json_build_object('id',m.id,'from_guardian',m.author_id=l.guardian_id,'body',m.body,'sent_at',m.sent_at) ORDER BY m.sent_at) AS messages
      FROM guardian_link l JOIN "user" s ON s.id=l.student_id
      JOIN guardian_message m ON (m.institution_id,m.link_id)=(l.institution_id,l.id) AND m.faculty_id=$2
      WHERE l.institution_id=$1 AND ${me} AND ${open("messages")}
      GROUP BY l.institution_id,l.id,l.student_id,s.name,l.guardian_name,l.relationship ORDER BY max(m.sent_at) DESC LIMIT 50`, args),
    db.query<TeacherMeeting>(`SELECT mt.id,${studentName("l.institution_id", "l.student_id", "s.name")} AS student,l.guardian_name AS guardian,mt.topic,mt.starts_at,mt.state,mt.place,mt.note,
        mt.starts_at <= clock_timestamp() AS past
      FROM guardian_meeting mt JOIN guardian_link l ON (l.institution_id,l.id)=(mt.institution_id,mt.link_id) JOIN "user" s ON s.id=l.student_id
      WHERE mt.institution_id=$1 AND mt.faculty_id=$2 AND ${me} AND ${open("meetings")}
        AND mt.starts_at > clock_timestamp()-interval '30 days'
      ORDER BY (mt.state IN ('requested','accepted')) DESC,mt.starts_at LIMIT 50`, args),
  ]);
  return { threads: threads.rows.map(t => ({ ...t, messages: t.messages.map(m => ({ ...m, sent_at: new Date(m.sent_at) })) })), meetings: meetings.rows };
}

/** SQL lock for a teacher acting on a link: active link, teacher authorized, and a live grant of the given type. */
async function holdTeacherChannel(client: PoolClient, scope: Scope, link: string, type: "messages" | "meetings") {
  if (!teacherScope(scope)) throw unavailable();
  const { rows: [row] } = await client.query<{ student_id: string; grant_id: string }>(`SELECT l.student_id,g.id AS grant_id
    FROM guardian_link l JOIN guardian_grant g ON (g.institution_id,g.link_id)=(l.institution_id,l.id)
    WHERE l.institution_id=$1 AND l.id=$4 AND ${grantLiveSql("g", `'${type}'`)} AND ${linkActiveSql("l")}
      AND ${authorizedFacultySql("l.institution_id", "l.student_id", "$2")}
      AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
    ORDER BY g.expires_at DESC LIMIT 1 FOR SHARE OF l,g`, [scope.institution, scope.account, scope.role, link]);
  if (!row) throw new WorkflowError("This conversation is closed.");
  return row;
}

const replyInput = z.object({ link: z.uuid(), body: z.string().trim().min(1).max(2000) });
/** GU-008: a teacher replies in the in-app conversation, only while the student's messages grant is live. */
export function replyToGuardian(scope: Scope, raw: unknown) {
  const input = replyInput.parse(raw);
  return transaction(async client => {
    const access = await holdTeacherChannel(client, scope, input.link, "messages");
    const { rowCount } = await client.query(`SELECT 1 FROM guardian_message WHERE institution_id=$1 AND link_id=$2 AND faculty_id=$3 LIMIT 1`,
      [scope.institution, input.link, scope.account]);
    if (!rowCount) throw new WorkflowError("This conversation is closed.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guardian_message (institution_id,link_id,faculty_id,author_id,body)
      VALUES ($1,$2,$3,$3,$4) RETURNING id`, [scope.institution, input.link, scope.account, input.body]);
    await log(client, scope.institution, scope.account, row.id, "guardian.message_replied", access.student_id);
    return row.id;
  });
}

const decideInput = z.discriminatedUnion("decision", [
  z.object({ meeting: z.uuid(), decision: z.literal("accept"), place: z.string().trim().min(1).max(160), note: z.string().trim().max(300).optional() }),
  z.object({ meeting: z.uuid(), decision: z.literal("decline"), note: z.string().trim().min(1).max(300) }),
]);
/** GU-011: the teacher accepts with a place, or declines with a note, a meeting request that has not started. */
export function decideGuardianMeeting(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  return transaction(async client => {
    const { rows: [meeting] } = await client.query<{ link_id: string }>(`SELECT link_id FROM guardian_meeting WHERE institution_id=$1 AND id=$2 AND faculty_id=$3
      AND state='requested' AND starts_at > clock_timestamp() FOR UPDATE`, [scope.institution, input.meeting, scope.account]);
    if (!meeting) throw new WorkflowError("This meeting request is not waiting for you.");
    const access = await holdTeacherChannel(client, scope, meeting.link_id, "meetings");
    await client.query(`UPDATE guardian_meeting SET state=$3,place=$4,note=$5,decided_at=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.meeting, input.decision === "accept" ? "accepted" : "declined", input.decision === "accept" ? input.place : null, input.note || null]);
    await log(client, scope.institution, scope.account, input.meeting, `guardian.meeting_${input.decision === "accept" ? "accepted" : "declined"}`, access.student_id);
  });
}

/** GU-011: after an accepted meeting's time, the teacher records whether it was held. */
export function recordGuardianMeeting(scope: Scope, raw: unknown) {
  const input = z.object({ meeting: z.uuid(), held: z.boolean() }).parse(raw);
  return transaction(async client => {
    const { rows: [meeting] } = await client.query<{ link_id: string }>(`SELECT link_id FROM guardian_meeting WHERE institution_id=$1 AND id=$2 AND faculty_id=$3
      AND state='accepted' AND starts_at <= clock_timestamp() FOR UPDATE`, [scope.institution, input.meeting, scope.account]);
    if (!meeting) throw new WorkflowError("This meeting cannot be recorded now.");
    const access = await holdTeacherChannel(client, scope, meeting.link_id, "meetings");
    await client.query(`UPDATE guardian_meeting SET state=$3,attendance_recorded_at=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.meeting, input.held ? "held" : "missed"]);
    await log(client, scope.institution, scope.account, input.meeting, `guardian.meeting_${input.held ? "held" : "missed"}`, access.student_id);
  });
}

// ---------------------------------------------------------------------------------------------------------------------------
// The guardian's own side (GU-001 identity, GU-005 to GU-011 views). Every function takes the signed-in account only.

export type Invitation = { id: string; college: string; student: string; relationship: typeof relationships[number]; initiated_by: "student" | "office" };
export type GuardianLink = { id: string; college: string; student: string; relationship: typeof relationships[number]; state: LinkState;
  types: RecordType[]; expires_at: Date | null };

/** Invitations sent to this account's verified email at colleges where guardian access is on, and this account's own links. */
export async function guardianHome(actor: GuardianActor): Promise<{ invitations: Invitation[]; links: GuardianLink[] }> {
  const [invitations, links] = await Promise.all([
    db.query<Invitation>(`SELECT l.id,i.name AS college,${studentName("l.institution_id", "l.student_id", "s.name")} AS student,l.relationship,l.initiated_by
      FROM guardian_link l JOIN institution i ON i.id=l.institution_id JOIN "user" s ON s.id=l.student_id JOIN "user" me ON me.id=$1
      WHERE l.guardian_email=lower(me.email) AND me."emailVerified" AND l.guardian_id IS NULL AND l.ended_at IS NULL AND l.student_id<>$1
        AND ${guardianGateSql("l.institution_id")}
        AND NOT EXISTS (SELECT 1 FROM membership gm WHERE gm.institution_id=l.institution_id AND gm.account_id=$1 AND gm.ended_at IS NULL)
      ORDER BY l.created_at DESC LIMIT 20`, [actor.id]),
    db.query<GuardianLink>(`SELECT l.id,i.name AS college,${studentName("l.institution_id", "l.student_id", "s.name")} AS student,l.relationship,${linkStateSql("l")} AS state,
        CASE WHEN ${linkActiveSql("l")} THEN coalesce((SELECT array_agg(DISTINCT t ORDER BY t) FROM guardian_grant g, unnest(g.record_types) t
          WHERE (g.institution_id,g.link_id)=(l.institution_id,l.id) AND g.revoked_at IS NULL AND clock_timestamp() >= g.starts_at AND clock_timestamp() < g.expires_at),'{}')
          ELSE '{}' END AS types,
        CASE WHEN ${linkActiveSql("l")} THEN (SELECT max(g.expires_at) FROM guardian_grant g WHERE (g.institution_id,g.link_id)=(l.institution_id,l.id)
          AND g.revoked_at IS NULL AND clock_timestamp() >= g.starts_at AND clock_timestamp() < g.expires_at) END AS expires_at
      FROM guardian_link l JOIN institution i ON i.id=l.institution_id JOIN "user" s ON s.id=l.student_id
      WHERE l.guardian_id=$1 AND l.ended_at IS NULL ORDER BY i.name,student LIMIT 20`, [actor.id]),
  ]);
  return { invitations: invitations.rows, links: links.rows.map(l => ({ ...l, types: l.types.filter(t => (recordTypes as readonly string[]).includes(t)) })) };
}

const acceptInput = z.object({ link: z.uuid(), name: z.string().trim().min(2).max(120) });
/** GU-001: the person signed in with the invited email accepts with their own account. The office then checks their identity. */
export function acceptGuardianInvitation(actor: GuardianActor, raw: unknown) {
  const input = acceptInput.parse(raw);
  return transaction(async client => {
    const { rows: [link] } = await client.query<{ institution_id: string; student_id: string }>(`SELECT l.institution_id,l.student_id FROM guardian_link l
      JOIN "user" me ON me.id=$1
      WHERE l.id=$2 AND l.guardian_email=lower(me.email) AND me."emailVerified" AND l.guardian_id IS NULL AND l.ended_at IS NULL AND l.student_id<>$1
      FOR UPDATE OF l`, [actor.id, input.link]);
    if (!link) throw unavailable();
    await holdGateOn(client, link.institution_id);
    const { rowCount: member } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL",
      [link.institution_id, actor.id]);
    if (member) throw new WorkflowError("This account belongs to the college. Sign in with a separate guardian email.");
    await client.query(`UPDATE guardian_link SET guardian_id=$2,guardian_name=$3,guardian_accepted_at=clock_timestamp() WHERE institution_id=$4 AND id=$1`,
      [input.link, actor.id, input.name, link.institution_id]);
    await log(client, link.institution_id, actor.id, input.link, "guardian.accepted", link.student_id);
  });
}

/** The guardian steps away from a link themselves. */
export function leaveGuardianLink(actor: GuardianActor, link: unknown) {
  const id = z.uuid().parse(link);
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ institution_id: string; student_id: string }>(`UPDATE guardian_link SET ended_at=clock_timestamp(),ended_by=$1,
      end_reason='guardian_ended' WHERE id=$2 AND guardian_id=$1 AND ended_at IS NULL RETURNING institution_id,student_id`, [actor.id, id]);
    if (!row) throw unavailable();
    await log(client, row.institution_id, actor.id, id, "guardian.link_ended", row.student_id);
  });
}

type Access = { institution_id: string; student_id: string; grant_id: string; categories: RequestCategory[]; timezone: string };
/** Locks and re-checks everything for one record type, then audits the use with metadata only. Throws when anything fails. */
async function holdAccess(client: PoolClient, actor: GuardianActor, link: string, type: RecordType, use = "read"): Promise<Access> {
  const id = z.uuid().safeParse(link);
  if (!id.success) throw unavailable();
  const { rows: [row] } = await client.query<Access>(`SELECT l.institution_id,l.student_id,g.id AS grant_id,g.request_categories AS categories,i.timezone
    FROM guardian_link l JOIN guardian_grant g ON (g.institution_id,g.link_id)=(l.institution_id,l.id) JOIN institution i ON i.id=l.institution_id
    WHERE l.id=$2 AND l.guardian_id=$1 AND ${linkActiveSql("l")} AND ${grantLiveSql("g", "$3")}
    ORDER BY g.expires_at DESC LIMIT 1 FOR SHARE OF l,g`, [actor.id, id.data, type]);
  if (!row) throw unavailable();
  await log(client, row.institution_id, actor.id, row.grant_id, `guardian.used.${type}.${use}`, row.student_id);
  return row;
}

export type GuardianOverview = { link: string; institution: string; student_id: string; college: string; student: string; relationship: typeof relationships[number]; types: RecordType[]; expires_at: Date };
/** Which record types this guardian may open for the link now. Reveals no records. */
export async function guardianOverview(actor: GuardianActor, link: unknown): Promise<GuardianOverview | null> {
  const id = z.uuid().safeParse(link);
  if (!id.success) return null;
  const { rows: [row] } = await db.query<GuardianOverview>(`SELECT l.id AS link,l.institution_id AS institution,l.student_id,i.name AS college,${studentName("l.institution_id", "l.student_id", "s.name")} AS student,l.relationship,
      array_agg(DISTINCT t ORDER BY t) AS types,max(g.expires_at) AS expires_at
    FROM guardian_link l JOIN institution i ON i.id=l.institution_id JOIN "user" s ON s.id=l.student_id
    JOIN guardian_grant g ON (g.institution_id,g.link_id)=(l.institution_id,l.id) AND g.revoked_at IS NULL AND clock_timestamp() >= g.starts_at AND clock_timestamp() < g.expires_at
    CROSS JOIN unnest(g.record_types) t
    WHERE l.id=$2 AND l.guardian_id=$1 AND ${linkActiveSql("l")} GROUP BY l.institution_id,l.id,l.student_id,i.name,s.name,l.relationship`, [actor.id, id.data]);
  return row ?? null;
}

/** GU-005: the published progress summary only. */
export function guardianProgress(actor: GuardianActor, link: unknown): Promise<PublishedMarks & { percent: string | null }> {
  return transaction(async client => {
    const access = await holdAccess(client, actor, String(link), "progress");
    const marks = await publishedMarksOf(client, access.institution_id, access.student_id);
    return { ...marks, percent: marksPercent(marks) };
  });
}

export type GuardianAttendance = { day: string; time: string; course: string; status: "present" | "absent" };
/** GU-006: present or absent for conducted classes of current courses in the last 60 days, each class's latest record. */
export function guardianAttendance(actor: GuardianActor, link: unknown): Promise<GuardianAttendance[]> {
  return transaction(async client => {
    const access = await holdAccess(client, actor, String(link), "attendance");
    return (await client.query<GuardianAttendance>(`SELECT to_char(lower(cs.slot) AT TIME ZONE $3,'YYYY-MM-DD') AS day,
        to_char(lower(cs.slot) AT TIME ZONE $3,'HH24:MI') AS time,c.name AS course,m.status
      FROM class_session cs JOIN offering o ON (o.institution_id,o.id)=(cs.institution_id,cs.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN class_attendance_mark m ON (m.institution_id,m.session_id)=(cs.institution_id,cs.id) AND m.student_id=$2
      WHERE cs.institution_id=$1 AND cs.state='conducted' AND lower(cs.slot) > clock_timestamp()-interval '60 days'
        AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(cs.institution_id,cs.id))
        AND EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(cs.institution_id,cs.offering_id) AND r.account_id=$2
          AND r.role='student' AND r.ended_at IS NULL)
      ORDER BY lower(cs.slot) DESC LIMIT 200`, [access.institution_id, access.student_id, access.timezone])).rows;
  });
}

export type GuardianNotice = { id: string; title: string; body: string; published_at: Date };
/** GU-007: published, unexpired office notices the office also shared with guardians. */
export function guardianNotices(actor: GuardianActor, link: unknown): Promise<GuardianNotice[]> {
  return transaction(async client => {
    const access = await holdAccess(client, actor, String(link), "notices");
    return (await client.query<GuardianNotice>(`SELECT n.id,n.title,n.body,n.published_at FROM notice n
      WHERE n.institution_id=$1 AND n.for_guardians AND n.published_at IS NOT NULL
        AND (n.expires_on IS NULL OR n.expires_on >= (clock_timestamp() AT TIME ZONE $2)::date)
      ORDER BY n.published_at DESC LIMIT 50`, [access.institution_id, access.timezone])).rows;
  });
}

export type GuardianTransport = { route: string | null; trips: { departs: string; arrives: string; status: string }[] };
/** GU-010: the student's route name and today's trips on it, with status. Never the stop, boarding, location, riders or driver. */
export function guardianTransport(actor: GuardianActor, link: unknown): Promise<GuardianTransport> {
  return transaction(async client => {
    const access = await holdAccess(client, actor, String(link), "transport");
    const { rows: [route] } = await client.query<{ id: string; label: string }>(`SELECT r.id,r.label FROM transport_choice p
      JOIN transport_route r ON (r.institution_id,r.id)=(p.institution_id,p.route_id) AND r.active AND r.published_revision IS NOT NULL
      WHERE p.institution_id=$1 AND p.student_id=$2`, [access.institution_id, access.student_id]);
    if (!route) return { route: null, trips: [] };
    const trips = (await client.query<{ departs: string; arrives: string; status: string }>(`SELECT
        to_char(t.scheduled_departure_at AT TIME ZONE $3,'HH24:MI') AS departs,
        to_char((t.scheduled_departure_at+make_interval(mins=>z.arrival_offset_min::int)) AT TIME ZONE $3,'HH24:MI') AS arrives,
        ${tripServiceStateSql("t")} AS status
      FROM transport_trip t JOIN LATERAL (SELECT arrival_offset_min FROM transport_route_stop z
        WHERE (z.institution_id,z.route_id,z.revision)=(t.institution_id,t.route_id,t.revision) ORDER BY z.stop_order DESC LIMIT 1) z ON true
      WHERE t.institution_id=$1 AND t.route_id=$2 AND t.service_on=(clock_timestamp() AT TIME ZONE $3)::date AND (t.mode='simulated' OR $4::boolean)
      ORDER BY t.scheduled_departure_at LIMIT 12`,
    [access.institution_id, route.id, access.timezone, process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true"])).rows;
    return { route: route.label, trips };
  });
}

export type GuardianRequest = { id: string; category: RequestCategory; description: string; status: string; /** Taken back by the student. */ withdrawn: boolean; outcome: string | null; created_at: Date };
/** GU-009: the requests this guardian raised for the student, and the kinds the student delegated. */
export function guardianRequests(actor: GuardianActor, link: unknown): Promise<{ categories: RequestCategory[]; requests: GuardianRequest[] }> {
  return transaction(async client => {
    const access = await holdAccess(client, actor, String(link), "service_requests");
    const requests = (await client.query<GuardianRequest>(`SELECT r.id,r.category,r.description,r.status,r.withdrawn_at IS NOT NULL AS withdrawn,r.outcome,r.created_at FROM service_request r
      WHERE r.institution_id=$1 AND r.student_id=$2 AND r.guardian_link_id=$3 ORDER BY r.created_at DESC LIMIT 50`,
    [access.institution_id, access.student_id, String(link)])).rows;
    return { categories: access.categories, requests };
  });
}

const raiseInput = z.object({ link: z.uuid(), category: z.enum(requestCategories), description: z.string().trim().min(1).max(4000) });
/** GU-009: a guardian starts a request of a kind the student delegated. It is the student's request, routed like any other. */
export function raiseGuardianRequest(actor: GuardianActor, raw: unknown, key?: string) {
  const input = raiseInput.parse(raw);
  return transaction(async client => {
    const access = await holdAccess(client, actor, input.link, "service_requests", "raise");
    if (!access.categories.includes(input.category)) throw new WorkflowError("The student has not delegated this kind of request.");
    return once(client, { institution: access.institution_id, account: actor.id }, "guardian-request", key, input, async () => {
      const { rows: [request] } = await client.query<{ id: string }>(`INSERT INTO service_request (institution_id,student_id,description,category,desk,guardian_link_id)
        SELECT $1,$2,$3,$4,coalesce((SELECT rt.desk FROM service_request_route rt WHERE rt.institution_id=$1 AND rt.category=$4
          AND (rt.desk='general' OR EXISTS (SELECT 1 FROM service_desk_member k JOIN membership m ON m.institution_id=k.institution_id AND m.account_id=k.account_id
            AND m.role='admin' AND m.ended_at IS NULL WHERE k.institution_id=$1 AND k.desk=rt.desk AND k.removed_at IS NULL))),'general'),$5
        RETURNING id`, [access.institution_id, access.student_id, input.description, input.category, input.link]);
      await log(client, access.institution_id, actor.id, request.id, "service_request.submitted", access.student_id);
      return request.id;
    });
  });
}

export type GuardianThread = { faculty: string; name: string; role: "Mentor" | "Teacher"; messages: { id: string; mine: boolean; body: string; sent_at: Date }[] };
/** GU-008: the student's authorized teachers and this guardian's conversation with each. */
export function guardianMessages(actor: GuardianActor, link: unknown): Promise<GuardianThread[]> {
  return transaction(async client => {
    const access = await holdAccess(client, actor, String(link), "messages");
    const rows = (await client.query<GuardianThread>(`SELECT a.id AS faculty,u.name,
        CASE WHEN EXISTS (SELECT 1 FROM mentor_assignment ma WHERE ma.institution_id=$1 AND ma.student_id=$2 AND ma.mentor_id=a.id AND ma.ended_at IS NULL)
          THEN 'Mentor' ELSE 'Teacher' END AS role,
        coalesce((SELECT json_agg(json_build_object('id',m.id,'mine',m.author_id=$4,'body',m.body,'sent_at',m.sent_at) ORDER BY m.sent_at)
          FROM guardian_message m WHERE m.institution_id=$1 AND m.link_id=$3 AND m.faculty_id=a.id),'[]') AS messages
      FROM (SELECT ma.mentor_id AS id FROM mentor_assignment ma WHERE ma.institution_id=$1 AND ma.student_id=$2 AND ma.ended_at IS NULL
        UNION SELECT fr.account_id FROM roster fr JOIN roster sr ON (sr.institution_id,sr.offering_id)=(fr.institution_id,fr.offering_id)
          WHERE fr.institution_id=$1 AND fr.role='faculty' AND fr.ended_at IS NULL AND sr.account_id=$2 AND sr.role='student' AND sr.ended_at IS NULL) a
      JOIN "user" u ON u.id=a.id WHERE ${authorizedFacultySql("$1", "$2", "a.id")} ORDER BY 3,u.name LIMIT 20`,
    [access.institution_id, access.student_id, String(link), actor.id])).rows;
    return rows.map(t => ({ ...t, messages: t.messages.map(m => ({ ...m, sent_at: new Date(m.sent_at) })) }));
  });
}

const messageInput = z.object({ link: z.uuid(), faculty: z.string().min(1).max(100), body: z.string().trim().min(1).max(2000) });
/** GU-008: the guardian writes to one of the student's authorized teachers, in the app only. */
export function sendGuardianMessage(actor: GuardianActor, raw: unknown) {
  const input = messageInput.parse(raw);
  return transaction(async client => {
    const access = await holdAccess(client, actor, input.link, "messages", "send");
    const { rows: [ok] } = await client.query<{ ok: boolean }>(`SELECT ${authorizedFacultySql("$1", "$2", "$3")} AS ok`,
      [access.institution_id, access.student_id, input.faculty]);
    if (!ok.ok) throw new WorkflowError("Choose one of the student's current teachers.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guardian_message (institution_id,link_id,faculty_id,author_id,body)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`, [access.institution_id, input.link, input.faculty, actor.id, input.body]);
    return row.id;
  });
}

export type GuardianMeeting = { id: string; teacher: string; topic: string; starts_at: Date; state: string; place: string | null; note: string | null };
/** GU-011: this guardian's meeting requests for the student, with the teachers they may ask. */
export function guardianMeetings(actor: GuardianActor, link: unknown): Promise<{ teachers: { id: string; name: string }[]; meetings: GuardianMeeting[] }> {
  return transaction(async client => {
    const access = await holdAccess(client, actor, String(link), "meetings");
    const [teachers, meetings] = [
      (await client.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM "user" u WHERE u.id IN (
          SELECT ma.mentor_id FROM mentor_assignment ma WHERE ma.institution_id=$1 AND ma.student_id=$2 AND ma.ended_at IS NULL
          UNION SELECT fr.account_id FROM roster fr JOIN roster sr ON (sr.institution_id,sr.offering_id)=(fr.institution_id,fr.offering_id)
            WHERE fr.institution_id=$1 AND fr.role='faculty' AND fr.ended_at IS NULL AND sr.account_id=$2 AND sr.role='student' AND sr.ended_at IS NULL)
        AND ${authorizedFacultySql("$1", "$2", "u.id")} ORDER BY u.name LIMIT 20`, [access.institution_id, access.student_id])).rows,
      (await client.query<GuardianMeeting>(`SELECT mt.id,u.name AS teacher,mt.topic,mt.starts_at,mt.state,mt.place,mt.note FROM guardian_meeting mt
        JOIN "user" u ON u.id=mt.faculty_id WHERE mt.institution_id=$1 AND mt.link_id=$2 AND mt.requested_by=$3
        ORDER BY mt.starts_at DESC LIMIT 30`, [access.institution_id, String(link), actor.id])).rows,
    ];
    return { teachers, meetings };
  });
}

const meetingInput = z.object({ link: z.uuid(), faculty: z.string().min(1).max(100), topic: z.string().trim().min(3).max(300),
  at: z.iso.datetime({ local: true, precision: -1 }).refine(value => !value.endsWith("Z")) });
/** GU-011: the guardian asks one of the student's authorized teachers for a meeting, from tomorrow up to 60 days ahead
 * (college local time). */
export function requestGuardianMeeting(actor: GuardianActor, raw: unknown) {
  const input = meetingInput.parse(raw);
  return transaction(async client => {
    const access = await holdAccess(client, actor, input.link, "meetings", "request");
    const { rows: [ok] } = await client.query<{ teacher: boolean; window: boolean; at: Date }>(`SELECT ${authorizedFacultySql("$1", "$2", "$3")} AS teacher,
        ($4::timestamp AT TIME ZONE $5) > clock_timestamp()+interval '12 hours' AND ($4::timestamp AT TIME ZONE $5) < clock_timestamp()+interval '60 days' AS window,
        ($4::timestamp AT TIME ZONE $5) AS at`, [access.institution_id, access.student_id, input.faculty, input.at, access.timezone]);
    if (!ok.teacher) throw new WorkflowError("Choose one of the student's current teachers.");
    if (!ok.window) throw new WorkflowError("Choose a time at least 12 hours from now and within 60 days.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guardian_meeting (institution_id,link_id,faculty_id,requested_by,topic,starts_at)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [access.institution_id, input.link, input.faculty, actor.id, input.topic, ok.at]);
    await log(client, access.institution_id, actor.id, row.id, "guardian.meeting_requested", access.student_id);
    return row.id;
  });
}

/** GU-011: the guardian cancels a request or an accepted meeting before it starts. */
export function cancelGuardianMeeting(actor: GuardianActor, raw: unknown) {
  const input = z.object({ link: z.uuid(), meeting: z.uuid() }).parse(raw);
  return transaction(async client => {
    const access = await holdAccess(client, actor, input.link, "meetings", "cancel");
    const { rowCount } = await client.query(`UPDATE guardian_meeting SET state='cancelled',decided_at=coalesce(decided_at,clock_timestamp())
      WHERE institution_id=$1 AND id=$2 AND link_id=$3 AND requested_by=$4 AND state IN ('requested','accepted') AND starts_at > clock_timestamp()`,
    [access.institution_id, input.meeting, input.link, actor.id]);
    if (!rowCount) throw new WorkflowError("This meeting cannot be cancelled now.");
  });
}
