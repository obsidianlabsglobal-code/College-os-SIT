import { z } from "zod";
import { attendanceSummary } from "./academic-day";
import { attendancePercentage } from "./attendance-math";
import { excusedAbsences } from "./attendance-exceptions";
import { recordDelegatedDecision, ruleFor } from "./approval-rules";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// AD-021 / AD-016 slice: versioned institutional policies. An admin drafts; the principal approves or rejects with a
// reason; only approved versions are published, to their audience. SA-007 reads the latest approved attendance policy.
const unavailable = stale;
export type PolicyKind = "general" | "attendance" | "service" | "integrity";
const audienceFor = (role: Scope["role"]) => role === "student" ? ["everyone", "students"] : ["everyone", "staff"];

export type SchemeRule = { scheme_id: string; scheme: string; threshold: number };
export type PublishedPolicy = { id: string; kind: PolicyKind; title: string; audience: string; version: number; body: string;
  attendance_threshold: number | null; approved_at: Date; scheme_rules: SchemeRule[] };
/** Latest approved version of each policy the caller's role may read. */
export async function publishedPolicies(scope: Scope) {
  return (await db.query<PublishedPolicy>(`SELECT DISTINCT ON (p.id) p.id,p.kind,p.title,p.audience,v.version,v.body,v.attendance_threshold,v.decided_at AS approved_at,
    (SELECT coalesce(json_agg(json_build_object('scheme_id',r.scheme_id,'scheme',sc.name,'threshold',r.threshold) ORDER BY sc.name),'[]')
      FROM policy_scheme_threshold r JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(r.institution_id,r.scheme_id)
      WHERE (r.institution_id,r.policy_id,r.version)=(v.institution_id,v.policy_id,v.version)) AS scheme_rules
    FROM policy p JOIN policy_version v ON (v.institution_id,v.policy_id)=(p.institution_id,p.id) AND v.state='approved'
    JOIN membership m ON m.institution_id=p.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
    WHERE p.institution_id=$1 AND (p.audience=ANY($4) OR $3 IN ('admin','principal'))
    ORDER BY p.id,v.version DESC`, [scope.institution, scope.account, scope.role, audienceFor(scope.role)])).rows
    .sort((a, b) => a.title.localeCompare(b.title));
}

export type PolicyDraft = { policy_id: string; title: string; kind: PolicyKind; version: number; body: string; attendance_threshold: number | null;
  state: string; drafted_by: string; decision_reason: string | null; scheme_rules: SchemeRule[] };
/** Admin and principal: every version awaiting or after a decision, newest first. */
export async function policyVersions(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  return (await db.query<PolicyDraft>(`SELECT v.policy_id,p.title,p.kind,v.version,v.body,v.attendance_threshold,v.state,u.name AS drafted_by,v.decision_reason,
    (SELECT coalesce(json_agg(json_build_object('scheme_id',r.scheme_id,'scheme',sc.name,'threshold',r.threshold) ORDER BY sc.name),'[]')
      FROM policy_scheme_threshold r JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(r.institution_id,r.scheme_id)
      WHERE (r.institution_id,r.policy_id,r.version)=(v.institution_id,v.policy_id,v.version)) AS scheme_rules
    FROM policy_version v JOIN policy p ON (p.institution_id,p.id)=(v.institution_id,v.policy_id) JOIN "user" u ON u.id=v.drafted_by
    JOIN membership m ON m.institution_id=v.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
    WHERE v.institution_id=$1 ORDER BY (v.state='draft') DESC,v.drafted_at DESC LIMIT 100`, [scope.institution, scope.account, scope.role])).rows;
}

const draftInput = z.object({
  policy: z.uuid().optional(), kind: z.enum(["general", "attendance", "service", "integrity"]).optional(), title: z.string().trim().min(1).max(160).optional(),
  audience: z.enum(["everyone", "staff", "students"]).optional(), body: z.string().trim().min(1).max(20000),
  threshold: z.coerce.number().int().min(1).max(100).optional(),
  schemes: z.array(z.object({ scheme: z.uuid(), threshold: z.coerce.number().int().min(1).max(100) })).max(20)
    .refine(rules => new Set(rules.map(r => r.scheme)).size === rules.length, "Enter each scheme once.").default([]),
});
/** Draft a new policy, or a new version of an existing one. One open draft per policy. */
export function draftPolicy(scope: Scope, raw: unknown) {
  const input = draftInput.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    let id = input.policy, kind = input.kind;
    if (id) {
      const { rows: [p] } = await client.query<{ kind: PolicyKind }>("SELECT kind FROM policy WHERE institution_id=$1 AND id=$2", [scope.institution, id]);
      if (!p) throw unavailable();
      kind = p.kind;
    } else {
      if (!input.kind || !input.title || !input.audience) throw new WorkflowError("Enter a title, type and audience.");
      id = (await client.query<{ id: string }>("INSERT INTO policy (institution_id,kind,title,audience,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
        [scope.institution, input.kind, input.title, input.audience, scope.account])).rows[0].id;
    }
    if (kind === "attendance" && !input.threshold) throw new WorkflowError("An attendance policy needs its minimum percentage.");
    if (kind !== "attendance" && input.schemes.length) throw new WorkflowError("Only an attendance policy has scheme minimums.");
    try {
      const { rows: [v] } = await client.query<{ version: number }>(`INSERT INTO policy_version (institution_id,policy_id,version,body,attendance_threshold,drafted_by)
        SELECT $1,$2,coalesce(max(version),0)+1,$3,$4,$5 FROM policy_version WHERE institution_id=$1 AND policy_id=$2 RETURNING version`,
      [scope.institution, id, input.body, kind === "attendance" ? input.threshold : null, scope.account]);
      for (const rule of input.schemes) {
        // SA-007: the composite foreign key rejects a scheme from another institution.
        await client.query("INSERT INTO policy_scheme_threshold (institution_id,policy_id,version,scheme_id,threshold) VALUES ($1,$2,$3,$4,$5)",
          [scope.institution, id, v.version, rule.scheme, rule.threshold]);
      }
      await audit(client, scope, id!, "policy.drafted", v.version);
      return { policy: id!, version: v.version };
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This policy already has a draft awaiting a decision.");
      if ((error as { code?: string }).code === "23503") throw new WorkflowError("Choose a scheme of this institution.");
      throw error;
    }
  });
}

