import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// DH-024 / LE-017: accreditation evidence cites one existing record. Department heads cite records of their department, the
// office cites any; the principal approves or returns with a reason. Every read re-resolves the cited record, so the page shows
// what it is now, who verified it and whether it is still in an approved state.
const unavailable = () => new WorkflowError("This action is unavailable.");
export const sourceKinds = ["course_outcome", "development_record", "research_project", "improvement_action"] as const;
export type SourceKind = typeof sourceKinds[number];

// Records that can be cited ($1 institution): kind, id, department, plain title, whether it is approved now, verifier and date.
const sources = `SELECT 'course_outcome' AS kind,co.id,c.department_id,c.name||' · '||co.code||': '||co.statement AS title,co.state='approved' AS valid,
    co.decided_by AS verifier,NULL::timestamptz AS verified_at
  FROM course_outcome co JOIN course c ON (c.institution_id,c.id)=(co.institution_id,co.course_id) WHERE co.institution_id=$1
  UNION ALL SELECT 'development_record',r.id,r.department_id,u.name||' · '||r.title,r.state='verified',r.decided_by,r.decided_at
  FROM development_record r JOIN "user" u ON u.id=r.faculty_id WHERE r.institution_id=$1
  UNION ALL SELECT 'research_project',p.id,p.department_id,p.title,p.state IN ('approved','completed'),p.decided_by,NULL
  FROM research_project p WHERE p.institution_id=$1
  UNION ALL SELECT 'improvement_action',a.id,a.department_id,a.title,a.state='done',a.owner_id,a.closed_at
  FROM improvement_action a WHERE a.institution_id=$1`;
const hodDepartments = `SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL`;
const member = `EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)`;

export type Citable = { kind: SourceKind; id: string; title: string; department: string | null };
/** Approved records the caller may cite: their department's for an HOD, any for the office. */
export async function citableRecords(scope: Scope) {
  if (scope.role !== "hod" && scope.role !== "admin") return [];
  return (await db.query<Citable>(`SELECT s.kind,s.id,s.title,d.name AS department FROM (${sources}) s
      LEFT JOIN department d ON (d.institution_id,d.id)=($1,s.department_id)
    WHERE s.valid AND ${member} AND ($3='admin' OR s.department_id IN (${hodDepartments}))
    ORDER BY s.kind,s.title LIMIT 300`, [scope.institution, scope.account, scope.role])).rows;
}

export type Evidence = { id: string; criterion: string; claim: string; department: string | null; kind: SourceKind; source: string | null;
  source_valid: boolean; verifier: string | null; verified_at: Date | null; state: "submitted" | "approved" | "returned"; submitted_by: string;
  submitted_at: Date; decided_by: string | null; decided_at: Date | null; decision_reason: string | null; mine: boolean };
/** Principal and office: every item; HOD: their departments' items. Grouped by criterion on screen. */
export async function accreditationEvidence(scope: Scope) {
  if (!["principal", "admin", "hod"].includes(scope.role)) return [];
  return (await db.query<Evidence>(`SELECT e.id,e.criterion,e.claim,d.name AS department,e.source_kind AS kind,s.title AS source,coalesce(s.valid,false) AS source_valid,
      vu.name AS verifier,s.verified_at,e.state,su.name AS submitted_by,e.submitted_at,du.name AS decided_by,e.decided_at,e.decision_reason,e.submitted_by=$2 AS mine
    FROM accreditation_evidence e LEFT JOIN (${sources}) s ON s.kind=e.source_kind AND s.id=e.source_id
    LEFT JOIN "user" vu ON vu.id=s.verifier JOIN "user" su ON su.id=e.submitted_by LEFT JOIN "user" du ON du.id=e.decided_by
    LEFT JOIN department d ON (d.institution_id,d.id)=(e.institution_id,e.department_id)
    WHERE e.institution_id=$1 AND ${member} AND ($3 IN ('principal','admin') OR e.department_id IN (${hodDepartments}))
    ORDER BY lower(e.criterion),(e.state='submitted') DESC,e.submitted_at DESC LIMIT 300`, [scope.institution, scope.account, scope.role])).rows;
}

const submitInput = z.object({ criterion: z.string().trim().min(1).max(160), claim: z.string().trim().min(1).max(1000),
  kind: z.enum(sourceKinds), source: z.uuid() });
export function submitEvidence(scope: Scope, raw: unknown) {
  const input = submitInput.parse(raw);
  if (scope.role !== "hod" && scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role])).rowCount) throw unavailable();
    const { rows: [source] } = await client.query<{ department_id: string | null }>(`SELECT s.department_id FROM (${sources}) s
      WHERE s.kind=$4 AND s.id=$5 AND s.valid AND ($3='admin' OR s.department_id IN (${hodDepartments}))`,
    [scope.institution, scope.account, scope.role, input.kind, input.source]);
    if (!source) throw new WorkflowError("Choose an approved record you can cite.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO accreditation_evidence (institution_id,department_id,criterion,claim,source_kind,source_id,submitted_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, source.department_id, input.criterion, input.claim, input.kind, input.source, scope.account]);
      await audit(client, scope, row.id, "accreditation.submitted");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This record is already cited for that criterion.");
      throw error;
    }
  });
}

const decideInput = z.object({ evidence: z.uuid(), decision: z.enum(["approve", "return"]), reason: z.string().trim().min(1).max(500) });
/** The principal decides items they did not submit; approval needs the cited record to still be approved. */
export function decideEvidence(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  if (scope.role !== "principal") throw unavailable();
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ valid: boolean | null }>(`SELECT s.valid FROM accreditation_evidence e
      LEFT JOIN (${sources}) s ON s.kind=e.source_kind AND s.id=e.source_id
      WHERE e.institution_id=$1 AND e.id=$2 AND e.state='submitted' AND e.submitted_by<>$3 FOR UPDATE OF e`, [scope.institution, input.evidence, scope.account]);
    if (!row) throw new WorkflowError("This evidence is not awaiting your decision.");
    if (input.decision === "approve" && !row.valid) throw new WorkflowError("The cited record is no longer approved; return this evidence instead.");
    await client.query(`UPDATE accreditation_evidence SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.evidence, input.decision === "approve" ? "approved" : "returned", scope.account, input.reason]);
    await audit(client, scope, input.evidence, `accreditation.${input.decision === "approve" ? "approved" : "returned"}`);
  });
}
