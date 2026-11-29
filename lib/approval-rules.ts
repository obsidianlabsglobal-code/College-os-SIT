import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// AD-016: general delegation rules for administrative approvals. An approver lends one named kind of decision to one named
// person for a period: the principal lends policy decisions to a department head or faculty member; a department head
// lends their department's course-plan decisions to a faculty member. While the rule is live (not revoked, not expired,
// and the approver still holds the role that granted it) the delegate records those decisions through the owning services
// (lib/policies.ts decidePolicy, lib/course-delivery.ts decidePlan), and each decision records the rule it was made under.
// A delegate never decides a policy version they drafted or a plan for a course they teach.
export type ApprovalKind = "policy" | "course_plan";
export const approvalKindLabel: Record<ApprovalKind, string> = { policy: "Policy decisions", course_plan: "Course plan decisions" };
const unavailable = () => new WorkflowError("This action is unavailable.");

/** SQL predicate on rule alias `r`: live now, delegate a current member in role $3, approver still in the granting role. */
const live = `r.revoked_at IS NULL AND clock_timestamp() >= r.starts_at AND clock_timestamp() < r.expires_at
  AND EXISTS (SELECT 1 FROM membership dm WHERE dm.institution_id=r.institution_id AND dm.account_id=r.delegate_id AND dm.role=$3 AND dm.ended_at IS NULL)
  AND EXISTS (SELECT 1 FROM membership gm WHERE gm.institution_id=r.institution_id AND gm.account_id=r.granted_by AND gm.role=r.granted_as AND gm.ended_at IS NULL
    AND (r.granted_as<>'hod' OR gm.department_id=r.department_id))`;

/** The live rule under which the caller may make this kind of decision (for a department, for course plans), or null. */
export async function ruleFor(client: Pick<PoolClient, "query">, scope: Scope, kind: ApprovalKind, department: string | null = null) {
  if (scope.role !== "faculty" && scope.role !== "hod") return null;
  const { rows: [row] } = await client.query<{ id: string }>(`SELECT r.id FROM approval_rule r
    WHERE r.institution_id=$1 AND r.delegate_id=$2 AND r.kind=$4 AND ($5::uuid IS NULL OR r.department_id=$5) AND ${live}
    ORDER BY r.expires_at DESC LIMIT 1 FOR SHARE OF r`, [scope.institution, scope.account, scope.role, kind, department]);
  return row?.id ?? null;
}

/** Record that a decision was made under a rule; called inside the owning service's transaction. */
export async function recordDelegatedDecision(client: PoolClient, scope: Scope, rule: string, subject: string, revision: number,
  decision: "approved" | "rejected" | "returned", reason: string) {
  await client.query(`INSERT INTO delegated_decision (institution_id,rule_id,subject_id,revision,decision,reason,decided_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [scope.institution, rule, subject, revision, decision, reason, scope.account]);
  await audit(client, scope, rule, "approval_rule.used", revision);
}

/** Which kind of decision the caller may lend, and for which department. */
async function authority(client: Pick<PoolClient, "query">, scope: Scope) {
  if (scope.role === "principal") {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL",
      [scope.institution, scope.account]);
    return rowCount ? { kind: "policy" as const, departments: [] as { id: string; name: string }[] } : null;
  }
  if (scope.role === "hod") {
    const { rows } = await client.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM membership m JOIN department d ON (d.institution_id,d.id)=(m.institution_id,m.department_id)
      WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL ORDER BY d.name`, [scope.institution, scope.account]);
    return rows.length ? { kind: "course_plan" as const, departments: rows } : null;
  }
  return null;
}

export type DelegatedDecision = { subject: string; revision: number; decision: string; reason: string; decided_at: Date };
export type ApprovalRule = { id: string; kind: ApprovalKind; delegate: string; granted_by: string; department: string | null; reason: string;
  starts_at: Date; expires_at: Date; revoked_at: Date | null; active: boolean; mine: boolean; decisions: DelegatedDecision[] };

