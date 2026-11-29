import { z } from "zod";
import { recordDelegatedDecision, ruleFor } from "./approval-rules";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// AD-015: a teacher or department head requests goods for a department; the office records vendor proposals, compares
// them and sends the request, with a recommendation, to the principal, who authorizes one proposal or declines with a
// reason. NEXUS records the request, the comparison and the human authorization; it places no order and moves no money.
const unavailable = () => new WorkflowError("This action is unavailable.");
const today = `(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date`;
const active = (role: string) => `SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='${role}' AND ended_at IS NULL FOR SHARE`;
/** Departments the actor may request for ($1 institution, $2 account): an HOD's own departments, or those a teacher currently teaches in. */
const ownDepartments = (role: "faculty" | "hod") => role === "hod"
  ? "SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL"
  : `SELECT c.department_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
      AND EXISTS (SELECT 1 FROM membership f WHERE f.institution_id=$1 AND f.account_id=$2 AND f.role='faculty' AND f.ended_at IS NULL)`;
export const MIN_PROPOSALS = 2;

const requestInput = z.object({ department: z.uuid(), item: z.string().trim().min(1).max(160), quantity: z.coerce.number().int().min(1).max(10000),
  purpose: z.string().trim().min(1).max(1000), needed_by: z.iso.date() });
