import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// LE-013: industry agreements recorded by the office and approved by the principal, with dated responsibilities owned by staff.
// Readers: principal and office (all); an HOD (their department's and institution-wide agreements); anyone holding a responsibility.
const unavailable = () => new WorkflowError("This action is unavailable.");
const staff = ["faculty", "hod", "admin", "principal"];
const readable = `EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=a.institution_id AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
  AND ($3 IN ('principal','admin')
    OR ($3='hod' AND (a.department_id IS NULL OR a.department_id IN (SELECT department_id FROM membership WHERE institution_id=a.institution_id AND account_id=$2 AND role='hod' AND ended_at IS NULL)))
    OR EXISTS (SELECT 1 FROM partnership_responsibility x WHERE (x.institution_id,x.agreement_id)=(a.institution_id,a.id) AND x.owner_id=$2))`;

export type Agreement = { id: string; partner: string; purpose: string; department: string | null; starts_on: string; ends_on: string; active: boolean;
  state: "proposed" | "approved" | "returned"; recorded_by: string; decided_by: string | null; decision_reason: string | null; mine: boolean;
  responsibilities: { id: string; task: string; owner: string; mine: boolean; due_on: string; done: boolean; overdue: boolean }[] };

export async function agreements(scope: Scope) {
  if (!staff.includes(scope.role)) return [];
  return (await db.query<Agreement>(`SELECT a.id,a.partner,a.purpose,d.name AS department,to_char(a.starts_on,'YYYY-MM-DD') AS starts_on,to_char(a.ends_on,'YYYY-MM-DD') AS ends_on,
      (clock_timestamp() AT TIME ZONE i.timezone)::date BETWEEN a.starts_on AND a.ends_on AS active,a.state,ru.name AS recorded_by,du.name AS decided_by,a.decision_reason,
      a.recorded_by=$2 AS mine,
      coalesce((SELECT json_agg(json_build_object('id',x.id,'task',x.task,'owner',ou.name,'mine',x.owner_id=$2,'due_on',to_char(x.due_on,'YYYY-MM-DD'),'done',x.done_at IS NOT NULL,
          'overdue',x.done_at IS NULL AND x.due_on < (clock_timestamp() AT TIME ZONE i.timezone)::date) ORDER BY x.due_on,x.id)
        FROM partnership_responsibility x JOIN "user" ou ON ou.id=x.owner_id WHERE (x.institution_id,x.agreement_id)=(a.institution_id,a.id)),'[]') AS responsibilities
    FROM partnership_agreement a JOIN institution i ON i.id=a.institution_id JOIN "user" ru ON ru.id=a.recorded_by LEFT JOIN "user" du ON du.id=a.decided_by
    LEFT JOIN department d ON (d.institution_id,d.id)=(a.institution_id,a.department_id)
    WHERE a.institution_id=$1 AND ${readable}
      AND ($3 IN ('principal','admin') OR a.state='approved')
    ORDER BY (a.state='proposed') DESC,a.ends_on,a.partner LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

/** For the office's forms: current staff who may hold a responsibility, and the college's departments. */
export async function partnershipChoices(scope: Scope) {
  if (scope.role !== "admin") return { owners: [], departments: [] };
  const office = "EXISTS (SELECT 1 FROM membership o WHERE o.institution_id=$1 AND o.account_id=$2 AND o.role='admin' AND o.ended_at IS NULL)";
  const [owners, departments] = await Promise.all([
    db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role=ANY($3) AND m.ended_at IS NULL AND ${office} ORDER BY u.name`, [scope.institution, scope.account, staff]),
    db.query<{ id: string; name: string }>(`SELECT id,name FROM department WHERE institution_id=$1 AND ${office} ORDER BY name`, [scope.institution, scope.account]),
  ]);
  return { owners: owners.rows, departments: departments.rows };
}

async function lockMember(client: PoolClient, scope: Scope, role: string) {
  if (scope.role !== role || !(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount) throw unavailable();
}

const recordInput = z.object({ partner: z.string().trim().min(1).max(160), purpose: z.string().trim().min(1).max(1000),
  department: z.uuid().optional(), starts: z.iso.date(), ends: z.iso.date() }).refine(v => v.starts <= v.ends, { message: "The agreement must end on or after its start." });
export function recordAgreement(scope: Scope, raw: unknown) {
  const input = recordInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO partnership_agreement (institution_id,partner,purpose,department_id,starts_on,ends_on,recorded_by)
      SELECT $1,$2,$3,$4,$5,$6,$7 WHERE $4::uuid IS NULL OR EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=$4) RETURNING id`,
    [scope.institution, input.partner, input.purpose, input.department ?? null, input.starts, input.ends, scope.account]);
    if (!row) throw new WorkflowError("Choose a department of this college.");
    await audit(client, scope, row.id, "partnership.recorded");
    return row.id;
  });
}

const decideInput = z.object({ agreement: z.uuid(), decision: z.enum(["approve", "return"]), reason: z.string().trim().min(1).max(500) });
export function decideAgreement(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "principal");
    const { rowCount } = await client.query(`UPDATE partnership_agreement SET state=$4,decided_by=$3,decided_at=clock_timestamp(),decision_reason=$5
      WHERE institution_id=$1 AND id=$2 AND state='proposed' AND recorded_by<>$3`,
    [scope.institution, input.agreement, scope.account, input.decision === "approve" ? "approved" : "returned", input.reason]);
    if (!rowCount) throw new WorkflowError("This agreement is not awaiting your decision.");
    await audit(client, scope, input.agreement, `partnership.${input.decision === "approve" ? "approved" : "returned"}`);
  });
}

const assignInput = z.object({ agreement: z.uuid(), task: z.string().trim().min(1).max(300), owner: z.string().min(1).max(100), due: z.iso.date() });
/** The office assigns a responsibility on an approved agreement to a current staff member, due within the agreement's term. */
export function assignResponsibility(scope: Scope, raw: unknown) {
  const input = assignInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    const { rows: [agreement] } = await client.query<{ fits: boolean }>(`SELECT $3::date BETWEEN greatest(a.starts_on,(clock_timestamp() AT TIME ZONE i.timezone)::date) AND a.ends_on AS fits
      FROM partnership_agreement a JOIN institution i ON i.id=a.institution_id WHERE a.institution_id=$1 AND a.id=$2 AND a.state='approved' FOR SHARE OF a`,
    [scope.institution, input.agreement, input.due]);
    if (!agreement) throw new WorkflowError("Responsibilities go on approved agreements only.");
    if (!agreement.fits) throw new WorkflowError("Choose a due date from today within the agreement's term.");
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=ANY($3) AND ended_at IS NULL FOR SHARE",
      [scope.institution, input.owner, staff])).rowCount) throw new WorkflowError("Choose a current staff member.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO partnership_responsibility (institution_id,agreement_id,task,owner_id,due_on,assigned_by)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.agreement, input.task, input.owner, input.due, scope.account]);
    await audit(client, scope, row.id, "partnership.responsibility_assigned", undefined, input.owner);
    return row.id;
  });
}

/** Only the responsible person, while still a current staff member, marks their responsibility done. */
export function completeResponsibility(scope: Scope, raw: unknown) {
  const id = z.uuid().parse(raw);
  return transaction(async client => {
    if (!staff.includes(scope.role)) throw unavailable();
    await lockMember(client, scope, scope.role);
    const { rowCount } = await client.query(`UPDATE partnership_responsibility SET done_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2 AND owner_id=$3 AND done_at IS NULL`, [scope.institution, id, scope.account]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, id, "partnership.responsibility_done");
  });
}
