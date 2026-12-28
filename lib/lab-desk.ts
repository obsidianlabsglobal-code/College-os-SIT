import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { holdsDuty, holdsLabDuty, myLabs } from "./delegation";
import { inQueue, queueOrder } from "./operations";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// AD-026 / AD-019: lab staff are not a separate membership role. The office lends the bounded "Lab staff" duty for one
// named lab (lib/delegation.ts); while it lasts the holder runs that lab's inventory, maintenance, booking requests and
// equipment loans, and nothing in any other lab. The office places existing equipment in a lab and sees every lab.
// Booking decisions and loans themselves go through lib/operations.ts, which checks the same duty.
const unavailable = () => new WorkflowError("This action is unavailable.");

async function requireLab(client: PoolClient, scope: Scope, lab: string | null) {
  if (!lab || (scope.role !== "admin" && scope.role !== "faculty" && scope.role !== "hod")) throw unavailable();
  const { rows: [{ ok }] } = await client.query<{ ok: boolean }>(`SELECT ${holdsLabDuty("$4::uuid")} AS ok`, [scope.institution, scope.account, scope.role, lab]);
  if (!ok) throw unavailable();
}

export type LabItem = { id: string; name: string; state: "available" | "on loan" | "overdue" | "out of service"; due_on: string | null;
  borrower: string | null; loan_id: string | null; last_condition: string | null };
export type Maintenance = { id: string; equipment: string; kind: "service" | "calibration" | "fault"; note: string; out_of_service: boolean;
  state: "open" | "done"; recorded_by: string; recorded_at: Date; outcome: string | null };
export type LabRequest = { id: string; requester: string; supervisor: string | null; purpose: string; starts_at: Date; ends_at: Date; awaiting_supervisor: boolean };
export type LabView = { id: string; name: string; location: string; items: LabItem[]; maintenance: Maintenance[]; requests: LabRequest[]; staff: string[] };

/** Each lab the caller runs, with its inventory and status, maintenance records and waiting booking requests. */
export async function labDesk(scope: Scope): Promise<LabView[]> {
  if (scope.role !== "admin" && scope.role !== "faculty" && scope.role !== "hod") return [];
  const labs = await myLabs(scope);
  if (!labs.length) return [];
  const ids = labs.map(l => l.id);
  const [items, maintenance, requests, staff] = await Promise.all([
    db.query<LabItem & { lab_id: string }>(`SELECT e.lab_id,r.id,r.name,
        CASE WHEN EXISTS (SELECT 1 FROM lab_maintenance m WHERE m.institution_id=$1 AND m.equipment_id=r.id AND m.state='open' AND m.out_of_service) THEN 'out of service'
          WHEN l.id IS NULL THEN 'available' WHEN l.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN 'overdue' ELSE 'on loan' END AS state,
        to_char(l.due_on,'YYYY-MM-DD') AS due_on,${studentName("$1", "u.id", "u.name")} AS borrower,l.id AS loan_id,
        (SELECT x.condition FROM custody_loan x WHERE (x.institution_id,x.resource_id)=(r.institution_id,r.id) AND x.returned_at IS NOT NULL ORDER BY x.returned_at DESC LIMIT 1) AS last_condition
      FROM lab_equipment e JOIN campus_resource r ON (r.institution_id,r.id)=(e.institution_id,e.equipment_id)
      LEFT JOIN custody_loan l ON (l.institution_id,l.resource_id)=(r.institution_id,r.id) AND l.returned_at IS NULL LEFT JOIN "user" u ON u.id=l.borrower_id
      WHERE e.institution_id=$1 AND e.lab_id=ANY($2::uuid[]) ORDER BY r.name`, [scope.institution, ids]),
    db.query<Maintenance & { lab_id: string }>(`SELECT x.lab_id,x.id,x.equipment,x.kind,x.note,x.out_of_service,x.state,x.recorded_by,x.recorded_at,x.outcome FROM (SELECT m.lab_id,m.id,r.name AS equipment,m.kind,m.note,m.out_of_service,m.state,u.name AS recorded_by,m.recorded_at,m.outcome,
        row_number() OVER (PARTITION BY m.lab_id,m.state ORDER BY m.recorded_at DESC) AS n
      FROM lab_maintenance m JOIN campus_resource r ON (r.institution_id,r.id)=(m.institution_id,m.equipment_id) JOIN "user" u ON u.id=m.recorded_by
      WHERE m.institution_id=$1 AND m.lab_id=ANY($2::uuid[])) x WHERE x.state='open' OR x.n <= 10 ORDER BY (x.state='open') DESC,x.recorded_at DESC`, [scope.institution, ids]),
    db.query<LabRequest & { lab_id: string }>(`SELECT b.resource_id AS lab_id,b.id,${studentName("$1", "ru.id", "ru.name")} AS requester,su.name AS supervisor,b.purpose,lower(b.slot) AS starts_at,upper(b.slot) AS ends_at,
        (b.supervisor_id IS NOT NULL AND b.endorsed_by IS NULL) AS awaiting_supervisor
      FROM facility_booking b JOIN "user" ru ON ru.id=b.requester_id LEFT JOIN "user" su ON su.id=b.supervisor_id
      WHERE b.institution_id=$1 AND b.resource_id=ANY($2::uuid[]) AND b.state='requested' AND b.requester_id<>$3 ORDER BY lower(b.slot) LIMIT 100`,
    [scope.institution, ids, scope.account]),
    db.query<{ lab_id: string; name: string }>(`SELECT d.lab_id,u.name FROM delegation d JOIN "user" u ON u.id=d.delegate_id
      WHERE d.institution_id=$1 AND d.lab_id=ANY($2::uuid[]) AND d.duty='lab' AND d.revoked_at IS NULL AND clock_timestamp() < d.expires_at ORDER BY u.name`,
    [scope.institution, ids]),
  ]);
  const strip = <T extends { lab_id: string }>(row: T) => { const copy: Partial<T> = { ...row }; delete copy.lab_id; return copy as Omit<T, "lab_id">; };
  return labs.map(l => ({ ...l, items: items.rows.filter(r => r.lab_id === l.id).map(strip),
    maintenance: maintenance.rows.filter(r => r.lab_id === l.id).map(strip),
    requests: requests.rows.filter(r => r.lab_id === l.id).map(strip), staff: staff.rows.filter(r => r.lab_id === l.id).map(r => r.name) }));
}

