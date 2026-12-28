import type { PoolClient } from "pg";
import { z } from "zod";
import { WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import type { Upload } from "./files";
import { holdsRole, recordTransition } from "./workflow-rules";
import { fileMarks, once } from "./send-once";
import { stale } from "./workflow-error";

// AD-020 slice: one case engine with shared ownership, transitions and audit. Each kind declares who may open,
// assign and read; the transitions (assign → start → resolve/decline, notes) are common.
//   support   — DH-014 / FC-015: academic support for a student, coordinated by the department head.
//   grievance — AD-017: a student's confidential complaint, handled by the administrative office.
//   facility  — AD-031 / AD-032: an estate repair reported by any member, owned by the office; the reporter may reopen it.
//   integrity — SA-023: a student's confidential appeal tied to a published policy version and one of their assignments.
//   department — DH-023: a student's request to a department, routed by its HOD.
//   representation — SL-016: an issue raised for students generally; every current student can read and support it.
//   letter    — AD-020: a leave or permission letter a member submits to the office; only they and the office read it.
//   transport_incident / lost_and_found — TR-025, TO-012, TR-024: reported by any member, coordinated by the transport office.
//   safety    — OP-011: a safety incident reported by any member, owned by the office; the principal reads them, and an
//               unassigned open report is escalated after the approved response window (24 hours unless changed).
export type CaseKind = "support" | "grievance" | "facility" | "integrity" | "department" | "representation" | "letter" | "transport_incident" | "lost_and_found" | "safety";
/** Which kind a case is, for a link that names only the case. It opens nothing: who may see it is decided by cases(). */
export async function caseKind(scope: Scope, id: string): Promise<CaseKind | undefined> {
  if (!z.uuid().safeParse(id).success) return undefined;
  return (await db.query<{ kind: CaseKind }>("SELECT kind FROM case_record WHERE institution_id=$1 AND id=$2 AND kind=ANY($3)", [scope.institution, id, caseKinds[scope.role]])).rows[0]?.kind;
}

/** Kinds a role works with, in display order. */
export const caseKinds: Record<Scope["role"], CaseKind[]> = {
  student: ["grievance", "integrity", "department", "representation", "facility", "safety", "letter", "transport_incident", "lost_and_found"],
  faculty: ["support", "department", "integrity", "facility", "safety", "letter", "transport_incident", "lost_and_found"],
  hod: ["support", "department", "integrity", "facility", "safety", "letter"], admin: ["grievance", "representation", "facility", "safety", "letter"], principal: ["grievance", "safety"],
  transport: ["transport_incident", "lost_and_found"], driver: ["transport_incident", "lost_and_found"],
};
export const officeKinds: CaseKind[] = ["grievance", "facility", "representation", "letter", "safety"];  // coordinated by admins
export const transportKinds: CaseKind[] = ["transport_incident", "lost_and_found"];  // coordinated by the transport office
/** The role that assigns owners for a kind: the office, the transport office, or the department HOD. */
export const coordinatorRole = (kind: CaseKind): Scope["role"] => transportKinds.includes(kind) ? "transport" : officeKinds.includes(kind) ? "admin" : "hod";
const REOPEN_DAYS = 14;
const unavailable = () => new WorkflowError("This case is unavailable or has already changed.");
const ESCALATE_DAYS = 7;
// OP-011: hours an unassigned safety report may wait, from the principal-approved response policy.
const responseHours = `coalesce((SELECT p.escalate_hours FROM incident_response_policy p WHERE p.institution_id=k.institution_id),24)`;

const member = (role: string, account = "$2") =>
  `EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=k.institution_id AND x.account_id=${account} AND x.role='${role}' AND x.ended_at IS NULL)`;
const hodOf = (account = "$2") =>
  `EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=k.institution_id AND h.account_id=${account} AND h.role='hod' AND h.department_id=k.department_id AND h.ended_at IS NULL)`;
const ownOr = (role: string) => `(k.opened_by=$2 AND EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=k.institution_id AND x.account_id=$2
    AND x.role=$3 AND x.ended_at IS NULL)) OR ($3='${role}' AND ${member(role)})`;
const ownOrOffice = ownOr("admin");
// Who can read a case. Students never see support cases about them; grievance notes stay with staff (see `notes`).
const readable = `CASE k.kind
  WHEN 'support' THEN ($3='hod' AND ${hodOf()}) OR ($3='faculty' AND ${member("faculty")} AND (k.assigned_to=$2 OR k.opened_by=$2))
  WHEN 'grievance' THEN ($3='student' AND k.subject_id=$2 AND ${member("student")}) OR ($3='admin' AND ${member("admin")})
    OR ($3='principal' AND ${member("principal")} AND k.state IN ('open','in_progress') AND k.created_at < clock_timestamp()-interval '${ESCALATE_DAYS} days')
  WHEN 'representation' THEN ($3='student' AND ${member("student")}) OR ($3='admin' AND ${member("admin")})
  WHEN 'facility' THEN ${ownOrOffice}
  WHEN 'letter' THEN ${ownOrOffice}
  WHEN 'safety' THEN ${ownOrOffice} OR ($3='principal' AND ${member("principal")})
  WHEN 'transport_incident' THEN ${ownOr("transport")}
  WHEN 'lost_and_found' THEN ${ownOr("transport")}
  ELSE ($3='student' AND k.subject_id=$2 AND ${member("student")}) OR ($3='hod' AND ${hodOf()})
    OR ($3='faculty' AND k.assigned_to=$2 AND ${member("faculty")})
END`;

export type CaseRow = { id: string; kind: CaseKind; title: string; body: string; state: "open" | "in_progress" | "resolved" | "declined";
  subject: string; subject_id: string; opener: string; opened_by: string; assignee: string | null; assigned_to: string | null; outcome: string | null; department: string | null; department_id: string | null;
  created_at: Date; closed_at: Date | null; confirmed_at: Date | null; owner_current: boolean; escalated: boolean; reopened: number; /** Taken back by the sender before anybody acted. */ withdrawn: boolean; supporters: number; supported: boolean; policy: string | null; assignment: string | null; notes: { author: string; body: string; created_at: string }[];
  history: { action: string; actor: string | null; at: string }[];
  evidence: { id: string; stage: "report" | "resolution"; filename: string; mime: string; created_at: string }[] };

/** Kinds that hold something private about a person; the others are about a place, a bus or an issue raised for everyone. */
export const privateKinds: CaseKind[] = ["support", "grievance", "integrity", "department", "letter", "safety"];

/** OP-007 / OP-015: kinds that take photo evidence from the reporter and resolution evidence from the owner. */
export const evidenceKinds: CaseKind[] = ["facility", "safety"];
const MAX_REPORT_PHOTOS = 3;

/** The kind's cases, open first, at most 100. `open` gives every open one and no closed ones (My work must not miss any). */
export async function cases(scope: Scope, kind: CaseKind, { open = false }: { open?: boolean } = {}) {
  return (await db.query<CaseRow>(`SELECT k.id,k.kind,k.title,k.body,k.state,${studentName("k.institution_id", "k.subject_id", "su.name")} AS subject,k.subject_id,${studentName("k.institution_id", "k.opened_by", "ou.name")} AS opener,k.opened_by,au.name AS assignee,k.assigned_to,
      k.outcome,d.name AS department,k.department_id,k.created_at,k.closed_at,k.confirmed_at,k.reopened,k.withdrawn_at IS NOT NULL AS withdrawn,
      -- OP-013: an owner whose staff membership has ended can no longer act on the case; the coordinator reassigns it.
      (k.assigned_to IS NULL OR EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=k.institution_id AND x.account_id=k.assigned_to AND x.ended_at IS NULL
        AND x.role=CASE WHEN k.kind IN ('transport_incident','lost_and_found') THEN 'transport' WHEN k.kind IN ('grievance','facility','representation','letter','safety') THEN 'admin' ELSE x.role END)) AS owner_current,
      (SELECT count(*)::int FROM case_support cs WHERE (cs.institution_id,cs.case_id)=(k.institution_id,k.id)) AS supporters,
      EXISTS (SELECT 1 FROM case_support cs WHERE (cs.institution_id,cs.case_id)=(k.institution_id,k.id) AND cs.account_id=$2) AS supported,
      (SELECT p.title||' v'||k.policy_version FROM policy p WHERE (p.institution_id,p.id)=(k.institution_id,k.policy_id)) AS policy,
      (SELECT a.title FROM assignment a WHERE (a.institution_id,a.id)=(k.institution_id,k.assignment_id)) AS assignment,
      ((k.kind='grievance' AND k.state IN ('open','in_progress') AND k.created_at < clock_timestamp()-interval '${ESCALATE_DAYS} days')
        OR (k.kind='safety' AND k.state='open' AND k.assigned_to IS NULL AND k.created_at < clock_timestamp()-make_interval(hours=>${responseHours}))) AS escalated,
      -- OP-016: the decisions on a repair or safety report, from audit metadata. Students see their own steps by name, staff steps
      -- without names; notes stay with staff.
      CASE WHEN k.kind IN ('facility','safety') THEN coalesce((SELECT json_agg(json_build_object('action',e.action,
          'actor',CASE WHEN $3<>'student' OR e.actor_id=$2 THEN ${studentName("k.institution_id", "e.actor_id", "eu.name")} END,'at',e.occurred_at) ORDER BY e.occurred_at,e.id)
        FROM audit_event e JOIN "user" eu ON eu.id=e.actor_id WHERE e.institution_id=k.institution_id AND e.entity_id=k.id AND e.action LIKE 'case.%'
          AND (e.action<>'case.noted' OR $3 NOT IN ('student','principal'))),'[]') ELSE '[]'::json END AS history,
      CASE WHEN k.kind IN ('facility','safety') THEN coalesce((SELECT json_agg(json_build_object('id',ev.id,'stage',ev.stage,'filename',ev.filename,
          'mime',ev.mime,'created_at',ev.created_at) ORDER BY ev.created_at,ev.id)
        FROM case_evidence ev WHERE (ev.institution_id,ev.case_id)=(k.institution_id,k.id)),'[]') ELSE '[]'::json END AS evidence,
      CASE WHEN $3 IN ('student','principal') THEN '[]'::json ELSE coalesce((SELECT json_agg(json_build_object('author',${studentName("k.institution_id", "n.author_id", "nu.name")},'body',n.body,'created_at',n.created_at) ORDER BY n.created_at)
        FROM case_note n JOIN "user" nu ON nu.id=n.author_id WHERE (n.institution_id,n.case_id)=(k.institution_id,k.id)),'[]') END AS notes
    FROM case_record k JOIN "user" su ON su.id=k.subject_id JOIN "user" ou ON ou.id=k.opened_by
    LEFT JOIN "user" au ON au.id=k.assigned_to LEFT JOIN department d ON (d.institution_id,d.id)=(k.institution_id,k.department_id)
    WHERE k.institution_id=$1 AND k.kind=$4 AND ${readable} AND (NOT $5 OR k.state IN ('open','in_progress'))
    ORDER BY (k.state IN ('open','in_progress')) DESC,k.created_at DESC LIMIT CASE WHEN $5 THEN NULL ELSE 100 END`, [scope.institution, scope.account, scope.role, kind, open])).rows;
}

/** FC-015 / AD-017 measurement: open and unowned cases, and median hours to close over the last 90 days. */
export async function caseSummary(scope: Scope, kind: CaseKind) {
  return (await db.query<{ open: number; unassigned: number; closed_90d: number; median_hours: number | null }>(`SELECT
      count(*) FILTER (WHERE k.state IN ('open','in_progress'))::int AS open,
      count(*) FILTER (WHERE k.state='open' AND k.assigned_to IS NULL)::int AS unassigned,
      count(*) FILTER (WHERE k.closed_at > clock_timestamp()-interval '90 days' AND k.withdrawn_at IS NULL)::int AS closed_90d,
      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM k.closed_at-k.created_at)/3600)
        FILTER (WHERE k.closed_at > clock_timestamp()-interval '90 days' AND k.withdrawn_at IS NULL))::numeric,1)::float8 AS median_hours
    FROM case_record k WHERE k.institution_id=$1 AND k.kind=$4 AND ${readable}`, [scope.institution, scope.account, scope.role, kind])).rows[0];
}

/** People a case can be assigned to: department teachers for support, office staff for grievances. */
export async function caseStaff(scope: Scope, kind: CaseKind) {
  type Staff = { id: string; name: string; department: string };
  const coordinator = coordinatorRole(kind);
  if (coordinator !== "hod") {
    if (scope.role !== coordinator) return [];
    return (await db.query<Staff>(`SELECT DISTINCT u.id,u.name,'' AS department
      FROM membership m JOIN "user" u ON u.id=m.account_id WHERE m.institution_id=$1 AND m.role=$3 AND m.ended_at IS NULL
        AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
      ORDER BY u.name`, [scope.institution, scope.account, coordinator])).rows;
  }
  if (scope.role !== "hod") return [];
  // Department kinds: the department's current teachers; for appeals and department requests, also the HOD themself.
  return (await db.query<Staff>(`SELECT DISTINCT u.id,u.name,c.department_id AS department
    FROM membership h JOIN course c ON c.institution_id=h.institution_id AND c.department_id=h.department_id
    JOIN offering o ON (o.institution_id,o.course_id)=(c.institution_id,c.id)
    JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='faculty' AND r.ended_at IS NULL
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
    JOIN "user" u ON u.id=r.account_id
    WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL
    UNION SELECT u.id,u.name,h.department_id FROM membership h JOIN "user" u ON u.id=h.account_id
    WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL AND $3<>'support'
    ORDER BY 2`, [scope.institution, scope.account, kind])).rows;
}

/** Students a support case can be opened for: the HOD's department rosters, or the teacher's own rosters. */
export async function supportStudents(scope: Scope) {
  if (scope.role !== "hod" && scope.role !== "faculty") return [];
  return (await db.query<{ id: string; name: string; department: string; department_name: string }>(`SELECT DISTINCT u.id,${studentName("$1", "u.id")} AS name,c.department_id AS department,d.name AS department_name
    FROM roster r JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NULL
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) JOIN "user" u ON u.id=r.account_id
    WHERE r.institution_id=$1 AND r.role='student' AND r.ended_at IS NULL AND (
      ($3='hod' AND EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=c.institution_id AND h.department_id=c.department_id AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL))
      OR ($3='faculty' AND EXISTS (SELECT 1 FROM roster f JOIN membership fm ON fm.institution_id=f.institution_id AND fm.account_id=f.account_id AND fm.role='faculty' AND fm.ended_at IS NULL
        WHERE (f.institution_id,f.offering_id)=(o.institution_id,o.id) AND f.account_id=$2 AND f.role='faculty' AND f.ended_at IS NULL)))
    ORDER BY name,c.department_id`, [scope.institution, scope.account, scope.role])).rows;
}

const text = (max: number, empty = "Fill this in.") => z.string(empty).trim().min(1, empty).max(max, `Use at most ${max} letters.`);
const openInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("support"), student: z.string("Choose a student.").min(1, "Choose a student.").max(100), department: z.uuid("Choose a student."), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("grievance"), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("facility"), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("safety"), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("representation"), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("letter"), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("transport_incident"), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("lost_and_found"), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("integrity"), assignment: z.uuid("Choose an assessment."), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
  z.object({ kind: z.literal("department"), department: z.uuid("Choose a department."), title: text(160, "Give it a short subject."), body: text(4000, "Say what it is about.") }),
]);

