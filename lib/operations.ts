import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { holdsDuty, holdsLabDuty } from "./delegation";
import { refuseIfBroken } from "./equipment";
import { deliverPush } from "./push";
import { checkLabInduction } from "./lab-induction";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { once } from "./send-once";
import { onlyFor, stale } from "./workflow-error";

// OP-002 / OP-003 / OP-004 / OP-005 / OP-009 / OP-014: room and lab bookings approved by the office, custody of equipment and
// library copies, and a room-use summary. The office is the admin role.
const unavailable = stale;
const member = (client: PoolClient, scope: Scope, account = scope.account, role: string = scope.role) => client.query(
  "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL", [scope.institution, account, role]).then(r => !!r.rowCount);
async function requireAdmin(client: PoolClient, scope: Scope) {
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account]);
  if (scope.role !== "admin" || !rowCount) throw unavailable();
}
/** AD-019 / AD-025 / AD-026: the office, or a staff member holding the library-desk duty or the duty for this lab. */
async function requireDesk(client: PoolClient, scope: Scope, desk: { library: true } | { lab: string | null }) {
  if (scope.role === "admin") return requireAdmin(client, scope);
  if ("lab" in desk && !desk.lab) throw unavailable();
  const { rows: [{ ok }] } = await client.query<{ ok: boolean }>(`SELECT ${"library" in desk ? holdsDuty("library") : holdsLabDuty("$4::uuid")} AS ok`,
    "library" in desk ? [scope.institution, scope.account, scope.role] : [scope.institution, scope.account, scope.role, desk.lab]);
  if (!ok) throw unavailable();
}
const labOf = (client: PoolClient, scope: Scope, equipment: string) => client.query<{ lab_id: string }>(
  "SELECT lab_id FROM lab_equipment WHERE institution_id=$1 AND equipment_id=$2", [scope.institution, equipment]).then(r => r.rows[0]?.lab_id ?? null);
