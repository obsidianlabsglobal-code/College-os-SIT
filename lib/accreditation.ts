import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// DH-024 / LE-017: accreditation evidence cites one existing record. Department heads cite records of their department, the
// office cites any; the principal approves or returns with a reason. Every read re-resolves the cited record, so the page shows
// what it is now, who verified it and whether it is still in an approved state.
// LE-017: evidence now cites a criterion from the approved catalogue (accreditation_criterion): the office proposes, the
// principal approves, returns or retires. An institution-level criterion takes evidence from the office; a department-level
// criterion takes evidence for one department (an HOD for their own, the office for any). Evidence recorded before the
// catalogue keeps its free-text criterion and is shown as not yet catalogued until the office files it.
const unavailable = stale;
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

export type Applicability = "institution" | "department";
export type Criterion = { id: string; framework: string; code: string; title: string; description: string; applicability: Applicability;
  state: "proposed" | "approved" | "returned" | "retired"; proposed_by: string; mine: boolean; decided_by: string | null; decision_reason: string | null;
  retired_by: string | null; retire_reason: string | null };

/** Principal and office: the whole catalogue. HOD: approved and retired entries (those are what evidence can be read under). */
export async function accreditationCriteria(scope: Scope) {
  if (!["principal", "admin", "hod"].includes(scope.role)) return [];
  return (await db.query<Criterion>(`SELECT c.id,c.framework,c.code,c.title,c.description,c.applicability,c.state,pu.name AS proposed_by,c.proposed_by=$2 AS mine,
      du.name AS decided_by,c.decision_reason,ru.name AS retired_by,c.retire_reason
    FROM accreditation_criterion c JOIN "user" pu ON pu.id=c.proposed_by LEFT JOIN "user" du ON du.id=c.decided_by LEFT JOIN "user" ru ON ru.id=c.retired_by
    WHERE c.institution_id=$1 AND ${member} AND ($3 IN ('principal','admin') OR c.state IN ('approved','retired'))
    ORDER BY array_position(ARRAY['proposed','approved','returned','retired'],c.state),lower(c.framework),c.code,c.id LIMIT 300`,
  [scope.institution, scope.account, scope.role])).rows;
}

/** Approved, current criteria the caller may cite evidence against: every one for the office, department-level ones for an HOD. */
export async function citableCriteria(scope: Scope) {
  return (await accreditationCriteria(scope)).filter(c => c.state === "approved" && (scope.role === "admin" || (scope.role === "hod" && c.applicability === "department")));
}

const lockMember = async (client: import("pg").PoolClient, scope: Scope, role: string) => {
  if (scope.role !== role || !(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount) throw unavailable();
};

const proposeInput = z.object({ framework: z.string().trim().min(1).max(80), code: z.string().trim().min(1).max(20), title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(1000), applicability: z.enum(["institution", "department"]) });
/** The office proposes a criterion for the catalogue. */
export function proposeCriterion(scope: Scope, raw: unknown) {
  const input = proposeInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO accreditation_criterion (institution_id,framework,code,title,description,applicability,proposed_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.framework, input.code, input.title, input.description, input.applicability, scope.account]);
      await audit(client, scope, row.id, "accreditation_criterion.proposed");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("That framework already has a current criterion with this code.");
      throw error;
    }
  });
}

