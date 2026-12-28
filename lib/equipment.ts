import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { checkLabInduction } from "./lab-induction";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { once } from "./send-once";
import { stale } from "./workflow-error";

// OP-003: member equipment requests, the supervising teacher's endorsement, the office's decision and the hand-over that opens
// the custody loan (returned and inspected through `returnLoan`). OP-005: the equipment lifecycle (in service, under repair,
// retired, disposed) with reasons and history; disposal needs the principal. The office is the admin role.
const unavailable = stale;
const today = "(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date";
async function lockRole(client: PoolClient, scope: Scope, role: Scope["role"]) {
  if (scope.role !== role || !(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount) throw unavailable();
}
const isMember = (client: PoolClient, institution: string, account: string, role?: string) => client.query(
  "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND ($3::text IS NULL OR role=$3) AND ended_at IS NULL FOR SHARE",
  [institution, account, role ?? null]).then(r => !!r.rowCount);
/** Locks one piece of equipment and returns its lifecycle state. */
async function lockEquipment(client: PoolClient, scope: Scope, item: string, mode: "SHARE" | "UPDATE") {
  const { rows: [row] } = await client.query<{ lifecycle: Lifecycle; name: string }>(
    `SELECT lifecycle,name FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='equipment' FOR ${mode}`, [scope.institution, item]);
  if (!row) throw unavailable();
  return row;
}

/** AD-026: an open out-of-service maintenance record (a fault reported at the lab desk, or a damaged return) stops every loan of
 * the item until it is closed: the lab desk's `issueLoan`, and a request's approval and hand-over below. */
export async function refuseIfBroken(client: PoolClient, institution: string, item: string) {
  const { rowCount } = await client.query("SELECT 1 FROM lab_maintenance WHERE institution_id=$1 AND equipment_id=$2 AND state='open' AND out_of_service",
    [institution, item]);
  if (rowCount) throw new WorkflowError("This item is reported broken and can't be lent until it's repaired.");
}
/** CR-020: equipment placed in a lab that requires a safety induction goes to a student only with a valid induction through the
 * last day of the loan, under the same rule and room lock as a booking of that lab. Staff ask without a supervisor and are not checked. */
async function requireInduction(client: PoolClient, institution: string, item: string, requester: string, supervisor: string | null, from: string, to: string) {
  if (!supervisor) return;
  const { rows: [placed] } = await client.query<{ lab_id: string; span: string }>(`SELECT e.lab_id,tstzrange($3::date::timestamp AT TIME ZONE i.timezone,
      ($4::date+1)::timestamp AT TIME ZONE i.timezone - interval '1 microsecond','[]')::text AS span
    FROM lab_equipment e JOIN institution i ON i.id=e.institution_id WHERE e.institution_id=$1 AND e.equipment_id=$2`, [institution, item, from, to]);
  if (placed) await checkLabInduction(client, institution, placed.lab_id, requester, supervisor, placed.span, "loan");
}

export type Lifecycle = "in_service" | "under_repair" | "retired" | "disposed";
export type RequestableItem = { id: string; name: string; location: string };
/** Equipment in service that any current member may ask for. Never who holds it. */
export async function requestableEquipment(scope: Scope) {
  return (await db.query<RequestableItem>(`SELECT r.id,r.name,r.location FROM campus_resource r
    WHERE r.institution_id=$1 AND r.kind='equipment' AND r.lifecycle='in_service'
      AND NOT EXISTS (SELECT 1 FROM lab_maintenance m WHERE m.institution_id=$1 AND m.equipment_id=r.id AND m.state='open' AND m.out_of_service)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY r.name,r.location`, [scope.institution, scope.account, scope.role])).rows;
}

const requestInput = z.object({ item: z.uuid(), purpose: z.string().trim().min(1).max(300), from: z.iso.date(), to: z.iso.date(),
  supervisor: z.string().max(100).optional() }).refine(v => v.from <= v.to, { message: "The return date must be on or after the start." });
/** OP-003: a current member asks for an item in service for up to 31 days from today; a student names a current teacher. */
export function requestEquipment(scope: Scope, raw: unknown, key?: string) {
  const input = requestInput.parse(raw);
  if (scope.role === "admin" || scope.role === "principal") throw unavailable();
  return transaction(client => once(client, scope, "equipment-request", key, input, async () => {
    await lockRole(client, scope, scope.role);
    const item = await lockEquipment(client, scope, input.item, "SHARE");
    if (item.lifecycle !== "in_service") throw new WorkflowError("This equipment is not in service.");
    const { rows: [dates] } = await client.query<{ future: boolean; short: boolean }>(`SELECT $2::date >= ${today} AS future,$3::date - $2::date <= 30 AS short`,
      [scope.institution, input.from, input.to]);
    if (!dates.future) throw new WorkflowError("Choose dates from today onwards.");
    if (!dates.short) throw new WorkflowError("Ask for 31 days or fewer.");
    let supervisor: string | null = null;
    if (scope.role === "student") {
      if (!input.supervisor || !(await isMember(client, scope.institution, input.supervisor, "faculty"))) throw new WorkflowError("Name a current teacher who will supervise.");
      supervisor = input.supervisor;
    }
    await refuseIfBroken(client, scope.institution, input.item);
    await requireInduction(client, scope.institution, input.item, scope.account, supervisor, input.from, input.to);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO equipment_request (institution_id,resource_id,requester_id,supervisor_id,purpose,from_on,to_on)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.item, scope.account, supervisor, input.purpose, input.from, input.to]);
    await audit(client, scope, row.id, "equipment_request.requested", 1);
    return row.id;
  }));
}