/** Rules the caller granted (or could revoke as the same approver), and rules lent to the caller. */
export async function approvalRules(scope: Scope): Promise<ApprovalRule[]> {
  if (!["principal", "hod", "faculty"].includes(scope.role)) return [];
  const { rows } = await db.query<Omit<ApprovalRule, "decisions">>(`SELECT r.id,r.kind,u.name AS delegate,g.name AS granted_by,d.name AS department,r.reason,r.starts_at,r.expires_at,r.revoked_at,
      (${live.replaceAll("$3", "dmr.role")}) AS active,r.delegate_id=$2 AS mine
    FROM approval_rule r JOIN "user" u ON u.id=r.delegate_id JOIN "user" g ON g.id=r.granted_by LEFT JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id)
    LEFT JOIN LATERAL (SELECT m.role FROM membership m WHERE m.institution_id=r.institution_id AND m.account_id=r.delegate_id AND m.role IN ('faculty','hod') AND m.ended_at IS NULL
      ORDER BY m.role LIMIT 1) dmr ON true
    WHERE r.institution_id=$1 AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
      AND (r.delegate_id=$2 OR ($3='principal' AND r.kind='policy')
        OR ($3='hod' AND r.kind='course_plan' AND EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod'
          AND h.department_id=r.department_id AND h.ended_at IS NULL)))
    ORDER BY (r.revoked_at IS NULL AND clock_timestamp() < r.expires_at) DESC,r.expires_at DESC LIMIT 100`, [scope.institution, scope.account, scope.role]);
  if (!rows.length) return [];
  const { rows: decisions } = await db.query<DelegatedDecision & { rule_id: string }>(`SELECT x.rule_id,coalesce(p.title,c.name||' · '||s.name,'Removed item') AS subject,
      x.revision,x.decision,x.reason,x.decided_at
    FROM delegated_decision x LEFT JOIN policy p ON (p.institution_id,p.id)=(x.institution_id,x.subject_id)
    LEFT JOIN offering o ON (o.institution_id,o.id)=(x.institution_id,x.subject_id) LEFT JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    LEFT JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE x.institution_id=$1 AND x.rule_id=ANY($2::uuid[]) ORDER BY x.decided_at DESC`, [scope.institution, rows.map(r => r.id)]);
  return rows.map(r => ({ ...r, decisions: decisions.filter(d => d.rule_id === r.id).map(d => { const copy: Partial<typeof d> = { ...d }; delete copy.rule_id; return copy as DelegatedDecision; }) }));
}

/** People and departments the caller may name in a new rule. */
export async function ruleOptions(scope: Scope) {
  const power = await authority(db, scope);
  if (!power) return null;
  const roles = power.kind === "policy" ? ["hod", "faculty"] : ["faculty"];
  const { rows: people } = await db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
    WHERE m.institution_id=$1 AND m.role=ANY($2::text[]) AND m.ended_at IS NULL AND u.id<>$3 ORDER BY u.name`, [scope.institution, roles, scope.account]);
  return { kind: power.kind, departments: power.departments, people };
}

const grantInput = z.object({ delegate: z.string().min(1).max(100), days: z.coerce.number().int().min(1).max(180), reason: z.string().trim().min(1).max(500),
  department: z.uuid().optional() });
export function grantApprovalRule(scope: Scope, raw: unknown) {
  const input = grantInput.parse(raw);
  if (input.delegate === scope.account) throw unavailable();
  return transaction(async client => {
    const power = await authority(client, scope);
    if (!power) throw unavailable();
    let department: string | null = null;
    if (power.kind === "course_plan") {
      department = input.department ?? (power.departments.length === 1 ? power.departments[0].id : null);
      if (!department || !power.departments.some(d => d.id === department)) throw new WorkflowError("Choose a department you lead.");
    }
    const roles = power.kind === "policy" ? ["hod", "faculty"] : ["faculty"];
    const { rowCount: staff } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=ANY($3::text[]) AND ended_at IS NULL",
      [scope.institution, input.delegate, roles]);
    if (!staff) throw new WorkflowError(power.kind === "policy" ? "Choose a current department head or faculty member." : "Choose a current faculty member.");
    const { rowCount: open } = await client.query(`SELECT 1 FROM approval_rule WHERE institution_id=$1 AND kind=$2 AND delegate_id=$3 AND department_id IS NOT DISTINCT FROM $4
      AND revoked_at IS NULL AND clock_timestamp() < expires_at`, [scope.institution, power.kind, input.delegate, department]);
    if (open) throw new WorkflowError("This person already holds a live rule for these decisions. Revoke it first to change it.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO approval_rule (institution_id,kind,granted_by,granted_as,department_id,delegate_id,reason,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+make_interval(days=>$8)) RETURNING id`,
    [scope.institution, power.kind, scope.account, power.kind === "policy" ? "principal" : "hod", department, input.delegate, input.reason, input.days]);
    await audit(client, scope, row.id, "approval_rule.granted", undefined, input.delegate);
    return row.id;
  });
}

