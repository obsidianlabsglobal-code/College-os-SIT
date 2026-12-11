import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { notSuspendedSql } from "./suspension-sql";

// FC-023: share one of your own items with a named colleague. Colleagues who do not teach in the item's department
// need that department head's approval. Collaborators read only the shared item, through the readers below, which check
// the share on every read; revoking takes effect on the next read.
const unavailable = () => new WorkflowError("This sharing action is unavailable or the share has changed.");
const activeFaculty = (account: string) =>
  `EXISTS (SELECT 1 FROM membership fm WHERE fm.institution_id=$1 AND fm.account_id=${account} AND fm.role='faculty' AND fm.ended_at IS NULL AND ${notSuspendedSql("$1",account)})`;
// Departments an account currently teaches in ($1 institution).
const teachesIn = (account: string) => `SELECT DISTINCT c.department_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
  WHERE r.institution_id=$1 AND r.account_id=${account} AND r.role='faculty' AND r.ended_at IS NULL AND ${notSuspendedSql("$1",account)}
    AND EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=c.department_id AND d.active)`;
const hodDepartments = `SELECT m.department_id FROM membership m JOIN department d ON (d.institution_id,d.id)=(m.institution_id,m.department_id) AND d.active WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL AND ${notSuspendedSql("$1","$2")}`;
// The shared item still exists and still belongs to the owner.
const available = `(s.project_id IS NULL OR EXISTS (SELECT 1 FROM research_project ip WHERE (ip.institution_id,ip.id)=(s.institution_id,s.project_id)
    AND ip.lead_id=s.owner_id AND ip.state<>'returned'))
  AND (s.resource_id IS NULL OR EXISTS (SELECT 1 FROM course_resource ir WHERE (ir.institution_id,ir.id)=(s.institution_id,s.resource_id)
    AND ir.created_by=s.owner_id AND ir.withdrawn_at IS NULL AND EXISTS (SELECT 1 FROM roster rr WHERE rr.institution_id=ir.institution_id AND rr.offering_id=ir.offering_id AND rr.account_id=s.owner_id AND rr.role='faculty' AND rr.ended_at IS NULL)))
  AND (s.question_id IS NULL OR EXISTS (SELECT 1 FROM bank_question iq WHERE (iq.institution_id,iq.id)=(s.institution_id,s.question_id) AND iq.owner_id=s.owner_id))`;
// An active share to the caller ($2) whose owner is still on the faculty.
const readable = `s.institution_id=$1 AND s.collaborator_id=$2 AND s.state='active' AND ${activeFaculty("$2")} AND ${activeFaculty("s.owner_id")} AND ${available} AND EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=s.department_id AND d.active)`;
const titleOf = `coalesce((SELECT title FROM research_project WHERE (institution_id,id)=(s.institution_id,s.project_id)),
  (SELECT title FROM course_resource WHERE (institution_id,id)=(s.institution_id,s.resource_id)),
  (SELECT topic FROM bank_question WHERE (institution_id,id)=(s.institution_id,s.question_id)))`;
const kindOf = `CASE WHEN s.project_id IS NOT NULL THEN 'project' WHEN s.resource_id IS NOT NULL THEN 'material' ELSE 'question' END`;

export type ItemKind = "project" | "material" | "question";
export const itemKindLabel: Record<ItemKind, string> = { project: "Research project", material: "Course material", question: "Question" };
export const shareStateLabel = { awaiting_approval: "Awaiting department approval", active: "Shared", declined: "Not approved", revoked: "Revoked" } as const;

// Items the caller owns and may share ($1 institution, $2 account); $3/$4 narrow to one item.
const ownedItems = `SELECT * FROM (
  SELECT 'project' AS kind,p.id,p.title,p.department_id,d.name AS department FROM research_project p
    JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    WHERE p.institution_id=$1 AND d.active AND p.lead_id=$2 AND p.state<>'returned' AND p.department_id IN (${teachesIn("$2")})
  UNION ALL
  SELECT 'material',cr.id,cr.title,c.department_id,d.name FROM course_resource cr JOIN offering o ON (o.institution_id,o.id)=(cr.institution_id,cr.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    WHERE cr.institution_id=$1 AND d.active AND cr.created_by=$2 AND cr.withdrawn_at IS NULL AND EXISTS (SELECT 1 FROM roster r WHERE r.institution_id=$1
      AND r.offering_id=cr.offering_id AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL) AND ${activeFaculty("$2")}
  UNION ALL
  SELECT 'question',q.id,q.topic,q.department_id,d.name FROM bank_question q JOIN department d ON (d.institution_id,d.id)=(q.institution_id,q.department_id)
    WHERE q.institution_id=$1 AND d.active AND q.owner_id=$2 AND q.department_id IN (${teachesIn("$2")})
) items`;