const decision = z.object({ request: z.uuid(), decision: z.enum(["approved", "declined"]), reason: z.string().trim().min(1).max(500) });
/** OP-003: the named supervising teacher endorses a student's request for the office, or declines it, with a reason. */
export function endorseEquipmentRequest(scope: Scope, raw: unknown) {
  const input = decision.parse(raw);
  return transaction(async client => {
    await lockRole(client, scope, "faculty");
    const { rows: [r] } = await client.query<{ revision: number }>(`SELECT revision FROM equipment_request WHERE institution_id=$1 AND id=$2 AND supervisor_id=$3
      AND state='requested' AND endorsed_by IS NULL FOR UPDATE`, [scope.institution, input.request, scope.account]);
    if (!r) throw new WorkflowError("This request is unavailable or already endorsed.");
    if (input.decision === "approved") await client.query(`UPDATE equipment_request SET endorsed_by=$3,endorsed_at=clock_timestamp(),endorse_reason=$4,revision=revision+1
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.request, scope.account, input.reason]);
    else await client.query(`UPDATE equipment_request SET state='declined',decided_by=$3,decided_at=clock_timestamp(),reason=$4,revision=revision+1
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.request, scope.account, input.reason]);
    await audit(client, scope, input.request, input.decision === "approved" ? "equipment_request.endorsed" : "equipment_request.declined_by_supervisor", r.revision + 1);
  });
}

/** OP-003: the office approves a request (item in service, endorsed if a student asked, not overlapping another approved request
 * or an open loan that is not due back in time) or declines it, with a reason. AD-026: the office may also decline a request it
 * already approved but has not handed over (the item broke, or the student's induction lapsed), which releases the dates; the
 * student sees the decision and its reason on their request, as with any other decision. */