/** The approver who granted it, or anyone now holding the same authority, revokes a live rule early. */
export function revokeApprovalRule(scope: Scope, id: unknown) {
  const rule = z.uuid().parse(id);
  return transaction(async client => {
    const power = await authority(client, scope);
    if (!power) throw unavailable();
    const { rowCount } = await client.query(`UPDATE approval_rule SET revoked_at=clock_timestamp(),revoked_by=$3
      WHERE institution_id=$1 AND id=$2 AND kind=$4 AND revoked_at IS NULL AND clock_timestamp() < expires_at
        AND ($4='policy' OR department_id=ANY($5::uuid[]))`, [scope.institution, rule, scope.account, power.kind, power.departments.map(d => d.id)]);
    if (!rowCount) throw new WorkflowError("This rule is not active.");
    await audit(client, scope, rule, "approval_rule.revoked");
  });
}

export type QueueItem = { kind: ApprovalKind; subject: string; revision: number; title: string; detail: string; by: string };
/** What the caller can decide now under their live rules: policy drafts they did not write, and submitted course plans in
 * the rule's department for courses they do not teach. */
export async function delegatedQueue(scope: Scope): Promise<QueueItem[]> {
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  const [policies, plans] = await Promise.all([
    db.query<QueueItem>(`SELECT 'policy' AS kind,v.policy_id AS subject,v.version AS revision,p.title,left(v.body,400) AS detail,u.name AS by
      FROM policy_version v JOIN policy p ON (p.institution_id,p.id)=(v.institution_id,v.policy_id) JOIN "user" u ON u.id=v.drafted_by
      WHERE v.institution_id=$1 AND v.state='draft' AND v.drafted_by<>$2
        AND EXISTS (SELECT 1 FROM approval_rule r WHERE r.institution_id=$1 AND r.delegate_id=$2 AND r.kind='policy' AND ${live})
      ORDER BY v.drafted_at LIMIT 50`, [scope.institution, scope.account, scope.role]),
    db.query<QueueItem>(`SELECT 'course_plan' AS kind,o.id AS subject,cp.revision,c.name||' · '||s.name AS title,
        coalesce((SELECT string_agg(i.topic,'; ' ORDER BY i.sequence) FROM course_plan_item i WHERE i.institution_id=$1 AND i.offering_id=o.id),'') AS detail,
        coalesce(u.name,'') AS by
      FROM course_plan cp JOIN offering o ON (o.institution_id,o.id)=(cp.institution_id,cp.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id) LEFT JOIN "user" u ON u.id=cp.submitted_by
      WHERE cp.institution_id=$1 AND cp.state='submitted'
        AND NOT EXISTS (SELECT 1 FROM roster t WHERE t.institution_id=$1 AND t.offering_id=o.id AND t.account_id=$2 AND t.role='faculty' AND t.ended_at IS NULL)
        AND EXISTS (SELECT 1 FROM approval_rule r WHERE r.institution_id=$1 AND r.delegate_id=$2 AND r.kind='course_plan' AND r.department_id=c.department_id AND ${live})
      ORDER BY c.name,s.name LIMIT 50`, [scope.institution, scope.account, scope.role]),
  ]);
  return [...policies.rows, ...plans.rows];
}