/** Locks the actor's active membership for the write. */
const activeMember = (client: PoolClient, scope: Scope) => client.query(
  "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account, scope.role]).then(r => !!r.rowCount);
const slotInput = { start: z.iso.datetime({ local: true }), minutes: z.coerce.number().int().min(15).max(600) };
const range = (start: string, minutes: number) => `[${start}+05:30,${new Date(new Date(`${start}+05:30`).getTime() + minutes * 60000).toISOString()})`;

export type Booking = { id: string; room: string; requester: string; supervisor: string | null; purpose: string; starts_at: Date; ends_at: Date; state: string; reason: string | null; mine: boolean;
  supervising: boolean; awaiting_supervisor: boolean; endorse_reason: string | null; revision: number; expected_attendance: number | null; requested_room: string | null };
/** The requester sees their own bookings; the office sees all. Others never see private purposes. */
export async function bookings(scope: Scope) {
  return (await db.query<Booking>(`SELECT b.id,r.name AS room,${studentName("$1", "ru.id", "ru.name")} AS requester,su.name AS supervisor,b.purpose,lower(b.slot) AS starts_at,upper(b.slot) AS ends_at,
      b.state,b.reason,b.requester_id=$2 AS mine,b.supervisor_id=$2 AS supervising,(b.supervisor_id IS NOT NULL AND b.endorsed_by IS NULL) AS awaiting_supervisor,
      b.endorse_reason,b.revision,b.expected_attendance,asked.name AS requested_room
    FROM facility_booking b JOIN campus_resource r ON (r.institution_id,r.id)=(b.institution_id,b.resource_id) JOIN "user" ru ON ru.id=b.requester_id
    LEFT JOIN "user" su ON su.id=b.supervisor_id LEFT JOIN campus_resource asked ON (asked.institution_id,asked.id)=(b.institution_id,b.requested_resource_id)
    WHERE b.institution_id=$1 AND (b.requester_id=$2 OR $3='admin' OR b.supervisor_id=$2)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY (b.state='requested') DESC,lower(b.slot) LIMIT 100`, [scope.institution, scope.account, scope.role])).rows;
}

const bookingInput = z.object({ room: z.uuid(), purpose: z.string().trim().min(1).max(300), supervisor: z.string().max(100).optional(),
  attendance: z.coerce.number().int().min(1).max(5000).optional(), ...slotInput });
/** OP-002: a student must name a current teacher as supervisor; staff book for themselves. */
export function requestBooking(scope: Scope, raw: unknown, key?: string) {
  const input = bookingInput.parse(raw);
  if (scope.role === "principal" || scope.role === "admin") throw unavailable();
  const slot = range(input.start, input.minutes);
  return transaction(client => once(client, scope, "booking-request", key, input, async () => {
    if (!(await member(client, scope))) throw unavailable();
    if (new Date(slot.slice(1, slot.indexOf(","))) <= new Date()) throw new WorkflowError("Choose a future time.");
    if (scope.role === "student") {
      if (!input.supervisor || !(await member(client, scope, input.supervisor, "faculty"))) throw new WorkflowError("Name a current teacher who will supervise.");
    }
    const { rowCount } = await client.query("SELECT 1 FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='room'", [scope.institution, input.room]);
    if (!rowCount) throw new WorkflowError("Choose a room or lab.");
    if (scope.role === "student") await checkLabInduction(client,scope.institution,input.room,scope.account,input.supervisor!,slot);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,supervisor_id,purpose,slot,expected_attendance)
      VALUES ($1,$2,$3,$4,$5,$6::tstzrange,$7) RETURNING id`, [scope.institution, input.room, scope.account, scope.role === "student" ? input.supervisor : null, input.purpose, slot,
      input.attendance ?? null]);
    await audit(client, scope, row.id, "booking.requested");
    return row.id;
  }));
}

// OP-009: the allocation policy for a room request `b` (asked for room `asked`) and a candidate room `r`: the same type as the room
// asked for (where it has one), recorded seats for everyone expected, and free of classes, other approved bookings and confirmed
// events in the slot. A request without an expected number of people needs no seat count.
const policy = {
  seats: "(b.expected_attendance IS NULL OR (r.capacity IS NOT NULL AND r.capacity >= b.expected_attendance))",
  type: "(asked.room_type IS NULL OR r.room_type = asked.room_type)",
  classes: `NOT EXISTS (SELECT 1 FROM class_session s WHERE s.institution_id=b.institution_id AND s.room_id=r.id AND s.state IN ('published','conducted') AND s.slot && b.slot)`,
  events: `NOT EXISTS (SELECT 1 FROM resource_booking e WHERE e.institution_id=b.institution_id AND e.resource_id=r.id AND e.state='confirmed' AND e.slot && b.slot)`,
  bookings: `NOT EXISTS (SELECT 1 FROM facility_booking o WHERE o.institution_id=b.institution_id AND o.resource_id=r.id AND o.state='approved' AND o.id<>b.id AND o.slot && b.slot)`,
};
const fits = Object.values(policy).join(" AND ");
const policyFrom = `FROM facility_booking b JOIN campus_resource asked ON (asked.institution_id,asked.id)=(b.institution_id,b.resource_id)`;

export type RoomOption = { booking: string; id: string; name: string; location: string; capacity: number | null; room_type: string | null; requested: boolean };
/** OP-009: for each waiting request the office can decide, up to six rooms that satisfy the policy, the requested room first, then
 * the smallest that seats everyone. */
export async function allocationOptions(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<RoomOption>(`SELECT b.id AS booking,r.id,r.name,r.location,r.capacity,r.room_type,r.id=b.resource_id AS requested
    ${policyFrom} CROSS JOIN LATERAL (SELECT r.* FROM campus_resource r WHERE r.institution_id=b.institution_id AND r.kind='room' AND ${fits}
      ORDER BY (r.id=b.resource_id) DESC,r.capacity NULLS LAST,r.name,r.id LIMIT 6) r
    WHERE b.institution_id=$1 AND b.state='requested' AND lower(b.slot) > clock_timestamp()
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY b.id,(r.id=b.resource_id) DESC,r.capacity NULLS LAST,r.name`, [scope.institution, scope.account])).rows;
}

/** OP-014 / OP-009: the office approves or declines with a reason. Approval may assign another room; whichever room is approved
 * must satisfy the allocation policy, checked here under the room lock that class publication also takes. */
export function decideBooking(scope: Scope, raw: unknown) {
  const input = z.object({ booking: z.uuid(), decision: z.enum(["approved", "declined"]), reason: z.string().trim().min(1).max(500), room: z.uuid().optional() }).parse(raw);
  return transaction(async client => {
    if (scope.role === "admin") await requireAdmin(client, scope);
    else {
      // AD-026: lab staff decide requests for their own lab only, and never their own request; only the office assigns another room.
      const { rows: [b] } = await client.query<{ resource_id: string; requester_id: string }>(
        "SELECT resource_id,requester_id FROM facility_booking WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, input.booking]);
      if (!b || b.requester_id === scope.account || (input.room && input.room !== b.resource_id)) throw unavailable();
      await requireDesk(client, scope, { lab: b.resource_id });
    }
    await decideOne(client, scope, input);
  });
}

/** One decision inside the caller's transaction, after the caller checked the decider's authority. DH-018 lab allocations
 * use it to decide every waiting occurrence of one request together, so a clash on any date stops the whole decision. */
export async function decideOne(client: PoolClient, scope: Scope, input: { booking: string; decision: "approved" | "declined"; reason: string; room?: string }, on = "") {
  const { rows: [b] } = await client.query<{ state: string; resource_id: string; slot: string; future: boolean; awaiting: boolean; revision: number; requester_id: string; supervisor_id: string | null }>(
    `SELECT state,resource_id,requester_id,supervisor_id,slot::text,lower(slot)>clock_timestamp() AS future,(supervisor_id IS NOT NULL AND endorsed_by IS NULL) AS awaiting,revision
     FROM facility_booking WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, input.booking]);
  if (!b || b.state !== "requested") throw new WorkflowError("This request is unavailable or already decided.");
  const room = input.decision === "approved" ? input.room ?? b.resource_id : b.resource_id;
  if (input.decision === "approved") {
    if (b.awaiting) throw new WorkflowError("The supervising teacher has not endorsed this request yet.");
    if (!b.future) throw new WorkflowError(`This slot has already started${on}.`);
    // Lab induction (codex) is checked for the room actually approved, which OP-009 may change.
    if (b.supervisor_id) await checkLabInduction(client,scope.institution,room,b.requester_id,b.supervisor_id,b.slot);
    // OP-001: the same lock class publication takes, so a class and a booking cannot both claim the room.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`booking:${scope.institution}:${room}`]);
    const { rows: [check] } = await client.query<Record<keyof typeof policy, boolean>>(`SELECT ${Object.entries(policy).map(([name, sql]) => `${sql} AS ${name}`).join(",")}
      ${policyFrom} JOIN campus_resource r ON r.institution_id=b.institution_id AND r.id=$3 AND r.kind='room' WHERE b.institution_id=$1 AND b.id=$2`,
    [scope.institution, input.booking, room]);
    if (!check) throw new WorkflowError("Choose a room or lab of this college.");
    if (!check.classes) throw new WorkflowError(`A class is scheduled in this room at that time${on}.`);
    if (!check.events) throw new WorkflowError(`A confirmed event already holds this room at that time${on}.`);
    if (!check.bookings) throw new WorkflowError(`Another approved booking already holds this room at that time${on}.`);
    if (!check.type) throw new WorkflowError("Choose a room of the same type as the one requested.");
    if (!check.seats) throw new WorkflowError("This room does not have recorded seats for everyone expected.");
  }
  try {
    await client.query(`UPDATE facility_booking SET state=$3,decided_by=$4,reason=$5,revision=revision+1,decided_at=clock_timestamp(),
        requested_resource_id=CASE WHEN $6::uuid<>resource_id THEN resource_id ELSE requested_resource_id END,resource_id=$6
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.booking, input.decision, scope.account, input.reason, room]);
  } catch (error) {
    if ((error as { code?: string }).code === "23P01") throw new WorkflowError(`Another approved booking already holds this room at that time${on}.`);
    throw error;
  }
  await audit(client, scope, input.booking, `booking.${input.decision}`, b.revision + 1);
  if (room !== b.resource_id) await audit(client, scope, input.booking, "booking.room_assigned", b.revision + 1);
}

const roomTypes = ["classroom", "lab", "seminar_hall", "auditorium"] as const;
/** OP-009: the office records a room's seats and type, which the allocation policy uses. */
export function setRoomDetails(scope: Scope, raw: unknown) {
  const input = z.object({ room: z.uuid(), capacity: z.coerce.number().int().min(1).max(5000), type: z.enum(roomTypes) }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const { rowCount } = await client.query("UPDATE campus_resource SET capacity=$3,room_type=$4 WHERE institution_id=$1 AND id=$2 AND kind='room'",
      [scope.institution, input.room, input.capacity, input.type]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, input.room, "room.details_changed");
  });
}

/** OP-014: the named supervising teacher endorses a student's request for the office, or declines it, with a reason. */
export function endorseBooking(scope: Scope, raw: unknown) {
  const input = z.object({ booking: z.uuid(), decision: z.enum(["endorsed", "declined"]), reason: z.string().trim().min(1).max(500) }).parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    if (!(await activeMember(client, scope))) throw unavailable();
    const { rows: [b] } = await client.query<{ revision: number }>(`SELECT revision FROM facility_booking WHERE institution_id=$1 AND id=$2 AND supervisor_id=$3
      AND state='requested' AND endorsed_by IS NULL FOR UPDATE`, [scope.institution, input.booking, scope.account]);
    if (!b) throw new WorkflowError("This request is unavailable or already endorsed.");
    if (input.decision === "endorsed") await client.query(`UPDATE facility_booking SET endorsed_by=$3,endorsed_at=clock_timestamp(),endorse_reason=$4,revision=revision+1
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.booking, scope.account, input.reason]);
    else await client.query("UPDATE facility_booking SET state='declined',decided_by=$3,reason=$4,revision=revision+1,decided_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.booking, scope.account, input.reason]);
    await audit(client, scope, input.booking, input.decision === "endorsed" ? "booking.endorsed" : "booking.declined_by_supervisor", b.revision + 1);
  });
}