/** Departments where the student currently studies (for department requests). */
export async function studentDepartments(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT DISTINCT d.id,d.name FROM roster r
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NULL
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL ORDER BY d.name`, [scope.institution, scope.account])).rows;
}

/** The latest approved integrity policy visible to students, which an appeal is tied to (SA-023). */
export async function integrityPolicy(scope: Scope) {
  return (await db.query<{ id: string; version: number; title: string }>(`SELECT p.id,v.version,p.title FROM policy p
    JOIN policy_version v ON (v.institution_id,v.policy_id)=(p.institution_id,p.id) AND v.state='approved'
    WHERE p.institution_id=$1 AND p.kind='integrity' AND p.audience IN ('everyone','students')
    ORDER BY v.decided_at DESC LIMIT 1`, [scope.institution])).rows[0] ?? null;
}

export function openCase(scope: Scope, raw: unknown, photos: Upload[] = [], key?: string) {
  const input = openInput.parse(raw);
  if (photos.length && !evidenceKinds.includes(input.kind)) throw new WorkflowError("Photos can be added to repair and safety reports only.");
  if (photos.length > MAX_REPORT_PHOTOS) throw new WorkflowError(`Attach up to ${MAX_REPORT_PHOTOS} photos.`);
  if (photos.some(photo => photo.mime !== "image/jpeg" && photo.mime !== "image/png")) throw new WorkflowError("Attach JPEG or PNG photos only.");
  return transaction(client => once(client, scope, "case-open", key, [input, fileMarks(photos)], async () => {
    let subject = scope.account, department: string | null = null, assignee: string | null = null;
    let policy: { id: string; version: number } | null = null, assignment: string | null = null;
    if (scope.role === "principal" || !(await locked(client, scope, scope.role))) throw unavailable();
    if (input.kind === "grievance" || input.kind === "representation") {
      if (scope.role !== "student") throw unavailable();
    } else if (input.kind === "transport_incident" || input.kind === "lost_and_found") {
      // Any current member may report; the transport office owns the response.
    } else if (input.kind === "letter") {
      if (scope.role === "admin") throw unavailable();  // the office receives letters; it does not send them to itself
    } else if (input.kind === "facility" || input.kind === "safety") {
      // Any current member may report a repair; it is theirs to follow and, if needed, reopen.
    } else if (input.kind === "department") {
      if (scope.role !== "student") throw unavailable();
      if (!(await studentDepartments(scope)).some(d => d.id === input.department)) throw new WorkflowError("Choose a department where you currently study.");
      department = input.department;
    } else if (input.kind === "integrity") {
      if (scope.role !== "student") throw unavailable();
      policy = await integrityPolicy(scope);
      if (!policy) throw new WorkflowError("No academic integrity policy is published yet.");
      const { rows: [own] } = await client.query<{ department_id: string }>(`SELECT c.department_id FROM assignment a
        JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$3 AND r.role='student' AND r.ended_at IS NULL
        WHERE a.institution_id=$1 AND a.id=$2 AND a.published_at IS NOT NULL`, [scope.institution, input.assignment, scope.account]);
      if (!own) throw new WorkflowError("Choose a published assignment from one of your current courses.");
      [department, assignment] = [own.department_id, input.assignment];
    } else {
      if (scope.role !== "hod" && scope.role !== "faculty") throw unavailable();
      const allowed = (await supportStudents(scope)).some(s => s.id === input.student && s.department === input.department);
      if (!allowed) throw new WorkflowError("Choose a current student from your department or your own classes.");
      [subject, department] = [input.student, input.department];
      if (scope.role === "faculty") assignee = scope.account;  // a teacher opening a support case owns it
    }
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO case_record
      (institution_id,kind,subject_id,department_id,opened_by,title,body,assigned_to,assigned_at,policy_id,policy_version,assignment_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text,CASE WHEN $8::text IS NULL THEN NULL ELSE clock_timestamp() END,$9,$10,$11) RETURNING id`,
    [scope.institution, input.kind, subject, department, scope.account, input.title, input.body, assignee, policy?.id ?? null, policy?.version ?? null, assignment]);
    await recordTransition(client, scope, row.id, "case.opened", 1);
    for (const photo of photos) await addEvidence(client, scope, row.id, "report", photo, 1);
    return row.id;
  }));
}