export function decideEquipmentRequest(scope: Scope, raw: unknown) {
  const input = decision.parse(raw);
  return transaction(async client => {
    await lockRole(client, scope, "admin");
    const { rows: [r] } = await client.query<{ resource_id: string; requester_id: string; supervisor_id: string | null; from_on: string; to_on: string;
      state: "requested" | "approved"; awaiting: boolean; future: boolean; revision: number }>(
      `SELECT resource_id,requester_id,supervisor_id,to_char(from_on,'YYYY-MM-DD') AS from_on,to_char(to_on,'YYYY-MM-DD') AS to_on,state,
         (supervisor_id IS NOT NULL AND endorsed_by IS NULL) AS awaiting,to_on >= ${today} AS future,revision
       FROM equipment_request WHERE institution_id=$1 AND id=$2 AND state IN ('requested','approved') FOR UPDATE`, [scope.institution, input.request]);
    if (!r || (r.state === "approved" && input.decision === "approved")) throw new WorkflowError("This request is unavailable or already decided.");
    if (input.decision === "approved") {
      if (r.awaiting) throw new WorkflowError("The supervising teacher has not endorsed this request yet.");
      if (!r.future) throw new WorkflowError("The requested dates have passed.");
      const item = await lockEquipment(client, scope, r.resource_id, "SHARE");
      if (item.lifecycle !== "in_service") throw new WorkflowError("This equipment is not in service.");
      await refuseIfBroken(client, scope.institution, r.resource_id);
      if (!(await isMember(client, scope.institution, r.requester_id))) throw new WorkflowError("The person who asked is no longer a current member.");
      await requireInduction(client, scope.institution, r.resource_id, r.requester_id, r.supervisor_id, r.from_on, r.to_on);
      const { rowCount: out } = await client.query(`SELECT 1 FROM custody_loan l JOIN equipment_request q ON q.institution_id=l.institution_id AND q.id=$2
        WHERE l.institution_id=$1 AND l.resource_id=q.resource_id AND l.returned_at IS NULL AND (l.due_on >= q.from_on OR l.due_on < ${today})`,
      [scope.institution, input.request]);
      if (out) throw new WorkflowError("This equipment is out on a loan that is not due back before these dates.");
    }
    try {
      await client.query(`UPDATE equipment_request SET state=$3,decided_by=$4,decided_at=clock_timestamp(),reason=$5,revision=revision+1
        WHERE institution_id=$1 AND id=$2`, [scope.institution, input.request, input.decision, scope.account, input.reason]);
    } catch (error) {
      if ((error as { code?: string }).code === "23P01") throw new WorkflowError("Another approved request already holds this equipment on some of these dates.");
      throw error;
    }
    await audit(client, scope, input.request, r.state === "approved" ? "equipment_request.approval_withdrawn" : `equipment_request.${input.decision}`,
      r.revision + 1, r.requester_id);
  });
}

/** OP-003: on a day within an approved request, the office hands the item over; this opens the custody loan, due on the last day. */
export function handOverEquipment(scope: Scope, raw: unknown) {
  const request = z.uuid().parse(raw);
  return transaction(async client => {
    await lockRole(client, scope, "admin");
    const { rows: [r] } = await client.query<{ resource_id: string; requester_id: string; supervisor_id: string | null; from_on: string; to_on: string;
      in_window: boolean; revision: number }>(
      `SELECT resource_id,requester_id,supervisor_id,to_char(from_on,'YYYY-MM-DD') AS from_on,to_char(to_on,'YYYY-MM-DD') AS to_on,
         ${today} BETWEEN from_on AND to_on AS in_window,revision
       FROM equipment_request WHERE institution_id=$1 AND id=$2 AND state='approved' FOR UPDATE`, [scope.institution, request]);
    if (!r) throw new WorkflowError("This request is unavailable or already handed over.");
    if (!r.in_window) throw new WorkflowError("Hand it over on a day within the approved dates.");
    if (!(await isMember(client, scope.institution, r.requester_id))) throw new WorkflowError("The person who asked is no longer a current member.");
    const item = await lockEquipment(client, scope, r.resource_id, "SHARE");
    if (item.lifecycle !== "in_service") throw new WorkflowError("This equipment is not in service.");
    // Faults and inductions can change after approval, so both are checked again at the hand-over. A refusal says how to
    // release the dates the approval still holds.
    try {
      await refuseIfBroken(client, scope.institution, r.resource_id);
      await requireInduction(client, scope.institution, r.resource_id, r.requester_id, r.supervisor_id, r.from_on, r.to_on);
    } catch (error) {
      if (error instanceof WorkflowError) throw new WorkflowError(`${error.message} If it can't be handed over in time, withdraw the approval with a reason to release the dates.`);
      throw error;
    }
    let loan: string;
    try {
      ({ rows: [{ id: loan }] } = await client.query<{ id: string }>(`INSERT INTO custody_loan (institution_id,resource_id,borrower_id,due_on,issued_by)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`, [scope.institution, r.resource_id, r.requester_id, r.to_on, scope.account]));
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This equipment is still out. Record its return first.");
      throw error;
    }
    await client.query("UPDATE equipment_request SET state='issued',loan_id=$3,revision=revision+1 WHERE institution_id=$1 AND id=$2", [scope.institution, request, loan]);
    await audit(client, scope, loan, "loan.issued_equipment", undefined, r.requester_id);
    await audit(client, scope, request, "equipment_request.issued", r.revision + 1, r.requester_id);
    return loan;
  });
}