export function cancelBooking(scope: Scope, id: unknown) {
  const booking = z.uuid().parse(id);
  return transaction(async client => {
    const { rowCount } = await client.query(`UPDATE facility_booking SET state='cancelled' WHERE institution_id=$1 AND id=$2 AND requester_id=$3
      AND state IN ('requested','approved') AND lower(slot) > clock_timestamp()`, [scope.institution, booking, scope.account]);
    if (!rowCount) throw new WorkflowError("This booking can no longer be cancelled.");
    await audit(client, scope, booking, "booking.cancelled");
  });
}

// OP-004: one rule for who a free copy is for. Someone already told keeps their copy, then the queue goes by who asked first;
// a member who left or is suspended is passed over until they are back (db/999_…_020_library_reminders.sql uses the same order).
export const inQueue = (h: string) => `${h}.ended_at IS NULL AND library_member_current(${h}.institution_id,${h}.member_id)`;
export const queueOrder = (h: string) => `(${h}.ready_at IS NULL),${h}.ready_at,${h}.created_at,${h}.id`;
/** Gives each free copy of a title to the next person waiting and tells them, inside the caller's transaction. Call it after
 * every change that can free a copy, once the title's row is locked or updated. Returns the phone messages to wake after commit. */
export async function tellNextInQueue(client: PoolClient, scope: Scope, book: string): Promise<string[]> {
  const { rows } = await client.query<{ phone_id: string | null }>("SELECT phone_id::text FROM library_hold_ready($1,$2,$3)", [scope.institution, book, scope.account]);
  return rows.flatMap(r => r.phone_id ?? []);
}
/** After commit: wakes the phones just queued. Best effort; the in-app alert is already saved, and a try that failed stays queued. */
export async function wakePhones(ids: string[]) {
  if (!ids.length) return;
  try { await deliverPush({ ids, limit: ids.length }); }
  catch (error) { console.error("Library phone wake-up failed", { code: (error as { code?: string })?.code ?? "unknown" }); }
}
const lockTitle = (client: PoolClient, scope: Scope, book: string) =>
  client.query("SELECT 1 FROM library_item WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, book]);

export type Holding = { id: string; title: string; author: string; copies: number; available: number; out_of_use: number; waiting: number; my_hold: string | null;
  my_hold_ready: boolean; on_loan: boolean };
/** OP-004: every current member can search the holdings. */
export async function holdings(scope: Scope, query = "") {
  return (await db.query<Holding>(`SELECT b.id,b.title,b.author,b.copies,
      library_copies_free(b.institution_id,b.id) AS available,
      (SELECT count(*)::int FROM library_copy_out o WHERE (o.institution_id,o.book_id)=(b.institution_id,b.id) AND o.restored_at IS NULL) AS out_of_use,
      (SELECT count(*)::int FROM library_hold h WHERE (h.institution_id,h.book_id)=(b.institution_id,b.id) AND ${inQueue("h")}) AS waiting,
      mine.id AS my_hold,(mine.ready_at IS NOT NULL) AS my_hold_ready,
      EXISTS (SELECT 1 FROM custody_loan l WHERE (l.institution_id,l.book_id)=(b.institution_id,b.id) AND l.borrower_id=$2 AND l.returned_at IS NULL) AS on_loan
    FROM library_item b LEFT JOIN library_hold mine ON (mine.institution_id,mine.book_id)=(b.institution_id,b.id) AND mine.member_id=$2 AND mine.ended_at IS NULL
    WHERE b.institution_id=$1 AND strpos(lower(b.title||' '||b.author),lower($4))>0
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY b.title LIMIT 50`, [scope.institution, scope.account, scope.role, query.trim().slice(0, 120)])).rows;
}

export function addHolding(scope: Scope, raw: unknown) {
  const input = z.object({ title: z.string().trim().min(1).max(200), author: z.string().trim().min(1).max(160), copies: z.coerce.number().int().min(1).max(500) }).parse(raw);
  return transaction(async client => {
    await requireDesk(client, scope, { library: true });
    const { rows: [row] } = await client.query<{ id: string }>("INSERT INTO library_item (institution_id,title,author,copies,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [scope.institution, input.title, input.author, input.copies, scope.account]);
    await audit(client, scope, row.id, "library.item_added");
    return row.id;
  });
}

const issueInput = z.object({ item: z.uuid(), kind: z.enum(["book", "equipment"]), borrower: z.string().min(1).max(100), due: z.iso.date() });
/** OP-003 / OP-004: the office issues one copy or one piece of equipment to a current member, if one is free. */
export function issueLoan(scope: Scope, raw: unknown) {
  const input = issueInput.parse(raw);
  return transaction(async client => {
    // AD-025 / AD-026: the library desk issues books; lab staff issue their own lab's equipment, never to themselves.
    if (scope.role === "admin") await requireAdmin(client, scope);
    else {
      if (input.borrower === scope.account) throw unavailable();
      await requireDesk(client, scope, input.kind === "book" ? { library: true } : { lab: await labOf(client, scope, input.item) });
    }
    const { rowCount: current } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", [scope.institution, input.borrower]);
    if (!current) throw new WorkflowError("Choose a current member.");
    const { rows: [{ ok }] } = await client.query<{ ok: boolean }>("SELECT $1::date >= (now() AT TIME ZONE 'Asia/Kolkata')::date AS ok", [input.due]);
    if (!ok) throw new WorkflowError("The due date cannot be in the past.");
    if (input.kind === "book") {
      if (!(await lockTitle(client, scope, input.item)).rowCount) throw unavailable();
      const { rows: [{ free }] } = await client.query<{ free: number }>("SELECT library_copies_free($1,$2) AS free", [scope.institution, input.item]);
      if (free < 1) throw new WorkflowError("No copy is available.");
      // OP-004: free copies go to holders in the order they asked; the borrower may take one only if fewer people are ahead.
      const { rows: [{ ahead }] } = await client.query<{ ahead: number }>(`WITH q AS (SELECT h.member_id,(row_number() OVER (ORDER BY ${queueOrder("h")}))::int AS place
          FROM library_hold h WHERE h.institution_id=$1 AND h.book_id=$2 AND ${inQueue("h")})
        SELECT coalesce((SELECT place-1 FROM q WHERE member_id=$3),(SELECT count(*)::int FROM q)) AS ahead`,
      [scope.institution, input.item, input.borrower]);
      if (ahead >= free) throw new WorkflowError("This copy is held for a member who asked earlier.");
    } else {
      const { rows: [item] } = await client.query<{ lifecycle: string }>("SELECT lifecycle FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='equipment' FOR SHARE",
        [scope.institution, input.item]);
      if (!item) throw unavailable();
      // OP-005: only equipment in service is lent. OP-003: dates an approved request holds stay free for it.
      if (item.lifecycle !== "in_service") throw new WorkflowError("This equipment is not in service.");
      const { rowCount: reserved } = await client.query(`SELECT 1 FROM equipment_request q JOIN institution i ON i.id=q.institution_id
        WHERE q.institution_id=$1 AND q.resource_id=$2 AND q.state='approved'
          AND daterange(q.from_on,q.to_on,'[]') && daterange((clock_timestamp() AT TIME ZONE i.timezone)::date,$3::date,'[]')`, [scope.institution, input.item, input.due]);
      if (reserved) throw new WorkflowError("An approved request holds this equipment on some of these dates.");
      await refuseIfBroken(client, scope.institution, input.item);
    }
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO custody_loan (institution_id,book_id,resource_id,borrower_id,due_on,issued_by)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.kind === "book" ? input.item : null, input.kind === "equipment" ? input.item : null,
        input.borrower, input.due, scope.account]);
      await audit(client, scope, row.id, `loan.issued_${input.kind}`, undefined, input.borrower);
      if (input.kind === "book") {
        const { rows: [hold] } = await client.query<{ id: string }>(`UPDATE library_hold SET ended_at=clock_timestamp(),outcome='fulfilled'
          WHERE institution_id=$1 AND book_id=$2 AND member_id=$3 AND ended_at IS NULL RETURNING id`, [scope.institution, input.item, input.borrower]);
        if (hold) await audit(client, scope, hold.id, "library.hold_fulfilled", undefined, input.borrower);
      }
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This equipment is already out.");
      throw error;
    }
  });
}