export function requestPurchase(scope: Scope, raw: unknown) {
  const input = requestInput.parse(raw);
  const role = scope.role;
  if (role !== "faculty" && role !== "hod") throw unavailable();
  return transaction(async client => {
    if (!(await client.query(active(role), [scope.institution, scope.account])).rowCount) throw unavailable();
    if (!(await client.query(`SELECT 1 FROM (${ownDepartments(role)}) d WHERE d.department_id=$3`, [scope.institution, scope.account, input.department])).rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO procurement_request (institution_id,department_id,requested_by,item,quantity,purpose,needed_by)
      SELECT $1,$3,$2,$4,$5,$6,$7 WHERE $7::date >= ${today} RETURNING id`,
    [scope.institution, scope.account, input.department, input.item, input.quantity, input.purpose, input.needed_by]);
    if (!row) throw new WorkflowError("Choose a date that has not passed.");
    await audit(client, scope, row.id, "procurement_request.created");
    return row.id;
  });
}

const proposalInput = z.object({ request: z.uuid(), vendor: z.string().trim().min(1).max(160), amount: z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/).refine(v => Number(v) > 0),
  delivery_days: z.coerce.number().int().min(0).max(365), note: z.string().trim().max(500).optional().transform(v => v || null) });
/** The office records a vendor's proposal on an open request. */
export function recordProposal(scope: Scope, raw: unknown) {
  const input = proposalInput.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    if (!(await client.query(active("admin"), [scope.institution, scope.account])).rowCount) throw unavailable();
    if (!(await client.query("SELECT 1 FROM procurement_request WHERE institution_id=$1 AND id=$2 AND state='open' FOR SHARE", [scope.institution, input.request])).rowCount) {
      throw new WorkflowError("Proposals can be added only while the request is open.");
    }
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO procurement_proposal (institution_id,request_id,vendor,amount,delivery_days,note,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.request, input.vendor, input.amount, input.delivery_days, input.note, scope.account]);
    await audit(client, scope, input.request, "procurement_request.proposal_recorded");
    return row.id;
  });
}

const stepInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("withdraw"), request: z.uuid() }),
  z.object({ operation: z.literal("submit"), request: z.uuid(), recommendation: z.string().trim().min(1).max(500) }),
  z.object({ operation: z.literal("authorize"), request: z.uuid(), proposal: z.uuid(), reason: z.string().trim().min(1).max(500) }),
  z.object({ operation: z.literal("decline"), request: z.uuid(), reason: z.string().trim().min(1).max(500) }),
]);
const stepRole = { withdraw: ["faculty", "hod"], submit: ["admin"], authorize: ["principal"], decline: ["principal"] };
const stepFrom = { withdraw: ["open", "submitted"], submit: ["open"], authorize: ["submitted"], decline: ["submitted"] };
/** The requester withdraws; the office sends a compared request to the principal; the principal authorizes one proposal or declines. */
// AD-016: a person holding a live purchase-decision rule from the principal may also authorize or decline, never a request
// of their own or one they sent to the principal, and the decision records the rule.
export function advanceRequest(scope: Scope, raw: unknown) {
  const input = stepInput.parse(raw);
  const delegated = (input.operation === "authorize" || input.operation === "decline") && scope.role !== "principal";
  if (!delegated && !stepRole[input.operation].includes(scope.role)) throw unavailable();
  return transaction(async client => {
    const rule = delegated ? await ruleFor(client, scope, "procurement") : null;
    if (delegated ? !rule : !(await client.query(active(scope.role), [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [request] } = await client.query<{ requested_by: string; state: string; proposals: number; submitted_by: string | null }>(`SELECT requested_by,state,submitted_by,
        (SELECT count(*)::int FROM procurement_proposal p WHERE (p.institution_id,p.request_id)=(r.institution_id,r.id)) AS proposals
      FROM procurement_request r WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, input.request]);
    if (!request || (input.operation === "withdraw" && request.requested_by !== scope.account)) throw unavailable();
    if (rule && (request.requested_by === scope.account || request.submitted_by === scope.account)) throw unavailable();
    if (!stepFrom[input.operation].includes(request.state)) throw new WorkflowError("This request has already moved on. Refresh to see its current state.");
    const set = (sql: string, ...values: unknown[]) => client.query(`UPDATE procurement_request SET ${sql} WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.request, ...values]);
    if (input.operation === "withdraw") await set("state='withdrawn'");
    else if (input.operation === "submit") {
      if (request.proposals < MIN_PROPOSALS) throw new WorkflowError(`Record at least ${MIN_PROPOSALS} proposals to compare before sending.`);
      await set("state='submitted',submitted_by=$3,submitted_at=clock_timestamp(),recommendation=$4", scope.account, input.recommendation);
    } else if (input.operation === "authorize") {
      if (!(await client.query("SELECT 1 FROM procurement_proposal WHERE institution_id=$1 AND request_id=$2 AND id=$3", [scope.institution, input.request, input.proposal])).rowCount) {
        throw new WorkflowError("Choose one of this request's proposals.");
      }
      await set("state='authorized',chosen_proposal=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5", input.proposal, scope.account, input.reason);
    } else await set("state='declined',decided_by=$3,decided_at=clock_timestamp(),decision_reason=$4", scope.account, input.reason);
    if (rule && (input.operation === "authorize" || input.operation === "decline"))
      await recordDelegatedDecision(client, scope, rule, input.request, 0, input.operation === "authorize" ? "authorized" : "declined", input.reason);
    const action = { withdraw: "withdrawn", submit: "submitted", authorize: "authorized", decline: "declined" }[input.operation];
    await audit(client, scope, input.request, `procurement_request.${action}`, undefined, request.requested_by);
  });
}

export type Proposal = { id: string; vendor: string; amount: string; delivery_days: number; note: string | null; lowest: boolean; chosen: boolean };
export type PurchaseRequest = { id: string; department: string; requester: string; mine: boolean; item: string; quantity: number; purpose: string;
  needed_by: string; state: "open" | "submitted" | "authorized" | "declined" | "withdrawn"; recommendation: string | null; submitted_by: string | null;
  decided_by: string | null; decision_reason: string | null; proposals: Proposal[] };

/** Faculty: their own requests. HOD: their own and their departments'. Office: all. Principal: those sent for authorization. */
export async function purchaseRequests(scope: Scope): Promise<PurchaseRequest[]> {
  const visible = {
    faculty: "r.requested_by=$2",
    hod: "(r.requested_by=$2 OR r.department_id IN (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL))",
    admin: "true",
    principal: "r.submitted_at IS NOT NULL AND r.state<>'withdrawn'",
  }[scope.role as string];
  if (!visible) return [];
  return (await db.query<PurchaseRequest>(`SELECT r.id,d.name AS department,u.name AS requester,r.requested_by=$2 AS mine,r.item,r.quantity,r.purpose,
      to_char(r.needed_by,'YYYY-MM-DD') AS needed_by,r.state,r.recommendation,s.name AS submitted_by,x.name AS decided_by,r.decision_reason,
      coalesce((SELECT json_agg(json_build_object('id',p.id,'vendor',p.vendor,'amount',p.amount::text,'delivery_days',p.delivery_days,'note',p.note,
          'lowest',p.amount=(SELECT min(q.amount) FROM procurement_proposal q WHERE (q.institution_id,q.request_id)=(p.institution_id,p.request_id)),'chosen',p.id IS NOT DISTINCT FROM r.chosen_proposal) ORDER BY p.amount,p.recorded_at)
        FROM procurement_proposal p WHERE (p.institution_id,p.request_id)=(r.institution_id,r.id)),'[]') AS proposals
    FROM procurement_request r JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id) JOIN "user" u ON u.id=r.requested_by
    LEFT JOIN "user" s ON s.id=r.submitted_by LEFT JOIN "user" x ON x.id=r.decided_by
    WHERE r.institution_id=$1 AND ${visible}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY array_position(ARRAY['submitted','open','authorized','declined','withdrawn'],r.state),r.needed_by,r.id LIMIT 200`,
  [scope.institution, scope.account, scope.role])).rows;
}

/** Departments the faculty member or HOD may request for. */
export async function requestDepartments(scope: Scope) {
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1 AND d.id IN (${ownDepartments(scope.role)}) ORDER BY d.name`,
    [scope.institution, scope.account])).rows;
}