const reasonFor = (message: string) => z.preprocess(v => v ?? "", z.string().trim().min(1, { message }).max(500));
const criterionDecision = z.discriminatedUnion("decision", [
  z.object({ criterion: z.uuid(), decision: z.literal("approve"), reason: z.string().trim().max(500).optional().transform(v => v || undefined) }),
  z.object({ criterion: z.uuid(), decision: z.literal("return"), reason: reasonFor("Give a reason for returning the criterion.") }),
  z.object({ criterion: z.uuid(), decision: z.literal("retire"), reason: reasonFor("Give a reason for retiring the criterion.") }),
]);
/** The principal approves or returns a proposed criterion, or retires an approved one; retired criteria take no new evidence. */
export function decideCriterion(scope: Scope, raw: unknown) {
  const input = criterionDecision.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "principal");
    const from = input.decision === "retire" ? "approved" : "proposed";
    const set = input.decision === "retire" ? "state='retired',retired_by=$3,retired_at=clock_timestamp(),retire_reason=$4"
      : `state='${input.decision === "approve" ? "approved" : "returned"}',decided_by=$3,decided_at=clock_timestamp(),decision_reason=$4`;
    const { rowCount } = await client.query(`UPDATE accreditation_criterion SET ${set} WHERE institution_id=$1 AND id=$2 AND state='${from}' AND proposed_by<>$3`,
      [scope.institution, input.criterion, scope.account, input.reason ?? null]);
    if (!rowCount) throw new WorkflowError(input.decision === "retire" ? "Only an approved criterion can be retired." : "This criterion is not awaiting your decision.");
    await audit(client, scope, input.criterion, `accreditation_criterion.${{ approve: "approved", return: "returned", retire: "retired" }[input.decision]}`);
  });
}

export type Evidence = { id: string; criterion: string; criterion_id: string | null; criterion_state: Criterion["state"] | null; claim: string; department: string | null; kind: SourceKind; source: string | null;
  source_valid: boolean; verifier: string | null; verified_at: Date | null; state: "submitted" | "approved" | "returned"; submitted_by: string;
  submitted_at: Date; decided_by: string | null; decided_at: Date | null; decision_reason: string | null; mine: boolean };
/** Principal and office: every item; HOD: their departments' items. Grouped by catalogue criterion on screen (uncatalogued last). */
export async function accreditationEvidence(scope: Scope) {
  if (!["principal", "admin", "hod"].includes(scope.role)) return [];
  return (await db.query<Evidence>(`SELECT e.id,e.criterion,e.criterion_id,c.state AS criterion_state,e.claim,d.name AS department,e.source_kind AS kind,s.title AS source,coalesce(s.valid,false) AS source_valid,
      vu.name AS verifier,s.verified_at,e.state,su.name AS submitted_by,e.submitted_at,du.name AS decided_by,e.decided_at,e.decision_reason,e.submitted_by=$2 AS mine
    FROM accreditation_evidence e LEFT JOIN (${sources}) s ON s.kind=e.source_kind AND s.id=e.source_id
    LEFT JOIN "user" vu ON vu.id=s.verifier JOIN "user" su ON su.id=e.submitted_by LEFT JOIN "user" du ON du.id=e.decided_by
    LEFT JOIN department d ON (d.institution_id,d.id)=(e.institution_id,e.department_id)
    LEFT JOIN accreditation_criterion c ON (c.institution_id,c.id)=(e.institution_id,e.criterion_id)
    WHERE e.institution_id=$1 AND ${member} AND ($3 IN ('principal','admin') OR e.department_id IN (${hodDepartments}))
    ORDER BY (e.criterion_id IS NULL),lower(c.framework),c.code,lower(e.criterion),(e.state='submitted') DESC,e.submitted_at DESC LIMIT 300`, [scope.institution, scope.account, scope.role])).rows;
}

const submitInput = z.object({ criterion: z.uuid({ message: "Choose an approved criterion." }), claim: z.string().trim().min(1).max(1000),
  kind: z.enum(sourceKinds), source: z.uuid() });
export function submitEvidence(scope: Scope, raw: unknown) {
  const input = submitInput.parse(raw);
  if (scope.role !== "hod" && scope.role !== "admin") throw onlyFor("hod", "admin");
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role])).rowCount) throw unavailable();
    const { rows: [source] } = await client.query<{ department_id: string | null }>(`SELECT s.department_id FROM (${sources}) s
      WHERE s.kind=$4 AND s.id=$5 AND s.valid AND ($3='admin' OR s.department_id IN (${hodDepartments}))`,
    [scope.institution, scope.account, scope.role, input.kind, input.source]);
    if (!source) throw new WorkflowError("Choose an approved record you can cite.");
    const criterion = await currentCriterion(client, scope, input.criterion, source.department_id);
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO accreditation_evidence (institution_id,department_id,criterion,claim,source_kind,source_id,submitted_by,criterion_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [scope.institution, source.department_id, criterion.label, input.claim, input.kind, input.source, scope.account, input.criterion]);
      await audit(client, scope, row.id, "accreditation.submitted");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This record is already cited for that criterion.");
      throw error;
    }
  });
}