/** OP-003: the office receives an item back and inspects its condition. AD-026: equipment returned damaged is taken out of
 * service in the same transaction, so nothing lends it again until it is repaired: an item in a lab gets an open out-of-service
 * fault that the lab desk closes (`closeMaintenance`); an item in no lab goes under repair in its lifecycle (OP-005), which the
 * office returns to service (`changeLifecycle`). Equipment reported lost, in a lab or not, is retired in its lifecycle the same
 * way, so it can't be requested or lent; the office returns it to service if it turns up.
 * OP-004: a book back in good condition goes to the next person waiting, who is told in the same transaction. One returned
 * damaged or lost promises nothing: it stays out of the free count until the desk puts it back (`restoreCopy`). */
export async function returnLoan(scope: Scope, raw: unknown) {
  const input = z.object({ loan: z.uuid(), condition: z.enum(["good", "damaged", "lost"]) }).parse(raw);
  const phones = await transaction(async client => {
    if (scope.role === "admin") await requireAdmin(client, scope);
    else {
      const { rows: [loan] } = await client.query<{ resource_id: string | null; borrower_id: string }>(
        "SELECT resource_id,borrower_id FROM custody_loan WHERE institution_id=$1 AND id=$2", [scope.institution, input.loan]);
      if (!loan || loan.borrower_id === scope.account) throw unavailable();
      await requireDesk(client, scope, loan.resource_id ? { lab: await labOf(client, scope, loan.resource_id) } : { library: true });
    }
    // The title is locked before the loan, as when a copy is issued, so returns and cancelled holds at the same moment queue up.
    const { rows: [of] } = await client.query<{ book_id: string | null }>("SELECT book_id FROM custody_loan WHERE institution_id=$1 AND id=$2", [scope.institution, input.loan]);
    if (of?.book_id) await lockTitle(client, scope, of.book_id);
    const { rows: [returned] } = await client.query<{ resource_id: string | null }>(`UPDATE custody_loan SET returned_at=clock_timestamp(),received_by=$3,condition=$4
      WHERE institution_id=$1 AND id=$2 AND returned_at IS NULL RETURNING resource_id`, [scope.institution, input.loan, scope.account, input.condition]);
    if (!returned) throw new WorkflowError("This loan is unavailable or already returned.");
    await audit(client, scope, input.loan, `loan.returned_${input.condition}`);
    if (input.condition !== "good" && returned.resource_id) await takeOutOfService(client, scope, returned.resource_id, input.condition);
    // OP-003: a hand-over from a request closes with the inspected return.
    const { rows: [request] } = await client.query<{ id: string; revision: number }>(`UPDATE equipment_request SET state='returned',revision=revision+1
      WHERE institution_id=$1 AND loan_id=$2 AND state='issued' RETURNING id,revision`, [scope.institution, input.loan]);
    if (request) await audit(client, scope, request.id, `equipment_request.returned_${input.condition}`, request.revision);
    if (!of?.book_id) return [];
    if (input.condition !== "good") await client.query("INSERT INTO library_copy_out (institution_id,loan_id,book_id,reason) VALUES ($1,$2,$3,$4)",
      [scope.institution, input.loan, of.book_id, input.condition]);
    return tellNextInQueue(client, scope, of.book_id);
  });
  await wakePhones(phones);
}