/** The requester withdraws a request that has not been handed over yet. */
export function cancelEquipmentRequest(scope: Scope, raw: unknown) {
  const request = z.uuid().parse(raw);
  return transaction(async client => {
    await lockRole(client, scope, scope.role);
    const { rows: [r] } = await client.query<{ revision: number }>(`UPDATE equipment_request SET state='cancelled',revision=revision+1
      WHERE institution_id=$1 AND id=$2 AND requester_id=$3 AND state IN ('requested','approved') RETURNING revision`, [scope.institution, request, scope.account]);
    if (!r) throw new WorkflowError("This request can no longer be cancelled.");
    await audit(client, scope, request, "equipment_request.cancelled", r.revision);
  });
}

export type EquipmentRequest = { id: string; item: string; location: string; requester: string; supervisor: string | null; purpose: string; from_on: string; to_on: string;
  state: "requested" | "approved" | "declined" | "cancelled" | "issued" | "returned"; reason: string | null; endorse_reason: string | null; awaiting_supervisor: boolean;
  mine: boolean; supervising: boolean; hand_over_today: boolean; condition: string | null; revision: number };
/** The requester sees their own, a supervising teacher the ones naming them, the office every request. */
export async function equipmentRequests(scope: Scope) {
  return (await db.query<EquipmentRequest>(`SELECT q.id,r.name AS item,r.location,${studentName("$1", "ru.id", "ru.name")} AS requester,su.name AS supervisor,q.purpose,
      to_char(q.from_on,'YYYY-MM-DD') AS from_on,to_char(q.to_on,'YYYY-MM-DD') AS to_on,q.state,q.reason,q.endorse_reason,
      (q.state='requested' AND q.supervisor_id IS NOT NULL AND q.endorsed_by IS NULL) AS awaiting_supervisor,q.requester_id=$2 AS mine,q.supervisor_id=$2 AS supervising,
      (q.state='approved' AND ${today} BETWEEN q.from_on AND q.to_on) AS hand_over_today,l.condition,q.revision
    FROM equipment_request q JOIN campus_resource r ON (r.institution_id,r.id)=(q.institution_id,q.resource_id) JOIN "user" ru ON ru.id=q.requester_id
    LEFT JOIN "user" su ON su.id=q.supervisor_id LEFT JOIN custody_loan l ON (l.institution_id,l.id)=(q.institution_id,q.loan_id)
    WHERE q.institution_id=$1 AND (q.requester_id=$2 OR q.supervisor_id=$2 OR $3='admin')
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND ($3 IN ('admin','faculty') OR q.requester_id=$2) AND ($3<>'faculty' OR q.requester_id=$2 OR q.supervisor_id=$2)
    ORDER BY (q.state IN ('requested','approved','issued')) DESC,q.from_on,q.created_at LIMIT 100`, [scope.institution, scope.account, scope.role])).rows;
}

// OP-005: the office's transitions, and the principal's decision on disposal.
const office: Record<Lifecycle, Lifecycle[]> = { in_service: ["under_repair", "retired"], under_repair: ["in_service", "retired"], retired: ["in_service", "disposed"], disposed: [] };
const changeInput = z.object({ item: z.uuid(), to: z.enum(["in_service", "under_repair", "retired", "disposed"]), reason: z.string().trim().min(1).max(500) });
/** The office records a lifecycle change with a reason. Retiring needs the item back and no reservation ahead; disposal of a
 * retired item becomes a proposal for the principal. */