/**
 * The approved, current criterion `id`, locked for the write, if the caller may cite against it for a record of `department`:
 * institution-level criteria take office evidence only; department-level criteria take a department's record.
 */
async function currentCriterion(client: import("pg").PoolClient, scope: Scope, id: string, department: string | null) {
  const { rows: [row] } = await client.query<{ label: string; applicability: Applicability }>(`SELECT c.framework||' '||c.code||' · '||c.title AS label,c.applicability
    FROM accreditation_criterion c WHERE c.institution_id=$1 AND c.id=$2 AND c.state='approved' FOR SHARE`, [scope.institution, id]);
  if (!row) throw new WorkflowError("Choose an approved criterion.");
  if (row.applicability === "institution" && scope.role !== "admin") throw new WorkflowError("Only the office cites evidence for an institution-level criterion.");
  if (row.applicability === "department" && !department) throw new WorkflowError("A department-level criterion needs a record of one department.");
  return { label: row.label.slice(0, 160) };
}

const fileInput = z.object({ evidence: z.uuid(), criterion: z.uuid() });
/** The office files evidence recorded before the catalogue under an approved criterion that fits it, once. */
export function fileEvidence(scope: Scope, raw: unknown) {
  const input = fileInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    const { rows: [row] } = await client.query<{ department_id: string | null; source_kind: string; source_id: string }>(`SELECT department_id,source_kind,source_id
      FROM accreditation_evidence WHERE institution_id=$1 AND id=$2 AND criterion_id IS NULL FOR UPDATE`, [scope.institution, input.evidence]);
    if (!row) throw new WorkflowError("Only evidence that is not yet catalogued can be filed.");
    await currentCriterion(client, scope, input.criterion, row.department_id);
    try {
      await client.query("UPDATE accreditation_evidence SET criterion_id=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.evidence, input.criterion]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This record is already cited for that criterion.");
      throw error;
    }
    await audit(client, scope, input.evidence, "accreditation.filed");
  });
}

const decideInput = z.object({ evidence: z.uuid(), decision: z.enum(["approve", "return"]), reason: z.string().trim().min(1).max(500) });
/** The principal decides items they did not submit; approval needs the cited record to still be approved. */
export function decideEvidence(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  if (scope.role !== "principal") throw onlyFor("principal");
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ valid: boolean | null; criterion: string | null; catalogued: boolean }>(`SELECT s.valid,c.state AS criterion,
        e.criterion_id IS NOT NULL AS catalogued FROM accreditation_evidence e
      LEFT JOIN (${sources}) s ON s.kind=e.source_kind AND s.id=e.source_id
      LEFT JOIN accreditation_criterion c ON (c.institution_id,c.id)=(e.institution_id,e.criterion_id)
      WHERE e.institution_id=$1 AND e.id=$2 AND e.state='submitted' AND e.submitted_by<>$3 FOR UPDATE OF e`, [scope.institution, input.evidence, scope.account]);
    if (!row) throw new WorkflowError("This evidence is not awaiting your decision.");
    if (input.decision === "approve" && !row.valid) throw new WorkflowError("The cited record is no longer approved; return this evidence instead.");
    if (input.decision === "approve" && !row.catalogued) throw new WorkflowError("File this evidence under an approved criterion before approving it.");
    if (input.decision === "approve" && row.criterion !== "approved") throw new WorkflowError("This criterion has been retired; return this evidence instead.");
    await client.query(`UPDATE accreditation_evidence SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.evidence, input.decision === "approve" ? "approved" : "returned", scope.account, input.reason]);
    await audit(client, scope, input.evidence, `accreditation.${input.decision === "approve" ? "approved" : "returned"}`);
  });
}