/** OP-004: the library desk puts a repaired or found copy back on the shelf; it goes to the next person waiting. */
export async function restoreCopy(scope: Scope, raw: unknown) {
  const loan = z.uuid().parse(raw);
  const phones = await transaction(async client => {
    await requireDesk(client, scope, { library: true });
    const { rows: [copy] } = await client.query<{ book_id: string }>("SELECT book_id FROM library_copy_out WHERE institution_id=$1 AND loan_id=$2", [scope.institution, loan]);
    if (!copy) throw unavailable();
    await lockTitle(client, scope, copy.book_id);
    const { rowCount } = await client.query(`UPDATE library_copy_out SET restored_at=clock_timestamp(),restored_by=$3
      WHERE institution_id=$1 AND loan_id=$2 AND restored_at IS NULL`, [scope.institution, loan, scope.account]);
    if (!rowCount) throw new WorkflowError("This copy is already back on the shelf.");
    await audit(client, scope, copy.book_id, "library.copy_restored");
    return tellNextInQueue(client, scope, copy.book_id);
  });
  await wakePhones(phones);
}

const damagedNote = "Returned damaged. Inspect and repair before lending it again.";
const lostNote = "Reported lost at its return. Return it to service if it is found.";
async function takeOutOfService(client: PoolClient, scope: Scope, item: string, condition: "damaged" | "lost") {
  const lab = condition === "damaged" ? await labOf(client, scope, item) : null;
  if (lab) {
    const { rows: [fault] } = await client.query<{ id: string }>(`INSERT INTO lab_maintenance (institution_id,lab_id,equipment_id,kind,note,out_of_service,recorded_by)
      SELECT $1,$2,$3,'fault',$4,true,$5 WHERE NOT EXISTS (SELECT 1 FROM lab_maintenance WHERE institution_id=$1 AND equipment_id=$3 AND state='open' AND out_of_service)
      RETURNING id`, [scope.institution, lab, item, damagedNote, scope.account]);
    if (fault) await audit(client, scope, fault.id, "lab.maintenance_fault");
    return;
  }
  const { rows: [r] } = await client.query<{ lifecycle: string }>("SELECT lifecycle FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='equipment' FOR UPDATE",
    [scope.institution, item]);
  const to = condition === "lost" ? "retired" : "under_repair";
  if (!r || !(r.lifecycle === "in_service" || (to === "retired" && r.lifecycle === "under_repair"))) return;
  await client.query("UPDATE campus_resource SET lifecycle=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, item, to]);
  await client.query(`INSERT INTO equipment_lifecycle_change (institution_id,resource_id,from_state,to_state,reason,requested_by)
    VALUES ($1,$2,$3,$4,$5,$6)`, [scope.institution, item, r.lifecycle, to, condition === "lost" ? lostNote : damagedNote, scope.account]);
  await audit(client, scope, item, `equipment.${to}`);
}

/** OP-004: a member asks for the next free copy of a title that has none on the shelf for them. */
export function placeHold(scope: Scope, raw: unknown) {
  const book = z.uuid().parse(raw);
  if (scope.role === "admin") throw unavailable();
  return transaction(async client => {
    if (!(await activeMember(client, scope))) throw unavailable();
    // Lock first, count second: a copy returned meanwhile is on the shelf for the next statement to see.
    await lockTitle(client, scope, book);
    const { rows: [b] } = await client.query<{ free: number; mine: boolean }>(`SELECT library_copies_free(b.institution_id,b.id)
        -(SELECT count(*)::int FROM library_hold h WHERE (h.institution_id,h.book_id)=(b.institution_id,b.id) AND ${inQueue("h")}) AS free,
        EXISTS (SELECT 1 FROM custody_loan l WHERE (l.institution_id,l.book_id)=(b.institution_id,b.id) AND l.borrower_id=$3 AND l.returned_at IS NULL) AS mine
      FROM library_item b WHERE b.institution_id=$1 AND b.id=$2`, [scope.institution, book, scope.account]);
    if (!b) throw unavailable();
    if (b.mine) throw new WorkflowError("You already have this book.");
    if (b.free > 0) throw new WorkflowError("A copy is on the shelf. Ask at the library desk.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>("INSERT INTO library_hold (institution_id,book_id,member_id) VALUES ($1,$2,$3) RETURNING id",
        [scope.institution, book, scope.account]);
      await audit(client, scope, row.id, "library.hold_placed");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("You are already waiting for this title.");
      throw error;
    }
  });
}