/** The person who sent a letter takes it back while the office has not taken it up. The letter stays on the record, marked as taken back. */
export function takeBackLetter(scope: Scope, raw: unknown) {
  const input = z.object({ case: z.uuid() }).parse(raw);
  return transaction(async client => {
    if (!(await locked(client, scope, scope.role))) throw stale();
    const { rows: [row] } = await client.query<{ state: string; assigned_to: string | null; revision: number; withdrawn: boolean; noted: boolean }>(`SELECT k.state,k.assigned_to,k.revision,
        k.withdrawn_at IS NOT NULL AS withdrawn,EXISTS (SELECT 1 FROM case_note n WHERE (n.institution_id,n.case_id)=(k.institution_id,k.id)) AS noted FROM case_record k
      WHERE k.institution_id=$1 AND k.id=$4 AND k.kind='letter' AND k.opened_by=$2 AND ${readable} FOR UPDATE OF k`, [scope.institution, scope.account, scope.role, input.case]);
    if (!row) throw stale();
    if (row.withdrawn) return;
    if (row.state !== "open" || row.assigned_to || row.noted) throw new WorkflowError("The office has already taken up this letter, so it cannot be taken back. Ask the office if your plans changed.");
    await client.query(`UPDATE case_record SET state='declined',outcome='Taken back by the sender.',closed_at=clock_timestamp(),withdrawn_at=clock_timestamp(),revision=revision+1
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.case]);
    await recordTransition(client, scope, input.case, "case.withdrawn", row.revision + 1);
  });
}


// AD-020: the role check is the shared rule from lib/workflow-rules.ts.
const locked = holdsRole;

type Locked = { kind: CaseKind; state: string; department_id: string | null; assigned_to: string | null; revision: number };
async function lockCase(client: PoolClient, scope: Scope, id: string) {
  const { rows: [row] } = await client.query<Locked>(`SELECT k.kind,k.state,k.department_id,k.assigned_to,k.revision FROM case_record k
    WHERE k.institution_id=$1 AND k.id=$4 AND ${readable} FOR UPDATE`, [scope.institution, scope.account, scope.role, id]);
  if (!row) throw unavailable();
  return row;
}

const assignInput = z.object({ case: z.uuid(), assignee: z.string().min(1).max(100) });
export function assignCase(scope: Scope, raw: unknown) {
  const input = assignInput.parse(raw);
  return transaction(async client => {
    const row = await lockCase(client, scope, input.case);
    const coordinator = scope.role === coordinatorRole(row.kind);
    if (!coordinator || !["open", "in_progress"].includes(row.state) || row.assigned_to === input.assignee) throw unavailable();
    const staff = (await caseStaff(scope, row.kind)).filter(p => coordinatorRole(row.kind) !== "hod" || p.department === row.department_id);
    if (!staff.some(p => p.id === input.assignee)) throw new WorkflowError("Choose a current staff member who can take this case.");
    await client.query(`UPDATE case_record SET assigned_to=$3,assigned_at=clock_timestamp(),state='open',revision=revision+1
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.case, input.assignee]);
    await recordTransition(client, scope, input.case, "case.assigned", row.revision + 1, input.assignee);
  });
}