const decideInput = z.object({ policy: z.uuid(), version: z.coerce.number().int().min(1), decision: z.enum(["approve", "reject"]), reason: z.string().trim().min(1).max(500) });
/** The principal decides; AD-016: so may a department head or faculty member holding a live policy-decision rule from the
 * principal, for versions they did not draft, and the decision records the rule. */
export function decidePolicy(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  if (scope.role !== "principal" && scope.role !== "hod" && scope.role !== "faculty") throw onlyFor("principal", "hod", "faculty");
  return transaction(async client => {
    let rule: string | null = null;
    if (scope.role === "principal") {
      const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL FOR SHARE",
        [scope.institution, scope.account]);
      if (!rowCount) throw unavailable();
    } else if (!(rule = await ruleFor(client, scope, "policy"))) throw unavailable();
    const { rowCount: changed } = await client.query(`UPDATE policy_version SET state=$4,decided_by=$5,decided_at=clock_timestamp(),decision_reason=$6
      WHERE institution_id=$1 AND policy_id=$2 AND version=$3 AND state='draft' AND ($7::boolean OR drafted_by<>$5)`,
    [scope.institution, input.policy, input.version, input.decision === "approve" ? "approved" : "rejected", scope.account, input.reason, rule === null]);
    if (!changed) throw new WorkflowError("This version is not awaiting a decision.");
    if (rule) await recordDelegatedDecision(client, scope, rule, input.policy, input.version, input.decision === "approve" ? "approved" : "rejected", input.reason);
    await audit(client, scope, input.policy, input.decision === "approve" ? "policy.approved" : "policy.rejected", input.version);
  });
}

/** SQL ($1 institution): the student attendance policy version in force, as attendanceEligibility picks it. */
export const attendancePolicyInForce = `SELECT * FROM (SELECT DISTINCT ON (p.id) p.id,p.title,v.version,v.attendance_threshold AS threshold,v.decided_at
    FROM policy p JOIN policy_version v ON (v.institution_id,v.policy_id)=(p.institution_id,p.id) AND v.state='approved'
    WHERE p.institution_id=$1 AND p.audience IN ('everyone','students') ORDER BY p.id,v.version DESC) x
  WHERE x.threshold IS NOT NULL AND EXISTS (SELECT 1 FROM policy k WHERE k.institution_id=$1 AND k.id=x.id AND k.kind='attendance')
  ORDER BY x.decided_at DESC,x.id LIMIT 1`;

/** SA-007: each course's record-based attendance against the latest approved attendance policy, citing its version and,
 * where the version sets one, the minimum for the course's scheme. */
export async function attendanceEligibility(scope: Scope) {
  if (scope.role !== "student") return null;
  // The policy in force is the most recently approved one; DH-009 and LE-018 use the same rule (attendancePolicyInForce).
  const policy = (await publishedPolicies(scope)).filter(p => p.kind === "attendance" && p.attendance_threshold !== null)
    .sort((a, b) => b.approved_at.getTime() - a.approved_at.getTime() || a.id.localeCompare(b.id))[0];
  if (!policy) return null;
  // SA-006 / SA-007: absences inside an HOD-approved exception are left out of the classes counted for eligibility.
  const [summary, excused] = await Promise.all([attendanceSummary(scope), excusedAbsences(scope)]);
  const schemes = new Map((await db.query<{ offering_id: string; scheme_id: string; scheme: string }>(`SELECT o.id AS offering_id,sc.id AS scheme_id,sc.name AS scheme
    FROM offering o JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(t.institution_id,t.scheme_id)
    WHERE o.institution_id=$1 AND o.id=ANY($2::uuid[])`, [scope.institution, summary.map(r => r.offering_id)])).rows.map(r => [r.offering_id, r]));
  const rows = summary.map(row => {
    const ex = excused.get(row.offering_id) ?? 0;
    const percent = attendancePercentage(row.present, row.recorded - ex);
    const scheme = schemes.get(row.offering_id);
    const rule = policy.scheme_rules.find(r => r.scheme_id === scheme?.scheme_id);
    const threshold = rule?.threshold ?? policy.attendance_threshold!;
    return { offering_id: row.offering_id, course: row.course, term: row.term, present: row.present, recorded: row.recorded, excused: ex, percent,
      threshold, scheme: scheme?.scheme ?? null, scheme_rule: Boolean(rule),
      // Unchanged on purpose: this page has always compared the figure rounded to one decimal, so 84.95% to 84.99% counts as 85 here,
      // while exam eligibility compares the exact counts. Making them one changes what a student is officially told, so it
      // waits for the founder (docs/operation-nexus-ascension/RELEASE_READINESS.md, decision 3).
      eligible: percent === null ? ex > 0 : Number((100 * row.present / (row.recorded - ex)).toFixed(1)) >= threshold };
  });
  return { policy: { id: policy.id, title: policy.title, version: policy.version, threshold: policy.attendance_threshold!, approved_at: policy.approved_at }, rows };
}