/** OP-004: a member leaves the queue. A copy kept for them goes to the next person, who is told in the same transaction. */
export async function cancelHold(scope: Scope, raw: unknown) {
  const hold = z.uuid().parse(raw);
  const phones = await transaction(async client => {
    if (!(await activeMember(client, scope))) throw unavailable();
    const { rows: [of] } = await client.query<{ book_id: string }>("SELECT book_id FROM library_hold WHERE institution_id=$1 AND id=$2 AND member_id=$3",
      [scope.institution, hold, scope.account]);
    if (of) await lockTitle(client, scope, of.book_id);
    const { rowCount } = await client.query(`UPDATE library_hold SET ended_at=clock_timestamp(),outcome='cancelled'
      WHERE institution_id=$1 AND id=$2 AND member_id=$3 AND ended_at IS NULL`, [scope.institution, hold, scope.account]);
    if (!rowCount) throw new WorkflowError("This hold is unavailable or already closed.");
    await audit(client, scope, hold, "library.hold_cancelled");
    return tellNextInQueue(client, scope, of.book_id);
  });
  await wakePhones(phones);
}

/** OP-004: the library desk stops waiting for someone who has not collected the copy kept for them, with a reason they see. They
 * are told in the app and on the phone, and the copy goes to the next person, who is told in the same transaction. */