export function changeLifecycle(scope: Scope, raw: unknown) {
  const input = changeInput.parse(raw);
  return transaction(async client => {
    await lockRole(client, scope, "admin");
    const item = await lockEquipment(client, scope, input.item, "UPDATE");
    if (!office[item.lifecycle].includes(input.to)) throw new WorkflowError("That change is not available for this equipment now.");
    if (input.to === "retired" || input.to === "under_repair") {
      const { rowCount: out } = await client.query("SELECT 1 FROM custody_loan WHERE institution_id=$1 AND resource_id=$2 AND returned_at IS NULL", [scope.institution, input.item]);
      if (out) throw new WorkflowError("This equipment is out on loan. Record its return first.");
    }
    if (input.to === "retired") {
      const { rowCount: ahead } = await client.query(`SELECT 1 FROM equipment_request WHERE institution_id=$1 AND resource_id=$2 AND state='approved'`, [scope.institution, input.item]);
      if (ahead) throw new WorkflowError("An approved request still holds this equipment. Decline or cancel it first.");
    }
    if (input.to === "disposed") {
      try {
        const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO equipment_lifecycle_change (institution_id,resource_id,from_state,to_state,reason,requested_by,state)
          VALUES ($1,$2,'retired','disposed',$3,$4,'proposed') RETURNING id`, [scope.institution, input.item, input.reason, scope.account]);
        await audit(client, scope, input.item, "equipment.disposal_proposed");
        return row.id;
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError("Disposal is already waiting for the principal.");
        throw error;
      }
    }
    const { rowCount: pending } = await client.query("SELECT 1 FROM equipment_lifecycle_change WHERE institution_id=$1 AND resource_id=$2 AND state='proposed'", [scope.institution, input.item]);
    if (pending) throw new WorkflowError("Disposal is waiting for the principal. Wait for the decision first.");
    await client.query("UPDATE campus_resource SET lifecycle=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.item, input.to]);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO equipment_lifecycle_change (institution_id,resource_id,from_state,to_state,reason,requested_by)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.item, item.lifecycle, input.to, input.reason, scope.account]);
    await audit(client, scope, input.item, `equipment.${input.to}`);
    return row.id;
  });
}

/** OP-005: the principal approves or declines a disposal the office proposed; approval marks the item disposed for good. */
export function decideDisposal(scope: Scope, raw: unknown) {
  const input = z.object({ change: z.uuid(), decision: z.enum(["approved", "declined"]), reason: z.string().trim().min(1).max(500) }).parse(raw);
  return transaction(async client => {
    await lockRole(client, scope, "principal");
    const { rows: [c] } = await client.query<{ resource_id: string }>(`SELECT resource_id FROM equipment_lifecycle_change WHERE institution_id=$1 AND id=$2 AND state='proposed'
      AND requested_by<>$3 FOR UPDATE`, [scope.institution, input.change, scope.account]);
    if (!c) throw new WorkflowError("This proposal is unavailable or already decided.");
    const item = await lockEquipment(client, scope, c.resource_id, "UPDATE");
    if (item.lifecycle !== "retired") throw new WorkflowError("Only retired equipment can be disposed of.");
    await client.query(`UPDATE equipment_lifecycle_change SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.change, input.decision, scope.account, input.reason]);
    if (input.decision === "approved") await client.query("UPDATE campus_resource SET lifecycle='disposed' WHERE institution_id=$1 AND id=$2", [scope.institution, c.resource_id]);
    await audit(client, scope, c.resource_id, `equipment.disposal_${input.decision}`);
  });
}

export type LifecycleItem = { id: string; name: string; location: string; lifecycle: Lifecycle; custodian: string | null; due_on: string | null;
  proposal: { id: string; reason: string; proposer: string } | null;
  history: { from_state: Lifecycle; to_state: Lifecycle; reason: string; by: string; at: string; state: string; decision_reason: string | null; decider: string | null }[] };
/** OP-005: every piece of equipment with its lifecycle state, current custodian and change history, for the office and principal. */
export async function equipmentLifecycle(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  return (await db.query<LifecycleItem>(`SELECT r.id,r.name,r.location,r.lifecycle,${studentName("$1", "u.id", "u.name")} AS custodian,to_char(l.due_on,'YYYY-MM-DD') AS due_on,
      (SELECT json_build_object('id',p.id,'reason',p.reason,'proposer',pu.name) FROM equipment_lifecycle_change p JOIN "user" pu ON pu.id=p.requested_by
        WHERE (p.institution_id,p.resource_id)=(r.institution_id,r.id) AND p.state='proposed') AS proposal,
      coalesce((SELECT json_agg(json_build_object('from_state',c.from_state,'to_state',c.to_state,'reason',c.reason,'by',cu.name,'at',c.requested_at,
          'state',c.state,'decision_reason',c.decision_reason,'decider',du.name) ORDER BY c.requested_at,c.id)
        FROM equipment_lifecycle_change c JOIN "user" cu ON cu.id=c.requested_by LEFT JOIN "user" du ON du.id=c.decided_by
        WHERE (c.institution_id,c.resource_id)=(r.institution_id,r.id)),'[]') AS history
    FROM campus_resource r LEFT JOIN custody_loan l ON (l.institution_id,l.resource_id)=(r.institution_id,r.id) AND l.returned_at IS NULL
    LEFT JOIN "user" u ON u.id=l.borrower_id
    WHERE r.institution_id=$1 AND r.kind='equipment'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.role IN ('admin','principal') AND m.ended_at IS NULL)
    ORDER BY (r.lifecycle='disposed'),r.name,r.location`, [scope.institution, scope.account, scope.role])).rows;
}