export function startCase(scope: Scope, id: unknown) {
  const caseId = z.uuid().parse(id);
  return transaction(async client => {
    const row = await lockCase(client, scope, caseId);
    if (row.assigned_to !== scope.account || row.state !== "open") throw unavailable();
    await client.query("UPDATE case_record SET state='in_progress',revision=revision+1 WHERE institution_id=$1 AND id=$2", [scope.institution, caseId]);
    await recordTransition(client, scope, caseId, "case.started", row.revision + 1);
  });
}

export function addCaseNote(scope: Scope, raw: unknown) {
  const input = z.object({ case: z.uuid(), body: text(2000) }).parse(raw);
  if (scope.role === "student") throw unavailable();
  return transaction(async client => {
    const row = await lockCase(client, scope, input.case);
    if (!["open", "in_progress"].includes(row.state)) throw unavailable();
    await client.query("INSERT INTO case_note (institution_id,case_id,author_id,body) VALUES ($1,$2,$3,$4)", [scope.institution, input.case, scope.account, input.body]);
    await recordTransition(client, scope, input.case, "case.noted", row.revision);
  });
}

const closeInput = z.object({ case: z.uuid(), outcome: z.enum(["resolved", "declined"]), reason: text(1000) });
/** The owner records the outcome. On a resolved repair or safety report they may attach one photo or PDF as resolution evidence (OP-015). */
export function closeCase(scope: Scope, raw: unknown, evidence: Upload | null = null) {
  const input = closeInput.parse(raw);
  return transaction(async client => {
    const row = await lockCase(client, scope, input.case);
    if (row.assigned_to !== scope.account || !["open", "in_progress"].includes(row.state)) throw unavailable();
    if (evidence && (!evidenceKinds.includes(row.kind) || input.outcome !== "resolved")) throw new WorkflowError("Evidence can be attached only when a repair or safety report is resolved.");
    await client.query(`UPDATE case_record SET state=$3,outcome=$4,closed_at=clock_timestamp(),revision=revision+1 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.case, input.outcome, input.reason]);
    await recordTransition(client, scope, input.case, "case.closed", row.revision + 1);
    if (evidence) await addEvidence(client, scope, input.case, "resolution", evidence, row.revision + 1);
  });
}

async function addEvidence(client: PoolClient, scope: Scope, caseId: string, stage: "report" | "resolution", file: Upload, revision: number) {
  await client.query(`INSERT INTO case_evidence (institution_id,case_id,stage,filename,mime,bytes,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [scope.institution, caseId, stage, file.filename, file.mime, file.bytes, scope.account]);
  await recordTransition(client, scope, caseId, `case.evidence_${stage}`, revision);
}

/** OP-007 / OP-015: one evidence file, only for someone who can read its report right now. */
export async function caseEvidenceFile(scope: Scope, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  return (await db.query<{ filename: string; mime: string; bytes: Buffer; from: string }>(`SELECT e.filename,e.mime,e.bytes,k.opened_by AS "from" FROM case_evidence e
    JOIN case_record k ON (k.institution_id,k.id)=(e.institution_id,e.case_id)
    WHERE e.institution_id=$1 AND e.id=$4 AND k.kind IN ('facility','safety') AND ${readable}`, [scope.institution, scope.account, scope.role, id])).rows[0] ?? null;
}

/** AD-032: the person who reported a repair may reopen it within 14 days of closure, with a reason; the owner keeps it. */
export function reopenCase(scope: Scope, raw: unknown) {
  const input = z.object({ case: z.uuid(), reason: text(2000) }).parse(raw);
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ revision: number }>(`SELECT k.revision FROM case_record k
      WHERE k.institution_id=$1 AND k.id=$4 AND ${readable} AND k.kind='facility' AND k.opened_by=$2 AND k.state='resolved' AND k.confirmed_at IS NULL
        AND k.closed_at > clock_timestamp()-interval '${REOPEN_DAYS} days' FOR UPDATE`, [scope.institution, scope.account, scope.role, input.case]);
    if (!row) throw unavailable();
    await client.query(`UPDATE case_record SET state='in_progress',outcome=NULL,closed_at=NULL,reopened=reopened+1,revision=revision+1
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.case]);
    await client.query("INSERT INTO case_note (institution_id,case_id,author_id,body) VALUES ($1,$2,$3,$4)", [scope.institution, input.case, scope.account, `Reopened: ${input.reason}`]);
    await recordTransition(client, scope, input.case, "case.reopened", row.revision + 1);
  });
}

/** OP-015 / TO-012: the reporter verifies a resolved repair or transport incident independently. */
export function confirmCase(scope: Scope, id: unknown) {
  const caseId = z.uuid().parse(id);
  return transaction(async client => {
    if (!(await locked(client, scope, scope.role))) throw unavailable();
    const { rows: [row] } = await client.query<{ revision: number }>(`SELECT k.revision FROM case_record k
      WHERE k.institution_id=$1 AND k.id=$4 AND ${readable} AND k.kind IN ('facility','transport_incident') AND k.opened_by=$2 AND k.state='resolved' AND k.confirmed_at IS NULL
        AND (k.kind='facility' OR k.assigned_to IS DISTINCT FROM $2)
      FOR UPDATE`, [scope.institution, scope.account, scope.role, caseId]);
    if (!row) throw unavailable();
    await client.query("UPDATE case_record SET confirmed_at=clock_timestamp(),revision=revision+1 WHERE institution_id=$1 AND id=$2", [scope.institution, caseId]);
    await recordTransition(client, scope, caseId, "case.confirmed", row.revision + 1);
  });
}

export type ResponsePolicy = { escalate_hours: number; approved_by: string | null; approved_at: Date | null; proposed_hours: number | null;
  proposed_reason: string | null; proposer: string | null; revision: number };
/** OP-011: the safety response window, readable by the office and the principal. */
export async function responsePolicy(scope: Scope): Promise<ResponsePolicy | null> {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const { rows: [row] } = await db.query<ResponsePolicy>(`SELECT coalesce(p.escalate_hours,24) AS escalate_hours,au.name AS approved_by,p.approved_at,
      p.proposed_hours,p.proposed_reason,pu.name AS proposer,coalesce(p.revision,0) AS revision
    FROM membership m LEFT JOIN incident_response_policy p ON p.institution_id=m.institution_id
    LEFT JOIN "user" au ON au.id=p.approved_by LEFT JOIN "user" pu ON pu.id=p.proposed_by
    WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL LIMIT 1`, [scope.institution, scope.account, scope.role]);
  return row ?? null;
}

/** OP-011: the office proposes a new response window with a reason; it applies only once the principal approves it. */
export function proposeResponseWindow(scope: Scope, raw: unknown) {
  const input = z.object({ hours: z.coerce.number().int().min(1).max(168), reason: text(500) }).parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    if (!(await locked(client, scope, "admin"))) throw unavailable();
    const { rows: [row] } = await client.query<{ revision: number; escalate_hours: number }>(`INSERT INTO incident_response_policy (institution_id,proposed_hours,proposed_reason,proposed_by)
      VALUES ($1,$2,$3,$4) ON CONFLICT (institution_id) DO UPDATE SET proposed_hours=EXCLUDED.proposed_hours,proposed_reason=EXCLUDED.proposed_reason,
        proposed_by=EXCLUDED.proposed_by,revision=incident_response_policy.revision+1
      RETURNING revision,escalate_hours`, [scope.institution, input.hours, input.reason, scope.account]);
    if (row.escalate_hours === input.hours) throw new WorkflowError("That is already the response window.");
    await recordTransition(client, scope, scope.institution, "incident_policy.proposed", row.revision);
  });
}

/** OP-011: the principal approves or declines the pending proposal; the office cannot approve its own. */
export function decideResponseWindow(scope: Scope, raw: unknown) {
  const input = z.object({ decision: z.enum(["approved", "declined"]), revision: z.coerce.number().int().min(1) }).parse(raw);
  if (scope.role !== "principal") throw unavailable();
  return transaction(async client => {
    if (!(await locked(client, scope, "principal"))) throw unavailable();
    const { rows: [row] } = await client.query<{ revision: number }>(`SELECT revision FROM incident_response_policy
      WHERE institution_id=$1 AND proposed_hours IS NOT NULL AND revision=$2 FOR UPDATE`, [scope.institution, input.revision]);
    if (!row) throw new WorkflowError("This proposal is unavailable or has changed. Refresh to see the latest.");
    await client.query(`UPDATE incident_response_policy SET escalate_hours=CASE WHEN $2='approved' THEN proposed_hours ELSE escalate_hours END,
        approved_by=CASE WHEN $2='approved' THEN $3 ELSE approved_by END,approved_at=CASE WHEN $2='approved' THEN clock_timestamp() ELSE approved_at END,
        proposed_hours=NULL,proposed_reason=NULL,proposed_by=NULL,revision=revision+1 WHERE institution_id=$1`, [scope.institution, input.decision, scope.account]);
    await recordTransition(client, scope, scope.institution, `incident_policy.${input.decision}`, row.revision + 1);
  });
}

/** SL-016: a current student adds their support to an open representation issue, once. */
export function supportCase(scope: Scope, id: unknown) {
  const caseId = z.uuid().parse(id);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ state: string }>(`SELECT k.state FROM case_record k
      WHERE k.institution_id=$1 AND k.id=$4 AND k.kind='representation' AND ${readable}`, [scope.institution, scope.account, scope.role, caseId]);
    if (!row || !["open", "in_progress"].includes(row.state)) throw unavailable();
    const added = await client.query("INSERT INTO case_support (institution_id,case_id,account_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [scope.institution, caseId, scope.account]);
    if (!added.rowCount) throw new WorkflowError("You already support this issue.");
    await recordTransition(client, scope, caseId, "case.supported");
  });
}