export async function releaseHold(scope: Scope, raw: unknown) {
  const input = z.object({ hold: z.uuid(), reason: z.string().trim().min(1).max(300) }).parse(raw);
  const phones = await transaction(async client => {
    await requireDesk(client, scope, { library: true });
    const { rows: [of] } = await client.query<{ book_id: string }>("SELECT book_id FROM library_hold WHERE institution_id=$1 AND id=$2", [scope.institution, input.hold]);
    if (!of) throw unavailable();
    await lockTitle(client, scope, of.book_id);
    const { rows: [held] } = await client.query<{ member_id: string }>(`UPDATE library_hold SET ended_at=clock_timestamp(),outcome='cancelled',released_by=$3,release_reason=$4
      WHERE institution_id=$1 AND id=$2 AND ended_at IS NULL AND ready_at IS NOT NULL RETURNING member_id`, [scope.institution, input.hold, scope.account, input.reason]);
    if (!held) throw new WorkflowError("No copy is waiting for this person any more. Refresh the page.");
    // Metadata only in the audit; the reason stays on the hold.
    const { rows: [event] } = await client.query<{ id: string }>(`INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id)
      VALUES ($1,$2,$3,'library.hold_released',$4) RETURNING id::text`, [scope.institution, scope.account, input.hold, held.member_id]);
    await client.query(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
      SELECT $1,$2,$3::bigint,'library_hold',$4,left('Your hold was released: '||b.title||'. The copy is no longer kept for you.',300) FROM library_item b
      WHERE b.institution_id=$1 AND b.id=$5`, [scope.institution, held.member_id, event.id, input.hold, of.book_id]);
    const { rows: told } = await client.query<{ id: string }>(`INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
      SELECT $1,$2,'Your library hold was released',left(b.title||' is no longer kept for you. You can ask for it again.',300),
        '/facilities?institution='||$1||'&role='||m.role||'#my-holds','library_hold'
      FROM library_item b JOIN LATERAL (SELECT role FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL ORDER BY (role='admin'),role LIMIT 1) m ON true
      WHERE b.institution_id=$1 AND b.id=$3 AND EXISTS (SELECT 1 FROM push_subscription p WHERE p.institution_id=$1 AND p.account_id=$2) RETURNING id::text`,
    [scope.institution, held.member_id, of.book_id]);
    return [...told.map(t => t.id), ...await tellNextInQueue(client, scope, of.book_id)];
  });
  await wakePhones(phones);
}

export type ReleasedHold = { id: string; title: string; reason: string; released_on: string };
/** OP-004: the member's own holds the desk released in the last 14 days, until they ask for the title again or borrow it. */
export async function releasedHolds(scope: Scope) {
  return (await db.query<ReleasedHold>(`SELECT h.id,b.title,h.release_reason AS reason,to_char(h.ended_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS released_on
    FROM library_hold h JOIN library_item b ON (b.institution_id,b.id)=(h.institution_id,h.book_id) JOIN institution i ON i.id=h.institution_id
    WHERE h.institution_id=$1 AND h.member_id=$2 AND h.release_reason IS NOT NULL AND h.ended_at>clock_timestamp()-interval '14 days'
      AND NOT EXISTS (SELECT 1 FROM library_hold n WHERE (n.institution_id,n.book_id,n.member_id)=(h.institution_id,h.book_id,h.member_id) AND n.created_at>h.ended_at)
      AND NOT EXISTS (SELECT 1 FROM custody_loan l WHERE (l.institution_id,l.book_id,l.borrower_id)=(h.institution_id,h.book_id,h.member_id) AND l.issued_at>h.ended_at)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY h.ended_at DESC LIMIT 20`, [scope.institution, scope.account, scope.role])).rows;
}

/** OP-004: the borrower renews a book loan once by 14 days, if it is not overdue and nobody else is waiting for the title. */
export function renewLoan(scope: Scope, raw: unknown) {
  const loan = z.uuid().parse(raw);
  return transaction(async client => {
    if (!(await activeMember(client, scope))) throw unavailable();
    const { rows: [l] } = await client.query<{ book_id: string; renewals: number; overdue: boolean }>(`SELECT book_id,renewals,
        due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date AS overdue FROM custody_loan
      WHERE institution_id=$1 AND id=$2 AND borrower_id=$3 AND returned_at IS NULL AND book_id IS NOT NULL FOR UPDATE`, [scope.institution, loan, scope.account]);
    if (!l) throw unavailable();
    if (l.overdue) throw new WorkflowError("This book is overdue. Return it at the library desk.");
    if (l.renewals >= 1) throw new WorkflowError("This loan has already been renewed once.");
    const { rowCount: waiting } = await client.query(`SELECT 1 FROM library_hold h WHERE h.institution_id=$1 AND h.book_id=$2 AND ${inQueue("h")} AND h.member_id<>$3`,
      [scope.institution, l.book_id, scope.account]);
    if (waiting) throw new WorkflowError("Another member is waiting for this title.");
    await client.query("UPDATE custody_loan SET due_on=due_on+14,renewals=renewals+1 WHERE institution_id=$1 AND id=$2", [scope.institution, loan]);
    await audit(client, scope, loan, "loan.renewed");
  });
}

export type Hold = { id: string; title: string; member: string; created_at: Date; position: number; ready_at: Date | null };
/** A member sees their own open holds; the office sees the whole queue in the order copies will be given out. */
export async function holds(scope: Scope) {
  return (await db.query<Hold>(`SELECT id,title,member,created_at,position,ready_at FROM (SELECT h.id,b.title,${studentName("$1", "u.id", "u.name")} AS member,h.created_at,h.member_id,h.ready_at,
      (row_number() OVER (PARTITION BY h.book_id ORDER BY ${queueOrder("h")}))::int AS position
    FROM library_hold h JOIN library_item b ON (b.institution_id,b.id)=(h.institution_id,h.book_id) JOIN "user" u ON u.id=h.member_id
    WHERE h.institution_id=$1 AND ${inQueue("h")}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)) q
    WHERE q.member_id=$2 OR $3='admin' ORDER BY (ready_at IS NULL),title,position LIMIT 100`, [scope.institution, scope.account, scope.role])).rows;
}

export type Loan = { id: string; item: string; kind: "book" | "equipment"; borrower: string; due_on: string; overdue: boolean; returned_at: Date | null; condition: string | null; renewable: boolean };
/** A member sees their own loans; the office sees every open loan and the last 50 returns (OP-005 custody history). */
export async function loans(scope: Scope) {
  return (await db.query<Loan>(`SELECT l.id,coalesce(b.title,r.name) AS item,CASE WHEN l.book_id IS NULL THEN 'equipment' ELSE 'book' END AS kind,${studentName("$1", "u.id", "u.name")} AS borrower,
      to_char(l.due_on,'YYYY-MM-DD') AS due_on,(l.returned_at IS NULL AND l.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date) AS overdue,l.returned_at,l.condition,
      (l.borrower_id=$2 AND l.book_id IS NOT NULL AND l.returned_at IS NULL AND l.renewals=0 AND l.due_on >= (now() AT TIME ZONE 'Asia/Kolkata')::date
        AND NOT EXISTS (SELECT 1 FROM library_hold h WHERE (h.institution_id,h.book_id)=(l.institution_id,l.book_id) AND ${inQueue("h")} AND h.member_id<>$2)) AS renewable
    FROM custody_loan l JOIN "user" u ON u.id=l.borrower_id
    LEFT JOIN library_item b ON (b.institution_id,b.id)=(l.institution_id,l.book_id) LEFT JOIN campus_resource r ON (r.institution_id,r.id)=(l.institution_id,l.resource_id)
    WHERE l.institution_id=$1 AND (l.borrower_id=$2 OR $3='admin')
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY (l.returned_at IS NULL) DESC,l.due_on LIMIT 80`, [scope.institution, scope.account, scope.role])).rows;
}

/** OP-009 / DH-018: hours of published classes and approved bookings per room over the next seven days, for the office and
 * department heads (who plan and request lab time). Only totals are shown, never who booked or why. */
export async function roomUse(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "hod") return [];
  return (await db.query<{ room: string; seats: number | null; room_type: string | null; class_hours: number; booking_hours: number; requested: number }>(`SELECT * FROM (SELECT r.name AS room,
      r.capacity AS seats,r.room_type,
      coalesce(round((SELECT sum(extract(epoch FROM upper(s.slot)-lower(s.slot)))/3600 FROM class_session s WHERE (s.institution_id,s.room_id)=(r.institution_id,r.id)
        AND s.state IN ('published','conducted') AND s.slot && tstzrange(clock_timestamp(),clock_timestamp()+interval '7 days'))::numeric,1),0)::float8 AS class_hours,
      coalesce(round((SELECT sum(extract(epoch FROM upper(b.slot)-lower(b.slot)))/3600 FROM facility_booking b WHERE (b.institution_id,b.resource_id)=(r.institution_id,r.id)
        AND b.state='approved' AND b.slot && tstzrange(clock_timestamp(),clock_timestamp()+interval '7 days'))::numeric,1),0)::float8 AS booking_hours,
      (SELECT count(*)::int FROM facility_booking b WHERE (b.institution_id,b.resource_id)=(r.institution_id,r.id) AND b.state='requested') AS requested
    FROM campus_resource r WHERE r.institution_id=$1 AND r.kind='room'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role IN ('admin','hod') AND m.role=$3 AND m.ended_at IS NULL)
    ) used ORDER BY class_hours+booking_hours DESC,room LIMIT 40`, [scope.institution, scope.account, scope.role])).rows;
}

export async function operationChoices(scope: Scope) {
  const [rooms, equipment, teachers, people] = await Promise.all([
    db.query<{ id: string; name: string }>("SELECT id,name FROM campus_resource WHERE institution_id=$1 AND kind='room' ORDER BY name", [scope.institution]),
    scope.role === "admin" ? db.query<{ id: string; name: string }>("SELECT id,name FROM campus_resource WHERE institution_id=$1 AND kind='equipment' AND lifecycle='in_service' ORDER BY name", [scope.institution]) : { rows: [] },
    db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL ORDER BY u.name`, [scope.institution]),
    scope.role === "admin" ? db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,${studentName("$1", "u.id", "u.name")} AS name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.ended_at IS NULL ORDER BY name`, [scope.institution]) : { rows: [] },
  ]);
  return { rooms: rooms.rows, equipment: equipment.rows, teachers: teachers.rows, people: people.rows };
}

export type EquipmentStatus = { id: string; name: string; location: string; state: "available" | "on loan" | "overdue" | "under repair" | "retired" | "disposed";
  due_on: string | null; last_condition: string | null };
/** DH-019: equipment and whether it is free, on loan or overdue, with its last returned condition. The office also sees who
 * holds it on the loans list; department heads see status only. */
export async function equipmentStatus(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "hod") return [];
  return (await db.query<EquipmentStatus>(`SELECT r.id,r.name,r.location,
      CASE WHEN l.id IS NULL AND r.lifecycle<>'in_service' THEN replace(r.lifecycle,'_',' ') WHEN l.id IS NULL THEN 'available' WHEN l.due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN 'overdue' ELSE 'on loan' END AS state,
      to_char(l.due_on,'YYYY-MM-DD') AS due_on,
      (SELECT x.condition FROM custody_loan x WHERE (x.institution_id,x.resource_id)=(r.institution_id,r.id) AND x.returned_at IS NOT NULL ORDER BY x.returned_at DESC LIMIT 1) AS last_condition
    FROM campus_resource r LEFT JOIN custody_loan l ON (l.institution_id,l.resource_id)=(r.institution_id,r.id) AND l.returned_at IS NULL
    WHERE r.institution_id=$1 AND r.kind='equipment'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.role IN ('admin','hod') AND m.ended_at IS NULL)
    ORDER BY r.name`, [scope.institution, scope.account, scope.role])).rows;
}

/** OP-005: the office records where a piece of equipment now lives, with a reason; the old place stays in the history. */
export function moveEquipment(scope: Scope, raw: unknown) {
  const input = z.object({ item: z.uuid(), location: z.string().trim().min(1).max(120), reason: z.string().trim().min(1).max(300) }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const { rows: [r] } = await client.query<{ location: string; lifecycle: string }>("SELECT location,lifecycle FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='equipment' FOR UPDATE",
      [scope.institution, input.item]);
    if (!r) throw unavailable();
    if (r.lifecycle === "retired" || r.lifecycle === "disposed") throw new WorkflowError("Retired or disposed equipment cannot be moved.");
    if (r.location === input.location) throw new WorkflowError("It is already there.");
    try {
      await client.query("UPDATE campus_resource SET location=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.item, input.location]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("Equipment with this name is already at that location.");
      throw error;
    }
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO equipment_move (institution_id,resource_id,from_location,to_location,reason,moved_by)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.item, r.location, input.location, input.reason, scope.account]);
    await audit(client, scope, input.item, "equipment.moved");
    return row.id;
  });
}

export type EquipmentMove = { id: string; item: string; from_location: string; to_location: string; reason: string; moved_by: string; moved_at: Date };
/** OP-005: the office reads the 30 most recent equipment moves. */
export async function equipmentMoves(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<EquipmentMove>(`SELECT m.id,r.name AS item,m.from_location,m.to_location,m.reason,u.name AS moved_by,m.moved_at
    FROM equipment_move m JOIN campus_resource r ON (r.institution_id,r.id)=(m.institution_id,m.resource_id) JOIN "user" u ON u.id=m.moved_by
    WHERE m.institution_id=$1 AND EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=$1 AND x.account_id=$2 AND x.role='admin' AND x.role=$3 AND x.ended_at IS NULL)
    ORDER BY m.moved_at DESC LIMIT 30`, [scope.institution, scope.account, scope.role])).rows;
}

export type BusyTime = { starts_at: Date; ends_at: Date; kind: "class" | "booked" };
/** SP-012 / OP-002: when a room is taken on a college-local date (published classes and approved bookings), for any current
 * member planning a request. Times only: never who booked it, why, or which class. */
export async function busyTimes(scope: Scope, raw: unknown) {
  const input = z.object({ room: z.uuid(), date: z.iso.date() }).parse(raw);
  return (await db.query<BusyTime>(`WITH day AS (
      SELECT tstzrange(($5::date)::timestamp AT TIME ZONE i.timezone,($5::date+1)::timestamp AT TIME ZONE i.timezone) AS span
      FROM institution i JOIN campus_resource r ON r.institution_id=i.id AND r.id=$4 AND r.kind='room'
      WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL))
    SELECT lower(s.slot) AS starts_at,upper(s.slot) AS ends_at,'class' AS kind FROM class_session s,day
      WHERE s.institution_id=$1 AND s.room_id=$4 AND s.state IN ('published','conducted') AND s.slot && day.span
    UNION ALL
    SELECT lower(b.slot),upper(b.slot),'booked' FROM facility_booking b,day
      WHERE b.institution_id=$1 AND b.resource_id=$4 AND b.state='approved' AND b.slot && day.span
    ORDER BY 1 LIMIT 100`, [scope.institution, scope.account, scope.role, input.room, input.date])).rows;
}

export type BookableRoom = { id: string; name: string; location: string; capacity: number | null };
/** AGCP-007: rooms and labs a current member may request through `requestBooking`, with their location and seats, optionally
 * only those with at least `capacity` seats or one chosen room. Never who booked them or why. */
export async function bookableRooms(scope: Scope, raw: unknown = {}) {
  const input = z.object({ capacity: z.number().int().min(1).max(100000).optional(), room: z.uuid().optional() }).parse(raw);
  return (await db.query<BookableRoom>(`SELECT r.id,r.name,r.location,r.capacity FROM campus_resource r
    WHERE r.institution_id=$1 AND r.kind='room' AND ($4::int IS NULL OR r.capacity >= $4) AND ($5::uuid IS NULL OR r.id=$5)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY r.capacity NULLS LAST,r.name,r.id LIMIT 200`, [scope.institution, scope.account, scope.role, input.capacity ?? null, input.room ?? null])).rows;
}