/** The office: every piece of equipment and the lab it sits in, for placing equipment in labs. */
export async function equipmentPlacement(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ id: string; name: string; lab: string | null }>(`SELECT r.id,r.name,l.name AS lab FROM campus_resource r
    LEFT JOIN lab_equipment e ON (e.institution_id,e.equipment_id)=(r.institution_id,r.id) LEFT JOIN campus_resource l ON (l.institution_id,l.id)=(e.institution_id,e.lab_id)
    WHERE r.institution_id=$1 AND r.kind='equipment'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY r.name LIMIT 300`, [scope.institution, scope.account])).rows;
}

/** People a desk may lend to: current members of the college, for the office and anyone holding a library or lab duty. */
export async function deskBorrowers(scope: Scope) {
  const { rows: [{ ok }] } = await db.query<{ ok: boolean }>(`SELECT ${holdsDuty("library")} OR ${holdsDuty("lab")} AS ok`, [scope.institution, scope.account, scope.role]);
  if (!ok) return [];
  return (await db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,${studentName("$1", "u.id", "u.name")} AS name FROM membership m JOIN "user" u ON u.id=m.account_id
    WHERE m.institution_id=$1 AND m.ended_at IS NULL AND u.id<>$2 ORDER BY name LIMIT 1000`, [scope.institution, scope.account])).rows;
}

export type DeskLoan = { id: string; title: string; borrower: string; due_on: string; overdue: boolean };
/** AD-025: open book loans, for the office and the library desk. */
export async function libraryDeskLoans(scope: Scope) {
  return (await db.query<DeskLoan>(`SELECT l.id,b.title,${studentName("$1", "u.id", "u.name")} AS borrower,to_char(l.due_on,'YYYY-MM-DD') AS due_on,
      l.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date AS overdue
    FROM custody_loan l JOIN library_item b ON (b.institution_id,b.id)=(l.institution_id,l.book_id) JOIN "user" u ON u.id=l.borrower_id
    WHERE l.institution_id=$1 AND l.returned_at IS NULL AND l.borrower_id<>$2 AND ${holdsDuty("library")} ORDER BY l.due_on,b.title LIMIT 200`,
  [scope.institution, scope.account, scope.role])).rows;
}

export type OverdueLoan = { id: string; kind: "book" | "equipment"; item: string; borrower: string; due_on: string; days: number; reminded_on: string | null; member: boolean };
/** OP-003 / OP-004: everything overdue that this desk looks after, longest first: books for the library desk, a lab's equipment for
 * its staff, and all of it for the office. `reminded_on` is the last automatic reminder; `member` is false once the borrower left
 * or is suspended, when no reminder can reach them. Never the caller's own loans, which another desk member handles. */
export async function overdueLoans(scope: Scope) {
  return (await db.query<OverdueLoan>(`SELECT l.id,CASE WHEN l.book_id IS NULL THEN 'equipment' ELSE 'book' END AS kind,coalesce(b.title,r.name) AS item,${studentName("$1", "u.id", "u.name")} AS borrower,
      to_char(l.due_on,'YYYY-MM-DD') AS due_on,d.today-l.due_on AS days,library_member_current(l.institution_id,l.borrower_id) AS member,
      (SELECT to_char(max(x.sent_at) AT TIME ZONE d.timezone,'YYYY-MM-DD') FROM loan_reminder x WHERE (x.institution_id,x.loan_id)=(l.institution_id,l.id)) AS reminded_on
    FROM (SELECT i.id,i.timezone,(clock_timestamp() AT TIME ZONE i.timezone)::date AS today FROM institution i WHERE i.id=$1) d
    JOIN custody_loan l ON l.institution_id=d.id AND l.returned_at IS NULL AND l.due_on<d.today AND l.borrower_id<>$2
    JOIN "user" u ON u.id=l.borrower_id
    LEFT JOIN library_item b ON (b.institution_id,b.id)=(l.institution_id,l.book_id) LEFT JOIN campus_resource r ON (r.institution_id,r.id)=(l.institution_id,l.resource_id)
    LEFT JOIN lab_equipment e ON (e.institution_id,e.equipment_id)=(l.institution_id,l.resource_id)
    WHERE CASE WHEN l.book_id IS NOT NULL THEN ${holdsDuty("library")} ELSE ${holdsLabDuty("e.lab_id")} END
    ORDER BY l.due_on,item,l.id LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

export type DeskHold = { id: string; title: string; member: string; position: number; ready_on: string | null };
/** OP-004: the queue for every title, copies ready to hand over first, for the office and the library desk. */
export async function libraryDeskHolds(scope: Scope) {
  return (await db.query<DeskHold>(`SELECT h.id,b.title,${studentName("$1", "u.id", "u.name")} AS member,(row_number() OVER (PARTITION BY h.book_id ORDER BY ${queueOrder("h")}))::int AS position,
      to_char(h.ready_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS ready_on
    FROM library_hold h JOIN library_item b ON (b.institution_id,b.id)=(h.institution_id,h.book_id) JOIN "user" u ON u.id=h.member_id JOIN institution i ON i.id=h.institution_id
    WHERE h.institution_id=$1 AND ${inQueue("h")} AND ${holdsDuty("library")}
    ORDER BY (h.ready_at IS NULL),b.title,position LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

export type CopyOut = { loan: string; title: string; reason: "damaged" | "lost"; since: string };
/** OP-004: copies returned damaged or reported lost, which count as neither on the shelf nor on loan until the desk puts them back. */
export async function copiesOutOfUse(scope: Scope) {
  return (await db.query<CopyOut>(`SELECT o.loan_id AS loan,b.title,o.reason,to_char(o.since AT TIME ZONE i.timezone,'YYYY-MM-DD') AS since
    FROM library_copy_out o JOIN library_item b ON (b.institution_id,b.id)=(o.institution_id,o.book_id) JOIN institution i ON i.id=o.institution_id
    WHERE o.institution_id=$1 AND o.restored_at IS NULL AND ${holdsDuty("library")} ORDER BY o.since DESC,b.title LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

const placeInput = z.object({ lab: z.uuid(), equipment: z.uuid() });
/** The office places a piece of equipment in a lab, moving it from any other lab. */
export function placeEquipment(scope: Scope, raw: unknown) {
  const input = placeInput.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    const { rows: [ok] } = await client.query<{ lab: boolean; item: boolean }>(`SELECT
      EXISTS (SELECT 1 FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='room') AS lab,
      EXISTS (SELECT 1 FROM campus_resource WHERE institution_id=$1 AND id=$3 AND kind='equipment') AS item`, [scope.institution, input.lab, input.equipment]);
    if (!ok.lab) throw new WorkflowError("Choose a lab.");
    if (!ok.item) throw new WorkflowError("Choose a piece of equipment.");
    const { rows: [was] } = await client.query<{ lab_id: string }>("DELETE FROM lab_equipment WHERE institution_id=$1 AND equipment_id=$2 RETURNING lab_id",
      [scope.institution, input.equipment]);
    if (was?.lab_id === input.lab) throw new WorkflowError("This equipment is already in that lab.");
    await client.query("INSERT INTO lab_equipment (institution_id,equipment_id,lab_id,assigned_by) VALUES ($1,$2,$3,$4)",
      [scope.institution, input.equipment, input.lab, scope.account]);
    await audit(client, scope, input.equipment, "lab.equipment_placed");
  });
}

const itemInput = z.object({ lab: z.uuid(), name: z.string().trim().min(2).max(120) });
/** Lab staff (or the office) add a new item to a lab's inventory. */
export function addLabItem(scope: Scope, raw: unknown) {
  const input = itemInput.parse(raw);
  return transaction(async client => {
    await requireLab(client, scope, input.lab);
    const { rows: [lab] } = await client.query<{ name: string }>("SELECT name FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='room'", [scope.institution, input.lab]);
    if (!lab) throw unavailable();
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO campus_resource (institution_id,name,kind,location) VALUES ($1,$2,'equipment',$3) RETURNING id`,
        [scope.institution, input.name, lab.name]);
      await client.query("INSERT INTO lab_equipment (institution_id,equipment_id,lab_id,assigned_by) VALUES ($1,$2,$3,$4)", [scope.institution, row.id, input.lab, scope.account]);
      await audit(client, scope, row.id, "lab.item_added");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This lab already has an item with that name.");
      throw error;
    }
  });
}

const maintenanceInput = z.object({ equipment: z.uuid(), kind: z.enum(["service", "calibration", "fault"]), note: z.string().trim().min(1).max(500),
  out_of_service: z.boolean().default(false) });
/** Record a service, calibration or fault for an item in the caller's lab; an out-of-service record stops new loans. */
export function recordMaintenance(scope: Scope, raw: unknown) {
  const input = maintenanceInput.parse(raw);
  return transaction(async client => {
    const { rows: [placed] } = await client.query<{ lab_id: string }>("SELECT lab_id FROM lab_equipment WHERE institution_id=$1 AND equipment_id=$2",
      [scope.institution, input.equipment]);
    await requireLab(client, scope, placed?.lab_id ?? null);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO lab_maintenance (institution_id,lab_id,equipment_id,kind,note,out_of_service,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, placed.lab_id, input.equipment, input.kind, input.note, input.out_of_service, scope.account]);
    await audit(client, scope, row.id, `lab.maintenance_${input.kind}`);
    return row.id;
  });
}

const closeInput = z.object({ record: z.uuid(), outcome: z.string().trim().min(1).max(500) });
export function closeMaintenance(scope: Scope, raw: unknown) {
  const input = closeInput.parse(raw);
  return transaction(async client => {
    const { rows: [m] } = await client.query<{ lab_id: string; state: string }>("SELECT lab_id,state FROM lab_maintenance WHERE institution_id=$1 AND id=$2 FOR UPDATE",
      [scope.institution, input.record]);
    await requireLab(client, scope, m?.lab_id ?? null);
    if (m.state !== "open") throw new WorkflowError("This record is already closed.");
    await client.query("UPDATE lab_maintenance SET state='done',closed_by=$3,closed_at=clock_timestamp(),outcome=$4 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.record, scope.account, input.outcome]);
    await audit(client, scope, input.record, "lab.maintenance_closed");
  });
}