export type ShareableItem = { kind: ItemKind; id: string; title: string; department: string };
/** The caller's own research projects, course materials and bank questions that can be shared. */
export async function shareableItems(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<ShareableItem>(`SELECT kind,id,title,department FROM (${ownedItems}) x ORDER BY kind,title,id LIMIT 300`,
    [scope.institution, scope.account])).rows;
}

/** Other current faculty in the institution, to name as collaborators. */
export async function collaboratorOptions(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
    WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL AND m.account_id<>$2 AND ${activeFaculty("$2")} AND ${notSuspendedSql("$1","m.account_id")}
    ORDER BY u.name,u.id LIMIT 500`, [scope.institution, scope.account])).rows;
}

const inputSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("share"), kind: z.enum(["project", "material", "question"]), item: z.uuid(), collaborator: z.string().min(1).max(100),
    note: z.string().trim().max(500).optional().transform(value => value || undefined) }),
  z.object({ operation: z.literal("revoke"), share: z.uuid() }),
  z.object({ operation: z.literal("decide"), share: z.uuid(), decision: z.enum(["approve", "decline"]), reason: z.string().trim().min(1).max(500) }),
]);
const requiredRole = { share: "faculty", revoke: "faculty", decide: "hod" } as const;

async function lockActive(client: PoolClient, scope: Scope) {
  const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL AND ${notSuspendedSql("$1","$2")} FOR SHARE`,
    [scope.institution, scope.account, scope.role]);
  if (!rowCount) throw unavailable();
}

export type ShareResult = { share: string; state: "awaiting_approval" | "active" | "declined" | "revoked"; existing: boolean };
export function changeCollaboration(scope: Scope, raw: unknown): Promise<ShareResult> {
  const input = inputSchema.parse(raw);
  if (scope.role !== requiredRole[input.operation]) throw unavailable();
  return transaction(async client => {
    await lockActive(client, scope);
    const { institution, account } = scope;
    if (input.operation === "share") {
      const { rows: [item] } = await client.query<{ department_id: string }>(`SELECT department_id FROM (${ownedItems}) x WHERE kind=$3 AND id=$4`,
        [institution, account, input.kind, input.item]);
      if (!item) throw new WorkflowError("Choose one of your own current items to share.");
      if (input.collaborator === account) throw new WorkflowError("Choose a colleague other than yourself.");
      const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL AND ${notSuspendedSql("$1","$2")} FOR SHARE`,
        [institution, input.collaborator]);
      if (!rowCount) throw new WorkflowError("Choose a current faculty colleague in this institution.");
      const { rows: [same] } = await client.query<{ ok: boolean }>(`SELECT $3::uuid IN (${teachesIn("$2")}) AS ok`, [institution, input.collaborator, item.department_id]);
      const approvalRequired = !same.ok;
      const column = { project: "project_id", material: "resource_id", question: "question_id" }[input.kind];
      const { rows: [row] } = await client.query<{ id: string; state: ShareResult["state"] }>(`INSERT INTO collaboration_share
        (institution_id,owner_id,collaborator_id,department_id,${column},note,approval_required,state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT DO NOTHING RETURNING id,state`,
      [institution, account, input.collaborator, item.department_id, input.item, input.note ?? null, approvalRequired, approvalRequired ? "awaiting_approval" : "active"]);
      if (!row) {
        const { rows: [open] } = await client.query<{ id: string; state: ShareResult["state"] }>(`SELECT id,state FROM collaboration_share
          WHERE institution_id=$1 AND owner_id=$2 AND collaborator_id=$3 AND coalesce(project_id,resource_id,question_id)=$4 AND state IN ('awaiting_approval','active')`,
        [institution, account, input.collaborator, input.item]);
        if (!open) throw unavailable();
        return { share: open.id, state: open.state, existing: true };
      }
      await audit(client, scope, row.id, approvalRequired ? "collaboration.approval_requested" : "collaboration.shared", undefined, input.collaborator);
      return { share: row.id, state: row.state, existing: false };
    }
    if (input.operation === "revoke") {
      const { rows: [row] } = await client.query<{ collaborator_id: string }>(`UPDATE collaboration_share SET state='revoked',revoked_at=clock_timestamp()
        WHERE institution_id=$1 AND id=$3 AND owner_id=$2 AND state IN ('awaiting_approval','active') RETURNING collaborator_id`,
      [institution, account, input.share]);
      if (!row) throw unavailable();
      await audit(client, scope, input.share, "collaboration.revoked", undefined, row.collaborator_id);
      return { share: input.share, state: "revoked", existing: false };
    }
    const state = input.decision === "approve" ? "active" : "declined";
    const { rows: [row] } = await client.query<{ collaborator_id: string }>(`UPDATE collaboration_share s SET state=$4,decided_by=$2,decided_at=clock_timestamp(),decision_reason=$5
      WHERE s.institution_id=$1 AND s.id=$3 AND s.state='awaiting_approval' AND s.department_id IN (${hodDepartments})
        AND s.owner_id<>$2 AND s.collaborator_id<>$2 AND ${activeFaculty("s.owner_id")} AND ${activeFaculty("s.collaborator_id")} AND ${available}
      RETURNING s.collaborator_id`, [institution, account, input.share, state, input.reason]);
    if (!row) throw unavailable();
    await audit(client, scope, input.share, input.decision === "approve" ? "collaboration.approved" : "collaboration.declined", undefined, row.collaborator_id);
    return { share: input.share, state, existing: false };
  });
}

export type OwnShare = { id: string; kind: ItemKind; title: string; collaborator: string; state: keyof typeof shareStateLabel;
  approval_required: boolean; decision_reason: string | null; created_at: Date };
/** Shares the caller made, newest first. */
export async function sharesByMe(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<OwnShare>(`SELECT s.id,${kindOf} AS kind,${titleOf} AS title,u.name AS collaborator,s.state,s.approval_required,s.decision_reason,s.created_at
    FROM collaboration_share s JOIN "user" u ON u.id=s.collaborator_id
    WHERE s.institution_id=$1 AND s.owner_id=$2 AND ${activeFaculty("$2")} AND EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=s.department_id AND d.active)
    ORDER BY (s.state IN ('awaiting_approval','active')) DESC,s.created_at DESC,s.id LIMIT 200`, [scope.institution, scope.account])).rows;
}

export type IncomingShare = { id: string; kind: ItemKind; title: string; owner: string; note: string | null; created_at: Date };
/** Items colleagues currently share with the caller. */
export async function sharedWithMe(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<IncomingShare>(`SELECT s.id,${kindOf} AS kind,${titleOf} AS title,u.name AS owner,s.note,s.created_at
    FROM collaboration_share s JOIN "user" u ON u.id=s.owner_id WHERE ${readable}
    ORDER BY s.created_at DESC,s.id LIMIT 200`, [scope.institution, scope.account])).rows;
}

export type NetworkPerson = { id: string; name: string; shared_by_me: number; shared_with_me: number };
/** Design Bible row 92 research network: the colleagues the caller works with now, one row per person, counting items the caller
 * currently shares with them (active, item still the caller's, colleague still on the faculty) and items they share with the caller
 * (exactly what sharedWithMe reads). Busiest first, at most 24 people. Teachers only. */
export async function collaborationNetwork(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<NetworkPerson>(`SELECT u.id,u.name,sum(x.by_me)::int AS shared_by_me,sum(x.with_me)::int AS shared_with_me FROM (
      SELECT s.collaborator_id AS person,1 AS by_me,0 AS with_me FROM collaboration_share s
        WHERE s.institution_id=$1 AND s.owner_id=$2 AND s.state='active' AND ${activeFaculty("$2")} AND ${activeFaculty("s.collaborator_id")} AND ${available}
          AND EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=s.department_id AND d.active)
      UNION ALL
      SELECT s.owner_id,0,1 FROM collaboration_share s WHERE ${readable}
    ) x JOIN "user" u ON u.id=x.person GROUP BY u.id,u.name ORDER BY count(*) DESC,u.name,u.id LIMIT 24`, [scope.institution, scope.account])).rows;
}

export type SharedItem =
  | { kind: "project"; title: string; owner: string; department: string; summary: string; state: string;
      milestones: { title: string; due_on: string; done: boolean }[] }
  | { kind: "material"; title: string; owner: string; department: string; version: number; filename: string; note: string | null }
  | { kind: "question"; title: string; owner: string; department: string; version: number; prompt: string; marks: number };

/** The one item behind an active share to the caller, or null. Nothing else of the owner's is reachable from here. */
export async function sharedItem(scope: Scope, share: string): Promise<SharedItem | null> {
  if (scope.role !== "faculty" || !z.uuid().safeParse(share).success) return null;
  const { rows: [row] } = await db.query<SharedItem>(`SELECT ${kindOf} AS kind,u.name AS owner,d.name AS department,
      coalesce(p.title,cr.title,q.topic) AS title,p.summary,
      CASE p.state WHEN 'proposed' THEN 'Awaiting approval' WHEN 'approved' THEN 'Approved' WHEN 'completed' THEN 'Completed' END AS state,
      CASE WHEN p.id IS NOT NULL THEN coalesce((SELECT json_agg(json_build_object('title',m.title,'due_on',to_char(m.due_on,'YYYY-MM-DD'),'done',m.done_at IS NOT NULL) ORDER BY m.due_on,m.id)
        FROM research_milestone m WHERE (m.institution_id,m.project_id)=(p.institution_id,p.id)),'[]') END AS milestones,
      coalesce(rv.version,qv.version) AS version,rv.filename,rv.note,qv.prompt,qv.marks
    FROM collaboration_share s JOIN "user" u ON u.id=s.owner_id JOIN department d ON (d.institution_id,d.id)=(s.institution_id,s.department_id)
    LEFT JOIN research_project p ON (p.institution_id,p.id)=(s.institution_id,s.project_id)
    LEFT JOIN course_resource cr ON (cr.institution_id,cr.id)=(s.institution_id,s.resource_id)
    LEFT JOIN LATERAL (SELECT version,filename,note FROM course_resource_version x WHERE (x.institution_id,x.resource_id)=(cr.institution_id,cr.id)
      ORDER BY version DESC LIMIT 1) rv ON cr.id IS NOT NULL
    LEFT JOIN bank_question q ON (q.institution_id,q.id)=(s.institution_id,s.question_id)
    LEFT JOIN LATERAL (SELECT version,prompt,marks FROM bank_question_version x WHERE (x.institution_id,x.question_id)=(q.institution_id,q.id)
      ORDER BY version DESC LIMIT 1) qv ON q.id IS NOT NULL
    WHERE ${readable} AND s.id=$3`, [scope.institution, scope.account, share]);
  if (!row) return null;
  if (row.kind === "project") return { kind: row.kind, title: row.title, owner: row.owner, department: row.department, summary: row.summary, state: row.state, milestones: row.milestones };
  if (row.kind === "material") return { kind: row.kind, title: row.title, owner: row.owner, department: row.department, version: row.version, filename: row.filename, note: row.note };
  return { kind: row.kind, title: row.title, owner: row.owner, department: row.department, version: row.version, prompt: row.prompt, marks: row.marks };
}

/** The latest file of shared course material, for its collaborator only while the share is active. */
export async function sharedMaterialFile(scope: Scope, share: string) {
  if (scope.role !== "faculty" || !z.uuid().safeParse(share).success) return null;
  return (await db.query<{ filename: string; mime: string; bytes: Buffer }>(`SELECT v.filename,v.mime,v.bytes FROM collaboration_share s
    JOIN course_resource_version v ON (v.institution_id,v.resource_id)=(s.institution_id,s.resource_id)
    WHERE ${readable} AND s.id=$3 ORDER BY v.version DESC LIMIT 1`, [scope.institution, scope.account, share])).rows[0] ?? null;
}

export type PendingShare = { id: string; kind: ItemKind; title: string; owner: string; collaborator: string; department: string; note: string | null; created_at: Date };
/** Department head: shares with colleagues outside the department that wait for a decision. Titles only, not content. */
export async function sharesAwaitingApproval(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<PendingShare>(`SELECT s.id,${kindOf} AS kind,${titleOf} AS title,o.name AS owner,c.name AS collaborator,d.name AS department,s.note,s.created_at
    FROM collaboration_share s JOIN "user" o ON o.id=s.owner_id JOIN "user" c ON c.id=s.collaborator_id
    JOIN department d ON (d.institution_id,d.id)=(s.institution_id,s.department_id)
    WHERE s.institution_id=$1 AND s.state='awaiting_approval' AND s.department_id IN (${hodDepartments}) AND s.owner_id<>$2 AND s.collaborator_id<>$2
      AND ${activeFaculty("s.owner_id")} AND ${activeFaculty("s.collaborator_id")} AND ${available}
    ORDER BY s.created_at,s.id LIMIT 200`, [scope.institution, scope.account])).rows;
}
