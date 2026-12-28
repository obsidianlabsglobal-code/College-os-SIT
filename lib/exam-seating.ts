import type { PoolClient } from "pg";
import { z } from "zod";
import { lockSchedule } from "./academic-day";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { hasDuty, holdsDuty } from "./delegation";
import { countNeighbours, layoutSeats, type LayoutPaper, type LayoutRoom, type SeatRef } from "./exam-seating-layout";
import { ownSeat } from "./exam-room";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { notSuspendedSql } from "./suspension-sql";

// AD-029 / AD-009 / SA-015 / SA-016 / LE-008: seating plans. The exam cell joins published sittings of one time slot into a plan,
// adds rooms and invigilators, and NEXUS works out who sits where (lib/exam-seating-layout.ts). Somebody who did not work
// on it publishes it; everything is checked again inside that transaction. A published plan is never edited in place:
// a changed copy replaces it when published, except that students who joined or left can be brought up to date. A student sees
// only their own seat, an invigilator only their own room, and nothing is published automatically.
type Querier = Pick<PoolClient, "query">;
const unavailable = () => new WorkflowError("This seating plan is unavailable or has already changed.");
const stale = () => new WorkflowError("This seating plan changed since you opened it. Refresh and look again.");
const MAX_STUDENTS = 3000;

const wasNamed = (names: string[]) => names.length > 5 ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more` : names.join(", ");
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const seatNumber = (perRow: number, s: SeatRef) => (s.row - 1) * perRow + s.seat;
export const seatAt = (perRow: number, n: number): SeatRef => ({ row: Math.ceil(n / perRow), seat: (n - 1) % perRow + 1 });

/** Reads "2-3, 4-1" as row 2 seat 3 and row 4 seat 1. */
export function parseSeats(text: string): SeatRef[] {
  return text.split(/[,;\n]+/).map(part => part.trim()).filter(Boolean).map(part => {
    const match = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(part);
    if (!match) throw new WorkflowError("Write each seat as row-seat, like 2-3 for row 2, seat 3. Put commas between seats.");
    return { row: Number(match[1]), seat: Number(match[2]) };
  });
}

// ---- SQL shared by the page, the checks and publication. $1 is the institution, `p` the plan, `i` its institution. ----

/** Students who should have a seat: current and not suspended, on a sitting that still stands at the plan's time, and not recorded as not eligible. */
const expected = `SELECT r.account_id AS student_id,es.sitting_id,o.course_id FROM exam_seating_sitting es
  JOIN exam_sitting e ON (e.institution_id,e.id)=(es.institution_id,es.sitting_id) AND e.state='published' AND e.slot=es.slot
  JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id)
  JOIN roster r ON (r.institution_id,r.offering_id)=(e.institution_id,e.offering_id) AND r.role='student' AND r.ended_at IS NULL
  JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NULL
  WHERE es.institution_id=$1 AND es.plan_id=$2 AND ${notSuspendedSql("m.institution_id", "m.account_id")}
    AND NOT EXISTS (SELECT 1 FROM exam_registration g WHERE (g.institution_id,g.sitting_id,g.student_id)=(e.institution_id,e.id,r.account_id) AND g.status='not_eligible')`;

const otherPlan = (table: string, column: string, value: string) => `EXISTS (SELECT 1 FROM ${table} x WHERE x.institution_id=$1 AND x.${column}=${value} AND x.live
  AND x.slot && p.slot AND x.plan_id<>p.id AND x.plan_id IS DISTINCT FROM p.replaces_id)`;
const outsideSitting = `e.institution_id=$1 AND e.state='published' AND e.slot && p.slot
  AND NOT EXISTS (SELECT 1 FROM exam_seating_sitting own WHERE own.institution_id=$1 AND own.plan_id=p.id AND own.sitting_id=e.id)`;
/** Why a room cannot hold this plan, or null. */
const roomTaken = (room: string) => `CASE
  WHEN EXISTS (SELECT 1 FROM class_session cs WHERE cs.institution_id=$1 AND cs.room_id=${room} AND cs.state IN ('published','conducted') AND NOT cs.recorded_after AND cs.slot && p.slot)
    THEN 'has a class at this time'
  WHEN EXISTS (SELECT 1 FROM resource_booking b WHERE b.institution_id=$1 AND b.resource_id=${room} AND b.state='confirmed' AND b.slot && p.slot)
    OR EXISTS (SELECT 1 FROM facility_booking b WHERE b.institution_id=$1 AND b.resource_id=${room} AND b.state='approved' AND b.slot && p.slot) THEN 'is booked at this time'
  WHEN EXISTS (SELECT 1 FROM exam_sitting e WHERE e.room_id=${room} AND ${outsideSitting}) THEN 'holds another exam at this time'
  WHEN ${otherPlan("exam_seating_room", "room_id", room)} THEN 'is in another seating plan at this time' END`;
/** Why a person cannot invigilate this plan, or null. A class whose real teacher has no account yet does not make its stand-in busy. */
const personTaken = (person: string) => `CASE
  WHEN NOT EXISTS (SELECT 1 FROM membership fm WHERE fm.institution_id=$1 AND fm.account_id=${person} AND fm.role='faculty' AND fm.ended_at IS NULL
    AND ${notSuspendedSql("fm.institution_id", "fm.account_id")}) THEN 'is not a current teacher here'
  WHEN EXISTS (SELECT 1 FROM class_session cs WHERE cs.institution_id=$1 AND cs.faculty_id=${person} AND cs.teacher_pending IS NULL
    AND cs.state IN ('published','conducted') AND cs.slot && p.slot) THEN 'teaches a class at this time'
  WHEN EXISTS (SELECT 1 FROM class_substitution sb JOIN class_session cs ON (cs.institution_id,cs.id)=(sb.institution_id,sb.session_id)
    WHERE sb.institution_id=$1 AND sb.substitute_id=${person} AND sb.ended_at IS NULL AND cs.state IN ('published','conducted') AND cs.slot && p.slot) THEN 'covers a class at this time'
  WHEN EXISTS (SELECT 1 FROM exam_sitting e WHERE e.invigilator_id=${person} AND ${outsideSitting}) THEN 'looks after another exam at this time'
  WHEN ${otherPlan("exam_seating_invigilator", "account_id", person)} THEN 'is in another seating plan at this time'
  WHEN EXISTS (SELECT 1 FROM staff_leave l WHERE l.institution_id=$1 AND l.account_id=${person} AND l.state='approved'
    AND l.starts_on<=(upper(p.slot) AT TIME ZONE i.timezone)::date AND l.ends_on>=(lower(p.slot) AT TIME ZONE i.timezone)::date) THEN 'is on approved leave that day' END`;

type PlanRow = { id: string; state: "draft" | "published" | "withdrawn"; revision: number; replaces_id: string | null; prepared_by: string; upcoming: boolean; over: boolean };
const planColumns = "p.id,p.state,p.revision,p.replaces_id,p.prepared_by,lower(p.slot)>clock_timestamp() AS upcoming,upper(p.slot)<=clock_timestamp() AS over";

async function requireExamCell(client: PoolClient, scope: Scope) {
  if (!(await hasDuty(scope, "exam_cell", client))) throw unavailable();
}
/** The exam cell only, one exam-schedule change at a time, on the revision the person was looking at. */
async function lockPlan(client: PoolClient, scope: Scope, input: { plan: string; revision: number }, state: "draft" | "published" | null = "draft") {
  await requireExamCell(client, scope);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`exam-schedule:${scope.institution}`]);
  const { rows: [plan] } = await client.query<PlanRow>(`SELECT ${planColumns} FROM exam_seating_plan p WHERE p.institution_id=$1 AND p.id=$2 FOR UPDATE`,
    [scope.institution, input.plan]);
  if (!plan) throw unavailable();
  if (plan.revision !== input.revision) throw stale();
  if (state && plan.state !== state) throw unavailable();
  if (state === "draft" && !plan.upcoming) throw new WorkflowError("This exam has started, so its draft can no longer be changed.");
  return plan;
}
async function touch(client: PoolClient, scope: Scope, plan: PlanRow, action: string) {
  await client.query(`UPDATE exam_seating_plan SET revision=revision+1,prepared_by=CASE WHEN state='draft' THEN $3 ELSE prepared_by END WHERE institution_id=$1 AND id=$2`,
    [scope.institution, plan.id, scope.account]);
  await audit(client, scope, plan.id, action, plan.revision + 1);
  return plan.revision + 1;
}

/** Everything that stops publication, or that needs a check once published, from current records. `warn` never stops anything. */
async function problems(client: Querier, institution: string, plan: string): Promise<{ block: string[]; warn: string[] }> {
  const at = [institution, plan], block: string[] = [], warn: string[] = [];
  const sittings = await client.query<{ name: string; state: string; moved: boolean; changed: boolean; invigilator: string; placed: boolean }>(`SELECT c.name||' · '||e.title AS name,e.state,
      e.slot<>es.slot AS moved,es.live AND e.revision<>es.sitting_revision AS changed,u.name AS invigilator,
      EXISTS (SELECT 1 FROM exam_seating_invigilator v WHERE v.institution_id=$1 AND v.plan_id=$2 AND v.account_id=e.invigilator_id) AS placed
    FROM exam_seating_sitting es JOIN exam_sitting e ON (e.institution_id,e.id)=(es.institution_id,es.sitting_id) JOIN "user" u ON u.id=e.invigilator_id
    JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE es.institution_id=$1 AND es.plan_id=$2 ORDER BY name,e.id`, at);
  for (const s of sittings.rows) {
    if (s.state !== "published") block.push(`${s.name} was cancelled.`);
    else if (s.moved) block.push(`${s.name} moved to another time.`);
    else {
      if (s.changed) block.push(`${s.name} was changed (its invigilator or details) after this plan was published.`);
      if (!s.placed) warn.push(`${s.invigilator} is the invigilator of ${s.name} but has no room in this plan.`);
    }
  }
  const people = await client.query<{ issue: string; name: string }>(`WITH due AS (${expected})
    SELECT x.issue,${studentName("$1", "x.student_id")} AS name FROM (
      SELECT 'none' AS issue,d.student_id FROM (SELECT DISTINCT student_id FROM due) d WHERE NOT EXISTS (SELECT 1 FROM exam_seat s WHERE s.institution_id=$1 AND s.plan_id=$2 AND s.student_id=d.student_id)
      UNION ALL SELECT 'left',s.student_id FROM exam_seat s WHERE s.institution_id=$1 AND s.plan_id=$2 AND NOT EXISTS (SELECT 1 FROM due d WHERE (d.student_id,d.sitting_id)=(s.student_id,s.sitting_id))
      UNION ALL SELECT 'twice',student_id FROM due GROUP BY student_id HAVING count(*)>1
      UNION ALL SELECT 'easy',s.student_id FROM exam_seat s JOIN exam_easy_seat z USING (institution_id,student_id)
        JOIN exam_seating_room r USING (institution_id,plan_id,room_id) WHERE s.institution_id=$1 AND s.plan_id=$2 AND NOT ((s.row_no-1)*r.seats_per_row+s.seat_no = ANY(r.easy))) x
    JOIN "user" u ON u.id=x.student_id ORDER BY name,x.student_id`, at);
  const named = (issue: string) => people.rows.filter(r => r.issue === issue).map(r => r.name);
  const [none, left, twice, easy] = ["none", "left", "twice", "easy"].map(named);
  if (none.length) block.push(`${count(none.length, "student has", "students have")} no seat: ${wasNamed(none)}.`);
  if (left.length) block.push(`${count(left.length, "student with a seat is", "students with seats are")} no longer writing these papers: ${wasNamed(left)}.`);
  if (twice.length) block.push(`${count(twice.length, "student is", "students are")} on two papers at this time: ${wasNamed(twice)}.`);
  if (easy.length) block.push(`${count(easy.length, "student needs", "students need")} an easy-to-reach seat and ${easy.length === 1 ? "does" : "do"} not have one: ${wasNamed(easy)}.`);
  const rooms = await client.query<{ name: string; capacity: number | null; students: number; people: number; taken: string | null }>(`SELECT cr.name,cr.capacity,${roomTaken("r.room_id")} AS taken,
      (SELECT count(*)::int FROM exam_seat s WHERE (s.institution_id,s.plan_id,s.room_id)=(r.institution_id,r.plan_id,r.room_id)) AS students,
      (SELECT count(*)::int FROM exam_seating_invigilator v WHERE (v.institution_id,v.plan_id,v.room_id)=(r.institution_id,r.plan_id,r.room_id)) AS people
    FROM exam_seating_room r JOIN exam_seating_plan p ON (p.institution_id,p.id)=(r.institution_id,r.plan_id) JOIN campus_resource cr ON (cr.institution_id,cr.id)=(r.institution_id,r.room_id)
    WHERE r.institution_id=$1 AND r.plan_id=$2 ORDER BY cr.name,cr.id`, at);
  if (!rooms.rows.some(r => r.students)) block.push(rooms.rows.length ? "Nobody has a seat yet. Make the seating first." : "Add at least one room.");
  for (const r of rooms.rows) {
    if (!r.students) { warn.push(`${r.name} is not needed. It is left out when the plan is published.`); continue; }
    if (r.taken) block.push(`${r.name} ${r.taken}.`);
    if (r.capacity !== null && r.students > r.capacity) block.push(`${r.name} is recorded with ${count(r.capacity, "seat", "seats")}, but ${r.students} students sit there.`);
    if (r.capacity === null) warn.push(`${r.name} has no recorded number of seats. Check that the rows and seats are right.`);
    if (!r.people) block.push(`${r.name} has no invigilator.`);
  }
  const staff = await client.query<{ name: string; room: string; taken: string | null; teaches: string | null }>(`SELECT u.name,cr.name AS room,${personTaken("v.account_id")} AS taken,
      (SELECT string_agg(DISTINCT c.name,', ') FROM exam_seat s JOIN exam_sitting e ON (e.institution_id,e.id)=(s.institution_id,s.sitting_id)
         JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
         JOIN offering t ON (t.institution_id,t.course_id)=(c.institution_id,c.id)
         JOIN roster tr ON (tr.institution_id,tr.offering_id)=(t.institution_id,t.id) AND tr.role='faculty' AND tr.ended_at IS NULL AND tr.account_id=v.account_id
       WHERE (s.institution_id,s.plan_id,s.room_id)=(v.institution_id,v.plan_id,v.room_id)) AS teaches
    FROM exam_seating_invigilator v JOIN exam_seating_plan p ON (p.institution_id,p.id)=(v.institution_id,v.plan_id) JOIN institution i ON i.id=p.institution_id
    JOIN "user" u ON u.id=v.account_id JOIN campus_resource cr ON (cr.institution_id,cr.id)=(v.institution_id,v.room_id)
    WHERE v.institution_id=$1 AND v.plan_id=$2 AND EXISTS (SELECT 1 FROM exam_seat s WHERE (s.institution_id,s.plan_id,s.room_id)=(v.institution_id,v.plan_id,v.room_id))
    ORDER BY u.name,u.id`, at);
  const { rowCount: newer } = await client.query(`SELECT 1 FROM exam_seating_plan p JOIN audit_event a ON a.institution_id=p.institution_id AND a.entity_id=p.replaces_id
    AND a.action='exam_seating.invigilators_changed' AND a.occurred_at>p.created_at WHERE p.institution_id=$1 AND p.id=$2 AND p.state='draft' LIMIT 1`, at);
  if (newer) warn.push("The invigilators of the published plan changed after this copy was made. Check them in this copy too.");
  for (const s of staff.rows) {
    if (s.taken) block.push(`${s.name} (${s.room}) ${s.taken}.`);
    if (s.teaches) warn.push(`${s.name} teaches ${s.teaches}, which is written in ${s.room}.`);
  }
  return { block, warn };
}

// ---- Preparing a plan ----

const sittingIds = z.array(z.uuid()).min(1, "Choose at least one exam.").max(60);
/** Published, upcoming sittings of one time slot that no other plan holds. */
async function takeSittings(client: PoolClient, institution: string, ids: string[], self: string | null, replaces: string | null) {
  const wanted = [...new Set(ids)];
  const { rows } = await client.query<{ id: string; slot: string; ok: boolean; held: boolean }>(`SELECT e.id,e.slot::text,e.state='published' AND lower(e.slot)>clock_timestamp() AS ok,
      EXISTS (SELECT 1 FROM exam_seating_sitting x JOIN exam_seating_plan q ON (q.institution_id,q.id)=(x.institution_id,x.plan_id) AND q.state<>'withdrawn'
        WHERE x.institution_id=e.institution_id AND x.sitting_id=e.id AND x.plan_id IS DISTINCT FROM $3 AND x.plan_id IS DISTINCT FROM $4) AS held
    FROM exam_sitting e WHERE e.institution_id=$1 AND e.id=ANY($2::uuid[]) FOR SHARE OF e`, [institution, wanted, self, replaces]);
  if (rows.length !== wanted.length || rows.some(r => !r.ok)) throw new WorkflowError("Choose published exams that have not started.");
  if (rows.some(r => r.held)) throw new WorkflowError("One of these exams already has a seating plan. Open that plan instead.");
  if (new Set(rows.map(r => r.slot)).size > 1) throw new WorkflowError("A seating plan is for one time. Choose exams with the same start and finish.");
  return { ids: wanted, slot: rows[0].slot };
}
const insertSittings = (client: PoolClient, institution: string, plan: string, ids: string[]) => client.query(`INSERT INTO exam_seating_sitting (institution_id,plan_id,sitting_id,sitting_revision,slot)
  SELECT p.institution_id,p.id,e.id,e.revision,p.slot FROM exam_seating_plan p JOIN exam_sitting e ON e.institution_id=p.institution_id AND e.id=ANY($3::uuid[])
  WHERE p.institution_id=$1 AND p.id=$2 ON CONFLICT DO NOTHING`, [institution, plan, ids]);

export function draftSeating(scope: Scope, raw: unknown) {
  const input = z.object({ sittings: sittingIds }).parse(raw);
  return transaction(async client => {
    await requireExamCell(client, scope);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`exam-schedule:${scope.institution}`]);
    const { ids, slot } = await takeSittings(client, scope.institution, input.sittings, null, null);
    const { rows: [plan] } = await client.query<{ id: string }>("INSERT INTO exam_seating_plan (institution_id,slot,created_by,prepared_by) VALUES ($1,$2,$3,$3) RETURNING id",
      [scope.institution, slot, scope.account]);
    await insertSittings(client, scope.institution, plan.id, ids);
    await audit(client, scope, plan.id, "exam_seating.drafted", 1);
    return plan.id;
  });
}

const target = { plan: z.uuid(), revision: z.coerce.number().int().min(1) };
/** Adds exams of the same time to a draft. */
export function addSittings(scope: Scope, raw: unknown) {
  const input = z.object({ ...target, sittings: sittingIds }).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input);
    const { ids, slot } = await takeSittings(client, scope.institution, input.sittings, plan.id, plan.replaces_id);
    const { rowCount } = await client.query("SELECT 1 FROM exam_seating_plan WHERE institution_id=$1 AND id=$2 AND slot=$3::tstzrange", [scope.institution, plan.id, slot]);
    if (!rowCount) throw new WorkflowError("A seating plan is for one time. Choose exams with the same start and finish.");
    await insertSittings(client, scope.institution, plan.id, ids);
    return touch(client, scope, plan, "exam_seating.changed");
  });
}

const seatList = z.array(z.object({ row: z.number().int().min(1).max(40), seat: z.number().int().min(1).max(40) })).max(1600).default([]);
const size = (what: string) => z.coerce.number({ error: `Enter the number of ${what}.` }).int(`Enter the number of ${what}.`).min(1, `Enter the number of ${what}.`).max(40, `Use at most 40 ${what}.`);
const roomInput = z.object({ ...target, room: z.uuid("Choose a room."), rows: size("rows"), perRow: size("seats in each row"), unusable: seatList, easy: seatList });
/** Adds a room to a draft or changes its rows and seats. Only students whose own seat disappears lose it. A listed seat that the
 * room had before and no longer has is taken off the lists and returned in `dropped`; one that was never there is refused. */
export function saveSeatingRoom(scope: Scope, raw: unknown) {
  const input = roomInput.parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input);
    const { rows: [room] } = await client.query<{ name: string; capacity: number | null }>("SELECT name,capacity FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='room' FOR SHARE",
      [scope.institution, input.room]);
    if (!room) throw new WorkflowError("Choose a room of this college.");
    const { rows: [before] } = await client.query<Pick<RoomRow, "rows_count" | "seats_per_row">>("SELECT rows_count,seats_per_row FROM exam_seating_room WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3",
      [scope.institution, plan.id, input.room]);
    const inside = (s: SeatRef) => s.row <= input.rows && s.seat <= input.perRow, outside = [...input.unusable, ...input.easy].filter(s => !inside(s));
    if (outside.some(s => !before || s.row > before.rows_count || s.seat > before.seats_per_row)) throw new WorkflowError(`${room.name} has ${input.rows} rows of ${input.perRow} seats. One of the seats you listed is outside that.`);
    const unusable = [...new Set(input.unusable.filter(inside).map(s => seatNumber(input.perRow, s)))].sort((a, b) => a - b);
    const easy = [...new Set(input.easy.filter(inside).map(s => seatNumber(input.perRow, s)))].filter(n => !unusable.includes(n)).sort((a, b) => a - b);
    const seats = input.rows * input.perRow - unusable.length;
    if (seats < 1) throw new WorkflowError("Leave at least one seat in use.");
    if (room.capacity !== null && seats > room.capacity) throw new WorkflowError(`${room.name} is recorded with ${count(room.capacity, "seat", "seats")}, but this gives ${seats}. Use fewer rows or seats, or list seats that are not used.`);
    await client.query(`DELETE FROM exam_seat WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3
      AND (row_no>$4 OR seat_no>$5 OR (row_no-1)*$5+seat_no=ANY($6::int[]))`, [scope.institution, plan.id, input.room, input.rows, input.perRow, unusable]);
    await client.query(`INSERT INTO exam_seating_room (institution_id,plan_id,room_id,rows_count,seats_per_row,unusable,easy,capacity,slot)
      SELECT institution_id,id,$3,$4,$5,$6,$7,$8,slot FROM exam_seating_plan WHERE institution_id=$1 AND id=$2
      ON CONFLICT (institution_id,plan_id,room_id) DO UPDATE SET rows_count=EXCLUDED.rows_count,seats_per_row=EXCLUDED.seats_per_row,unusable=EXCLUDED.unusable,
        easy=EXCLUDED.easy,capacity=EXCLUDED.capacity`, [scope.institution, plan.id, input.room, input.rows, input.perRow, unusable, easy, room.capacity]);
    return { revision: await touch(client, scope, plan, "exam_seating.changed"), dropped: [...new Set(outside.map(s => `${s.row}-${s.seat}`))] };
  });
}
export function removeSeatingRoom(scope: Scope, raw: unknown) {
  const input = z.object({ ...target, room: z.uuid() }).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input);
    await client.query("DELETE FROM exam_seat WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3", [scope.institution, plan.id, input.room]);
    if (!(await client.query("DELETE FROM exam_seating_room WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3", [scope.institution, plan.id, input.room])).rowCount) throw unavailable();
    return touch(client, scope, plan, "exam_seating.changed");
  });
}

/** Marks that a student needs an easy-to-reach seat, or takes the mark away. No reason is asked for or stored, and the
 * history says only that the marks changed. The plan then shows if that student still has to be moved. */
export function setEasySeat(scope: Scope, raw: unknown) {
  const input = z.object({ student: z.string().min(1, "Choose a student.").max(100), needed: z.boolean() }).parse(raw);
  return transaction(async client => {
    await requireExamCell(client, scope);
    const { rowCount } = input.needed
      ? await client.query(`INSERT INTO exam_easy_seat (institution_id,student_id,marked_by) SELECT m.institution_id,m.account_id,$3 FROM membership m
          WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL ON CONFLICT DO NOTHING`, [scope.institution, input.student, scope.account])
      : await client.query("DELETE FROM exam_easy_seat WHERE institution_id=$1 AND student_id=$2", [scope.institution, input.student]);
    if (rowCount) await audit(client, scope, scope.institution, "exam_seating.easy_seats_changed");
    else if (input.needed && !(await client.query("SELECT 1 FROM exam_easy_seat WHERE institution_id=$1 AND student_id=$2", [scope.institution, input.student])).rowCount) throw new WorkflowError("Choose a current student.");
  });
}

/** Works out the seats and stores only what changed. `keep` holds everyone who already has a good seat and seats the rest. */
async function arrange(client: PoolClient, institution: string, plan: string, keep: boolean) {
  const at = [institution, plan];
  const { rows: students } = await client.query<{ student_id: string; sitting_id: string; course_id: string; name: string; easy: boolean }>(`WITH due AS (${expected})
    SELECT d.*,${studentName("$1", "d.student_id")} AS name,EXISTS (SELECT 1 FROM exam_easy_seat z WHERE z.institution_id=$1 AND z.student_id=d.student_id) AS easy
    FROM due d JOIN "user" u ON u.id=d.student_id LEFT JOIN person_detail pd ON pd.institution_id=$1 AND pd.account_id=d.student_id
    ORDER BY d.course_id,pd.usn NULLS LAST,name,d.student_id`, at);
  if (students.length > MAX_STUDENTS) throw new WorkflowError(`One seating plan holds up to ${MAX_STUDENTS} students. Split the exams into two plans.`);
  const { rows: rooms } = await client.query<RoomRow>(`SELECT r.room_id AS id,cr.name,r.rows_count,r.seats_per_row,r.unusable,r.easy,least(r.capacity,cr.capacity) AS capacity
    FROM exam_seating_room r JOIN campus_resource cr ON (cr.institution_id,cr.id)=(r.institution_id,r.room_id) WHERE r.institution_id=$1 AND r.plan_id=$2 ORDER BY cr.name,cr.id`, at);
  if (!rooms.length) throw new WorkflowError("Add at least one room first.");
  const { rows: current } = await client.query<SeatRow>("SELECT student_id,sitting_id,room_id,row_no,seat_no,fixed FROM exam_seat WHERE institution_id=$1 AND plan_id=$2", at);
  const person = new Map(students.map(s => [s.student_id, s])), roomOf = new Map(rooms.map(r => [r.id, r]));
  const stays = current.filter(s => {
    const who = person.get(s.student_id), room = roomOf.get(s.room_id);
    return who && who.sitting_id === s.sitting_id && room && (keep || s.fixed) && (!who.easy || room.easy.includes(seatNumber(room.seats_per_row, { row: s.row_no, seat: s.seat_no })));
  });
  const papers = new Map<string, LayoutPaper>();
  for (const s of students) {
    if (!papers.has(s.course_id)) papers.set(s.course_id, { id: s.course_id, students: [] });
    papers.get(s.course_id)!.students.push({ id: s.student_id, easy: s.easy });
  }
  const layout = layoutSeats({ rooms: rooms.map(layoutRoom), papers: [...papers.values()], fixed: stays.map(s => ({ student: s.student_id, room: s.room_id, row: s.row_no, seat: s.seat_no })) });
  if (!layout.ok) throw new WorkflowError(layout.student ? `${layout.reason} (${person.get(layout.student)?.name ?? "student"})` : layout.reason);
  const key = (s: { room: string; row: number; seat: number }) => `${s.room}|${s.row}|${s.seat}`;
  const wanted = new Map(layout.seats.map(s => [s.student, s]));
  const gone = current.filter(s => { const w = wanted.get(s.student_id); return !w || person.get(s.student_id)!.sitting_id !== s.sitting_id || key(w) !== key({ room: s.room_id, row: s.row_no, seat: s.seat_no }); }).map(s => s.student_id);
  const same = new Set(current.map(s => s.student_id).filter(id => !gone.includes(id)));
  const placed = layout.seats.filter(s => !same.has(s.student));
  if (gone.length) await client.query("DELETE FROM exam_seat WHERE institution_id=$1 AND plan_id=$2 AND student_id=ANY($3)", [...at, gone]);
  if (placed.length) await client.query(`INSERT INTO exam_seat (institution_id,plan_id,student_id,sitting_id,room_id,row_no,seat_no,slot,live)
    SELECT p.institution_id,p.id,x.student,x.sitting,x.room,x.row_no,x.seat_no,p.slot,p.live FROM exam_seating_plan p,
      unnest($3::text[],$4::uuid[],$5::uuid[],$6::int[],$7::int[]) AS x(student,sitting,room,row_no,seat_no) WHERE p.institution_id=$1 AND p.id=$2`,
  [...at, placed.map(s => s.student), placed.map(s => person.get(s.student)!.sitting_id), placed.map(s => s.room), placed.map(s => s.row), placed.map(s => s.seat)]);
  const seatedBefore = new Set(current.map(s => s.student_id));
  return { joined: placed.map(s => s.student).filter(id => !seatedBefore.has(id)), moved: placed.map(s => s.student).filter(id => seatedBefore.has(id)), removed: gone.filter(id => !wanted.has(id)).length };
}
type RoomRow = { id: string; name: string; rows_count: number; seats_per_row: number; unusable: number[]; easy: number[]; capacity: number | null };
type SeatRow = { student_id: string; sitting_id: string; room_id: string; row_no: number; seat_no: number; fixed: boolean };
const layoutRoom = (r: RoomRow): LayoutRoom => ({ id: r.id, name: r.name, rows: r.rows_count, perRow: r.seats_per_row, capacity: r.capacity,
  unusable: r.unusable.map(n => seatAt(r.seats_per_row, n)), easy: r.easy.map(n => seatAt(r.seats_per_row, n)) });

/** Makes the whole seating of a draft again. Seats set by hand stay. */
export function makeSeating(scope: Scope, raw: unknown) {
  const input = z.object(target).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input);
    await arrange(client, scope.institution, plan.id, false);
    return touch(client, scope, plan, "exam_seating.arranged");
  });
}

const placeInput = z.object({ ...target, student: z.string().min(1, "Choose a student.").max(100), room: z.uuid("Choose a room."), row: z.coerce.number().int().min(1, "Enter the row."), seat: z.coerce.number().int().min(1, "Enter the seat.") });
/** Puts one student of a draft in a seat by hand. If somebody sits there, the two change places. */
export function placeStudent(scope: Scope, raw: unknown) {
  const input = placeInput.parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input);
    const at = [scope.institution, plan.id];
    const { rows: [student] } = await client.query<{ sitting_id: string }>(`WITH due AS (${expected}) SELECT sitting_id FROM due WHERE student_id=$3`, [...at, input.student]);
    if (!student) throw new WorkflowError("This student is not writing these papers.");
    const { rows: [room] } = await client.query<RoomRow>(`SELECT r.room_id AS id,cr.name,r.rows_count,r.seats_per_row,r.unusable,r.easy,r.capacity FROM exam_seating_room r
      JOIN campus_resource cr ON (cr.institution_id,cr.id)=(r.institution_id,r.room_id) WHERE r.institution_id=$1 AND r.plan_id=$2 AND r.room_id=$3`, [...at, input.room]);
    const number = room ? seatNumber(room.seats_per_row, input) : 0;
    if (!room || input.row > room.rows_count || input.seat > room.seats_per_row || room.unusable.includes(number)) throw new WorkflowError("That seat is not in use. Choose another.");
    const { rows: seats } = await client.query<SeatRow & { name: string; easy_ok: boolean | null }>(`SELECT s.*,${studentName("$1", "u.id", "u.name")} AS name FROM exam_seat s JOIN "user" u ON u.id=s.student_id WHERE s.institution_id=$1 AND s.plan_id=$2
      AND (s.student_id=$3 OR (s.room_id,s.row_no,s.seat_no)=($4,$5,$6))`, [...at, input.student, input.room, input.row, input.seat]);
    const mine = seats.find(s => s.student_id === input.student), other = seats.find(s => s.student_id !== input.student);
    if (other?.fixed) throw new WorkflowError("Another student was put in that seat by hand. Let that seat change first.");
    if (other && !mine) throw new WorkflowError("Somebody sits there. Choose a free seat.");
    if (mine) await client.query(`UPDATE exam_seat SET room_id=CASE WHEN student_id=$3 THEN $4::uuid ELSE $7::uuid END,row_no=CASE WHEN student_id=$3 THEN $5::int ELSE $8::int END,
        seat_no=CASE WHEN student_id=$3 THEN $6::int ELSE $9::int END,fixed=fixed OR student_id=$3 WHERE institution_id=$1 AND plan_id=$2 AND student_id=ANY($10)`,
    [...at, input.student, input.room, input.row, input.seat, mine.room_id, mine.row_no, mine.seat_no, other ? [input.student, other.student_id] : [input.student]]);
    else await client.query(`INSERT INTO exam_seat (institution_id,plan_id,student_id,sitting_id,room_id,row_no,seat_no,fixed,slot)
      SELECT institution_id,id,$3,$4,$5,$6,$7,true,slot FROM exam_seating_plan WHERE institution_id=$1 AND id=$2`, [...at, input.student, student.sitting_id, input.room, input.row, input.seat]);
    const { rowCount: misplaced } = await client.query(`SELECT 1 FROM exam_seat s JOIN exam_easy_seat z USING (institution_id,student_id) JOIN exam_seating_room r USING (institution_id,plan_id,room_id)
      WHERE s.institution_id=$1 AND s.plan_id=$2 AND s.student_id=ANY($3) AND NOT ((s.row_no-1)*r.seats_per_row+s.seat_no = ANY(r.easy))`, [...at, [input.student, other?.student_id ?? input.student]]);
    if (misplaced) throw new WorkflowError("That would leave a student who needs an easy-to-reach seat without one.");
    return touch(client, scope, plan, "exam_seating.changed");
  });
}
/** Lets a seat that was set by hand change again the next time the seating is made. */
export function releaseSeat(scope: Scope, raw: unknown) {
  const input = z.object({ ...target, student: z.string().min(1).max(100) }).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input);
    if (!(await client.query("UPDATE exam_seat SET fixed=false WHERE institution_id=$1 AND plan_id=$2 AND student_id=$3 AND fixed", [scope.institution, plan.id, input.student])).rowCount) throw unavailable();
    return touch(client, scope, plan, "exam_seating.changed");
  });
}

/** Sets the invigilators of one room of a draft. Somebody who had another room in this plan moves here. */
export function setInvigilators(scope: Scope, raw: unknown) {
  const input = z.object({ ...target, room: z.uuid(), people: z.array(z.string().min(1).max(100)).max(10, "Choose at most 10 invigilators for a room.") }).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input);
    const people = [...new Set(input.people)];
    if (!(await client.query("SELECT 1 FROM exam_seating_room WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3", [scope.institution, plan.id, input.room])).rowCount) throw unavailable();
    const { rows } = await client.query<{ name: string; taken: string | null }>(`SELECT u.name,${personTaken("u.id")} AS taken FROM exam_seating_plan p JOIN institution i ON i.id=p.institution_id
      JOIN "user" u ON u.id=ANY($3::text[]) WHERE p.institution_id=$1 AND p.id=$2 ORDER BY u.name,u.id`, [scope.institution, plan.id, people]);
    if (rows.length !== people.length) throw new WorkflowError("Choose current teachers of this college.");
    const taken = rows.find(r => r.taken);
    // A name is shown only for somebody of this college.
    if (taken) throw new WorkflowError(taken.taken === "is not a current teacher here" ? "Choose current teachers of this college." : `${taken.name} ${taken.taken}. Choose somebody else.`);
    await client.query("DELETE FROM exam_seating_invigilator WHERE institution_id=$1 AND plan_id=$2 AND (room_id=$3 OR account_id=ANY($4))", [scope.institution, plan.id, input.room, people]);
    await client.query(`INSERT INTO exam_seating_invigilator (institution_id,plan_id,account_id,room_id,slot)
      SELECT p.institution_id,p.id,x,$3,p.slot FROM exam_seating_plan p,unnest($4::text[]) x WHERE p.institution_id=$1 AND p.id=$2`, [scope.institution, plan.id, input.room, people]);
    return touch(client, scope, plan, "exam_seating.changed");
  });
}

// ---- Publishing, changing afterwards, withdrawing ----

/** Everyone who worked on plan $2 before it was published (or so far), from its history: they made it, so none of them checks it. */
const makers = `SELECT DISTINCT a.actor_id FROM audit_event a WHERE a.institution_id=$1 AND a.entity_id=$2
  AND a.action IN ('exam_seating.drafted','exam_seating.copied','exam_seating.changed','exam_seating.arranged','exam_seating.brought_up_to_date')
  AND a.id < coalesce((SELECT min(d.id) FROM audit_event d WHERE d.institution_id=$1 AND d.entity_id=$2 AND d.action='exam_seating.published'),9223372036854775807)`;
/** People who can publish plan $2 of college $1: the office, or a staff member holding the exam-cell duty now, who did not work on it. */
const checkers = `SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id WHERE m.institution_id=$1 AND m.ended_at IS NULL AND u.id NOT IN (${makers})
  AND ${notSuspendedSql("m.institution_id", "m.account_id")} AND (m.role='admin' OR (m.role IN ('faculty','hod') AND EXISTS (SELECT 1 FROM delegation d
    WHERE d.institution_id=$1 AND d.delegate_id=m.account_id AND d.duty='exam_cell' AND d.revoked_at IS NULL AND clock_timestamp()>=d.starts_at AND clock_timestamp()<d.expires_at))) ORDER BY u.name,u.id`;

/** One in-app alert to each of these people, tied to the plan's latest history entry, so a repeat tells nobody twice. */
async function tell(client: PoolClient, scope: Scope, plan: string, people: string[], text: string, end = "Open Examinations to see it.") {
  if (people.length) await client.query(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
    SELECT p.institution_id,x,(SELECT max(id) FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND actor_id=$4),'exam_seat',p.id,
      left($5||' for the exam on '||to_char(lower(p.slot) AT TIME ZONE i.timezone,'Dy DD Mon, FMHH12:MI AM')||'. '||$6,300)
    FROM exam_seating_plan p JOIN institution i ON i.id=p.institution_id,unnest($3::text[]) x WHERE p.institution_id=$1 AND p.id=$2 ON CONFLICT DO NOTHING`,
  [scope.institution, plan, people, scope.account, text, end]);
}

const livePlanClash: Record<string, string> = { exam_seating_room_overlap: "A room is in another published seating plan at this time.",
  exam_seating_invigilator_overlap: "An invigilator is in another published seating plan at this time.", exam_seat_student_overlap: "A student already has a seat in another published plan at this time.",
  exam_seating_sitting_live: "One of these exams is already in a published seating plan." };
/** A clash the database found, in the same plain words wherever a published plan changes. */
const plainClash = (error: unknown) => { const known = livePlanClash[(error as { constraint?: string }).constraint ?? ""]; return known ? new WorkflowError(known) : error; };
/** What the invigilators wrote on the day belongs to the plan they wrote it in, so that plan stays, unless every
 * exam in it was cancelled or moved to another time and needs a new plan. The caller holds the plan's row. */
async function keepRecords(client: PoolClient, institution: string, plan: string) {
  if ((await client.query(`SELECT 1 FROM exam_room_record r WHERE r.institution_id=$1 AND r.plan_id=$2 AND EXISTS (SELECT 1 FROM exam_seating_sitting es
    JOIN exam_sitting e ON (e.institution_id,e.id)=(es.institution_id,es.sitting_id) AND e.state='published' AND e.slot=es.slot WHERE es.institution_id=$1 AND es.plan_id=$2) LIMIT 1`, [institution, plan])).rowCount) {
    throw new WorkflowError("Invigilators have already recorded absences or notes for this exam, so its seating stays as it is. You can still change who looks after a room.");
  }
}

export function publishSeating(scope: Scope, raw: unknown) {
  const input = z.object({ ...target, note: z.string().trim().max(500).optional().transform(v => v || undefined) }).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input);
    await lockSchedule(client, scope.institution);
    const at = [scope.institution, plan.id];
    // The locks class publication and booking approval take, so neither can take a room while this plan is being published.
    for (const { room_id } of (await client.query<{ room_id: string }>("SELECT room_id FROM exam_seating_room WHERE institution_id=$1 AND plan_id=$2 ORDER BY room_id", at)).rows)
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`booking:${scope.institution}:${room_id}`]);
    // Holds the sittings still, so none is cancelled between the checks and publication.
    await client.query("SELECT 1 FROM exam_sitting e JOIN exam_seating_sitting es ON (es.institution_id,es.sitting_id)=(e.institution_id,e.id) WHERE es.institution_id=$1 AND es.plan_id=$2 FOR SHARE OF e", at);
    // The last person to change it, or anyone who worked on this draft before them.
    const alone = plan.prepared_by === scope.account || (await client.query<{ actor_id: string }>(makers, at)).rows.some(m => m.actor_id === scope.account);
    if (alone) {
      const { rowCount } = await client.query(checkers, at);
      if (rowCount) throw new WorkflowError("You worked on this plan, so somebody else in the exam cell or the office must check and publish it.");
      if (!input.note) throw new WorkflowError("Nobody else can check this plan, so write a short note saying how you checked it.");
    }
    const { block } = await problems(client, scope.institution, plan.id);
    if (block.length) throw new WorkflowError(block.length === 1 ? block[0] : `${block[0]} And ${count(block.length - 1, "more thing", "more things")} to fix first.`);
    await client.query(`DELETE FROM exam_seating_room r WHERE r.institution_id=$1 AND r.plan_id=$2
      AND NOT EXISTS (SELECT 1 FROM exam_seat s WHERE (s.institution_id,s.plan_id,s.room_id)=(r.institution_id,r.plan_id,r.room_id))`, at);
    await client.query(`UPDATE exam_seating_sitting es SET sitting_revision=e.revision FROM exam_sitting e
      WHERE es.institution_id=$1 AND es.plan_id=$2 AND (e.institution_id,e.id)=(es.institution_id,es.sitting_id)`, at);
    let from: string | null = null;   // the plan people were using until now, if it still stands
    if (plan.replaces_id) {
      const { rowCount: standing } = await client.query("SELECT 1 FROM exam_seating_plan WHERE institution_id=$1 AND id=$2 AND state='published' FOR UPDATE", [scope.institution, plan.replaces_id]);
      if (standing) await keepRecords(client, scope.institution, plan.replaces_id);
      const { rowCount } = await client.query(`UPDATE exam_seating_plan SET state='withdrawn',revision=revision+1,withdrawn_by=$3,withdrawn_at=clock_timestamp(),withdraw_reason='Replaced by a newer plan'
        WHERE institution_id=$1 AND id=$2 AND state='published'`, [scope.institution, plan.replaces_id, scope.account]);
      if (rowCount) { from = plan.replaces_id; await audit(client, scope, from, "exam_seating.replaced"); }
    }
    try {
      await client.query(`UPDATE exam_seating_plan SET state='published',revision=revision+1,published_by=$3,published_at=clock_timestamp(),approval_note=$4 WHERE institution_id=$1 AND id=$2`,
        [...at, scope.account, alone ? input.note : input.note ?? null]);
    } catch (error) { throw plainClash(error); }
    await audit(client, scope, plan.id, "exam_seating.published", plan.revision + 1);
    // Only people whose room or seat is new or different from the plan this one replaces.
    const changed = async (table: "exam_seat" | "exam_seating_invigilator", person: string, place: string) => (await client.query<{ id: string; before: boolean }>(`SELECT s.${person} AS id,o.${person} IS NOT NULL AS before
      FROM ${table} s LEFT JOIN ${table} o ON o.institution_id=s.institution_id AND o.plan_id=$3 AND o.${person}=s.${person}
      WHERE s.institution_id=$1 AND s.plan_id=$2 AND (${place.split(",").map(c => `s.${c}`).join(",")}) IS DISTINCT FROM (${place.split(",").map(c => `o.${c}`).join(",")})`, [...at, from])).rows;
    const students = await changed("exam_seat", "student_id", "room_id,row_no,seat_no"), staff = await changed("exam_seating_invigilator", "account_id", "room_id");
    await tell(client, scope, plan.id, students.filter(s => !s.before).map(s => s.id), "Your seat is ready");
    await tell(client, scope, plan.id, students.filter(s => s.before).map(s => s.id), "Your seat changed");
    await tell(client, scope, plan.id, staff.map(s => s.id), "You are looking after a room");
    return { revision: plan.revision + 1, told: students.length };
  });
}

/** After students join or leave: frees the seats of those who left and gives the others a free seat. Nobody else moves. On a
 * published plan only students with a new seat are told. A cancelled or moved exam is taken out of the plan. */
export function bringUpToDate(scope: Scope, raw: unknown) {
  const input = z.object(target).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input, null);
    if (plan.state === "withdrawn" || plan.over) throw unavailable();
    if (plan.state === "draft" && !plan.upcoming) throw new WorkflowError("This exam has started, so its draft can no longer be changed.");
    const at = [scope.institution, plan.id];
    const { rows: standing } = await client.query<{ sitting_id: string; ok: boolean }>(`SELECT es.sitting_id,e.state='published' AND e.slot=es.slot AS ok FROM exam_seating_sitting es
      JOIN exam_sitting e ON (e.institution_id,e.id)=(es.institution_id,es.sitting_id) WHERE es.institution_id=$1 AND es.plan_id=$2 FOR SHARE OF e`, at);
    if (!standing.some(s => s.ok)) throw new WorkflowError("Every exam in this plan was cancelled or moved. Withdraw the plan, then make a new one for the new time.");
    const { joined, moved, removed } = await arrange(client, scope.institution, plan.id, true).catch(error => { throw plainClash(error); });
    await client.query("DELETE FROM exam_seating_sitting WHERE institution_id=$1 AND plan_id=$2 AND sitting_id=ANY($3::uuid[])", [...at, standing.filter(s => !s.ok).map(s => s.sitting_id)]);
    await client.query(`UPDATE exam_seating_sitting es SET sitting_revision=e.revision FROM exam_sitting e
      WHERE es.institution_id=$1 AND es.plan_id=$2 AND (e.institution_id,e.id)=(es.institution_id,es.sitting_id)`, at);
    const revision = await touch(client, scope, plan, "exam_seating.brought_up_to_date");
    if (plan.state === "published") {
      await tell(client, scope, plan.id, joined, "Your seat is ready");
      await tell(client, scope, plan.id, moved, "Your seat changed");
    }
    return { revision, placed: joined.length, moved: moved.length, removed };
  });
}

/** Starts a changed copy of a published plan. The published one stays in force until the copy is published. */
export function copySeating(scope: Scope, raw: unknown) {
  const input = z.object(target).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input, "published");
    if (!plan.upcoming) throw new WorkflowError("This exam has started, so its seating can no longer be changed.");
    await keepRecords(client, scope.institution, plan.id);
    const { rows: [open] } = await client.query<{ id: string }>("SELECT id FROM exam_seating_plan WHERE institution_id=$1 AND replaces_id=$2 AND state='draft'", [scope.institution, plan.id]);
    if (open) return open.id;
    const { rows: [copy] } = await client.query<{ id: string }>(`INSERT INTO exam_seating_plan (institution_id,slot,replaces_id,created_by,prepared_by)
      SELECT institution_id,slot,id,$3,$3 FROM exam_seating_plan WHERE institution_id=$1 AND id=$2 RETURNING id`, [scope.institution, plan.id, scope.account]);
    const from = [scope.institution, plan.id, copy.id];
    await client.query("INSERT INTO exam_seating_sitting (institution_id,plan_id,sitting_id,sitting_revision,slot) SELECT institution_id,$3,sitting_id,sitting_revision,slot FROM exam_seating_sitting WHERE institution_id=$1 AND plan_id=$2", from);
    await client.query("INSERT INTO exam_seating_room (institution_id,plan_id,room_id,rows_count,seats_per_row,unusable,easy,capacity,slot) SELECT institution_id,$3,room_id,rows_count,seats_per_row,unusable,easy,capacity,slot FROM exam_seating_room WHERE institution_id=$1 AND plan_id=$2", from);
    await client.query("INSERT INTO exam_seating_invigilator (institution_id,plan_id,account_id,room_id,slot) SELECT institution_id,$3,account_id,room_id,slot FROM exam_seating_invigilator WHERE institution_id=$1 AND plan_id=$2", from);
    await client.query("INSERT INTO exam_seat (institution_id,plan_id,student_id,sitting_id,room_id,row_no,seat_no,fixed,slot) SELECT institution_id,$3,student_id,sitting_id,room_id,row_no,seat_no,fixed,slot FROM exam_seat WHERE institution_id=$1 AND plan_id=$2", from);
    await audit(client, scope, copy.id, "exam_seating.copied", 1);
    return copy.id;
  });
}

/** Changes only who looks after one room of a published plan, at any time before the exam ends (an invigilator falls ill). The seating,
 * and what was already recorded in the room, stay. Somebody new is told; everyone chosen is checked for clashes. */
export function changeInvigilators(scope: Scope, raw: unknown) {
  const input = z.object({ ...target, room: z.uuid(), people: z.array(z.string().min(1).max(100)).min(1, "Choose at least one invigilator.").max(10, "Choose at most 10 invigilators for a room.") }).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input, "published");
    if (plan.over) throw new WorkflowError("This exam is over, so its invigilators stay on record.");
    await lockSchedule(client, scope.institution);
    const at = [scope.institution, plan.id], people = [...new Set(input.people)];
    if (!(await client.query("SELECT 1 FROM exam_seating_room WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3", [...at, input.room])).rowCount) throw unavailable();
    const { rows: now } = await client.query<{ account_id: string; room_id: string; room: string }>(`SELECT v.account_id,v.room_id,cr.name AS room FROM exam_seating_invigilator v
      JOIN campus_resource cr ON (cr.institution_id,cr.id)=(v.institution_id,v.room_id) WHERE v.institution_id=$1 AND v.plan_id=$2`, at);
    const here = now.filter(v => v.room_id === input.room).map(v => v.account_id), added = people.filter(id => !here.includes(id));
    if (!added.length && here.length === people.length) return plan.revision;
    const { rows } = await client.query<{ id: string; name: string; taken: string | null }>(`SELECT u.id,u.name,${personTaken("u.id")} AS taken FROM exam_seating_plan p JOIN institution i ON i.id=p.institution_id
      JOIN "user" u ON u.id=ANY($3::text[]) WHERE p.institution_id=$1 AND p.id=$2 ORDER BY u.name,u.id`, [...at, added]);
    if (rows.length !== added.length || rows.some(r => r.taken === "is not a current teacher here")) throw new WorkflowError("Choose current teachers of this college.");
    for (const r of rows) {
      const other = now.find(v => v.account_id === r.id);
      if (r.taken || other) throw new WorkflowError(`${r.name} ${r.taken ?? `looks after ${other!.room} in this plan`}. Choose somebody else.`);
    }
    await client.query("DELETE FROM exam_seating_invigilator WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3 AND NOT (account_id=ANY($4))", [...at, input.room, people]);
    await client.query(`INSERT INTO exam_seating_invigilator (institution_id,plan_id,account_id,room_id,slot,live)
      SELECT p.institution_id,p.id,x,$3,p.slot,p.live FROM exam_seating_plan p,unnest($4::text[]) x WHERE p.institution_id=$1 AND p.id=$2`, [...at, input.room, added]).catch(error => { throw plainClash(error); });
    const revision = await touch(client, scope, plan, "exam_seating.invigilators_changed");
    await tell(client, scope, plan.id, added, "You are looking after a room");
    return revision;
  });
}

/** Withdraws a published plan (students no longer see a seat) or discards a draft. The record is kept with the reason. */
export function withdrawSeating(scope: Scope, raw: unknown) {
  const input = z.object({ ...target, reason: z.string().trim().min(1, "Write the reason.").max(500) }).parse(raw);
  return transaction(async client => {
    const plan = await lockPlan(client, scope, input, null);
    if (plan.state === "withdrawn") throw unavailable();
    // When every exam in it was cancelled or moved there is nothing to keep on record, and the hall must become free again.
    if (plan.state === "published" && !plan.upcoming && (await client.query(`SELECT 1 FROM exam_seating_sitting es JOIN exam_sitting e ON (e.institution_id,e.id)=(es.institution_id,es.sitting_id)
      WHERE es.institution_id=$1 AND es.plan_id=$2 AND e.state='published' AND e.slot=es.slot LIMIT 1`, [scope.institution, plan.id])).rowCount)
      throw new WorkflowError("This exam has started, so its seating stays on record.");
    if (plan.state === "published") await keepRecords(client, scope.institution, plan.id);
    await client.query("UPDATE exam_seating_plan SET state='withdrawn',revision=revision+1,withdrawn_by=$3,withdrawn_at=clock_timestamp(),withdraw_reason=$4 WHERE institution_id=$1 AND id=$2",
      [scope.institution, plan.id, scope.account, input.reason]);
    await audit(client, scope, plan.id, plan.state === "draft" ? "exam_seating.discarded" : "exam_seating.withdrawn", plan.revision + 1);
    // Once each, and only for an exam that still stands: a cancelled exam has its own message.
    if (plan.state === "published") await tell(client, scope, plan.id, (await client.query<{ student_id: string }>(`SELECT s.student_id FROM exam_seat s
      JOIN exam_sitting e ON (e.institution_id,e.id)=(s.institution_id,s.sitting_id) AND e.state='published' WHERE s.institution_id=$1 AND s.plan_id=$2`,
    [scope.institution, plan.id])).rows.map(r => r.student_id), "Your seat was withdrawn", "Open Examinations to see what to do.");
  });
}

// ---- On the day ----

const invigilates = `EXISTS (SELECT 1 FROM exam_seating_invigilator v JOIN membership vm ON vm.institution_id=v.institution_id AND vm.account_id=v.account_id AND vm.role='faculty' AND vm.ended_at IS NULL
  WHERE v.institution_id=$1 AND v.plan_id=p.id AND v.room_id=r.room_id AND v.account_id=$2 AND v.live AND $3='faculty')`;
const recordOpen = "clock_timestamp()>=lower(p.slot)-interval '1 hour' AND clock_timestamp()<upper(p.slot)+interval '24 hours'";

const recordInput = z.discriminatedUnion("kind", [
  z.object({ plan: z.uuid(), room: z.uuid(), kind: z.enum(["absent", "present"]), student: z.string().min(1).max(100) }),
  z.object({ plan: z.uuid(), room: z.uuid(), kind: z.literal("incident"), note: z.string().trim().min(1, "Write a short note.").max(300, "Keep the note under 300 letters.") }),
]);
/** The room's own invigilator records who was absent, or a short factual note. Entries are only ever added: marking someone
 * present again is a new entry. Repeating the same entry changes nothing. */
export function recordInRoom(scope: Scope, raw: unknown) {
  const input = recordInput.parse(raw);
  return transaction(async client => {
    const { rows: [room] } = await client.query<{ open: boolean }>(`SELECT ${recordOpen} AS open FROM exam_seating_room r JOIN exam_seating_plan p ON (p.institution_id,p.id)=(r.institution_id,r.plan_id)
      WHERE r.institution_id=$1 AND r.plan_id=$4 AND r.room_id=$5 AND ${invigilates} FOR SHARE OF p`, [scope.institution, scope.account, scope.role, input.plan, input.room]);
    if (!room) throw new WorkflowError("Only the invigilator of this room can record this.");
    if (!room.open) throw new WorkflowError("You can record this from one hour before the exam until a day after it ends.");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`exam-room:${input.plan}:${input.room}`]);
    const at = [scope.institution, input.plan, input.room];
    if (input.kind === "incident") {
      const { rowCount } = await client.query(`SELECT 1 FROM exam_room_record WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3 AND kind='incident' AND recorded_by=$4 AND note=$5
        AND recorded_at>clock_timestamp()-interval '5 minutes'`, [...at, scope.account, input.note]);
      if (rowCount) return;
      await client.query("INSERT INTO exam_room_record (institution_id,plan_id,room_id,kind,note,recorded_by) VALUES ($1,$2,$3,'incident',$4,$5)", [...at, input.note, scope.account]);
    } else {
      if (!(await client.query("SELECT 1 FROM exam_seat WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3 AND student_id=$4", [...at, input.student])).rowCount) throw new WorkflowError("This student does not sit in your room.");
      const { rows: [last] } = await client.query<{ kind: string }>("SELECT kind FROM exam_room_record WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3 AND student_id=$4 ORDER BY id DESC LIMIT 1", [...at, input.student]);
      if ((last?.kind ?? "present") === input.kind) return;
      await client.query("INSERT INTO exam_room_record (institution_id,plan_id,room_id,kind,student_id,recorded_by) VALUES ($1,$2,$3,$4,$5,$6)", [...at, input.kind, input.student, scope.account]);
    }
    await audit(client, scope, input.plan, `exam_seating.${input.kind}_recorded`);
  });
}

// ---- Reading ----

/** `lost` is there only when the student had a seat, or their exam has a plan, and they have no seat now with nothing on its way. */
export type MySeat = { sitting_id: string; ready: boolean; room: string | null; location: string | null; row: number | null; seat: number | null; lost?: true };
/** The signed-in student's own seats, and nobody else's. `ready` is false while a published seat is being changed or is gone. */
export async function mySeats(scope: Scope): Promise<MySeat[]> {
  if (scope.role !== "student") return [];
  const { rows } = await db.query<Omit<MySeat, "ready" | "lost"> & { status: "ready" | "changing" | "none" }>(`SELECT e.id AS sitting_id,seat.status,seat.room,seat.location,seat.row_no AS row,seat.seat_no AS seat
    FROM exam_sitting e JOIN roster r ON (r.institution_id,r.offering_id)=(e.institution_id,e.offering_id) AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL
    JOIN membership m ON m.institution_id=e.institution_id AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL
    CROSS JOIN LATERAL ${ownSeat("e", "$2")} seat
    WHERE e.institution_id=$1 AND e.state='published' AND upper(e.slot)>clock_timestamp()-interval '30 days' AND seat.status IS NOT NULL ORDER BY e.id`, [scope.institution, scope.account]);
  return rows.map(({ status, ...r }) => ({ sitting_id: r.sitting_id, ready: status === "ready", room: r.room, location: r.location, row: r.row, seat: r.seat, ...(status === "none" ? { lost: true as const } : {}) }));
}

export type PlanSummary = { id: string; start: Date; finish: Date; state: PlanRow["state"]; papers: string[]; rooms: number; students: number; beside: number; behind: number;
  replacement: boolean; needs_check: boolean; upcoming: boolean };
/** The exam cell sees every plan. The principal sees totals of published plans; a department head, those with one of their
 * department's papers. No names in either case. */
async function summaries(scope: Scope, cell: boolean): Promise<PlanSummary[]> {
  const { rows } = await db.query<Omit<PlanSummary, "beside" | "behind" | "needs_check"> & { over: boolean }>(`SELECT p.id,lower(p.slot) AS start,upper(p.slot) AS finish,p.state,p.replaces_id IS NOT NULL AS replacement,
      lower(p.slot)>clock_timestamp() AS upcoming,upper(p.slot)<=clock_timestamp() AS over,
      ARRAY(SELECT c.name||' · '||sec.name FROM exam_seating_sitting es JOIN exam_sitting e ON (e.institution_id,e.id)=(es.institution_id,es.sitting_id) JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(e.institution_id,e.section_id) WHERE es.institution_id=p.institution_id AND es.plan_id=p.id ORDER BY 1) AS papers,
      (SELECT count(*)::int FROM exam_seating_room r WHERE r.institution_id=p.institution_id AND r.plan_id=p.id) AS rooms,
      (SELECT count(*)::int FROM exam_seat s WHERE s.institution_id=p.institution_id AND s.plan_id=p.id) AS students
    FROM exam_seating_plan p WHERE p.institution_id=$1 AND upper(p.slot)>clock_timestamp()-interval '30 days'
      AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
      AND ($4 AND (p.state<>'withdrawn' OR (p.published_at IS NOT NULL AND p.withdraw_reason<>'Replaced by a newer plan')) OR p.state='published' AND ($3='principal' OR $3='hod' AND EXISTS (SELECT 1 FROM exam_seating_sitting es
        JOIN exam_sitting e ON (e.institution_id,e.id)=(es.institution_id,es.sitting_id) JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN membership h ON h.institution_id=c.institution_id AND h.department_id=c.department_id AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL
        WHERE es.institution_id=p.institution_id AND es.plan_id=p.id)))
    ORDER BY lower(p.slot) DESC,p.created_at DESC LIMIT 60`, [scope.institution, scope.account, scope.role, cell]);
  const near = new Map((await db.query<{ plan_id: string; beside: number; behind: number }>(`SELECT plan_id,count(*) FILTER (WHERE beside)::int AS beside,count(*) FILTER (WHERE behind)::int AS behind FROM (
      SELECT s.plan_id,(lead(s.seat_no) OVER across,lead(o.course_id) OVER across)=(s.seat_no+1,o.course_id) AS beside,(lead(s.row_no) OVER down,lead(o.course_id) OVER down)=(s.row_no+1,o.course_id) AS behind
      FROM exam_seat s JOIN exam_sitting e ON (e.institution_id,e.id)=(s.institution_id,s.sitting_id) JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id)
      WHERE s.institution_id=$1 AND s.plan_id=ANY($2::uuid[])
      WINDOW across AS (PARTITION BY s.plan_id,s.room_id,s.row_no ORDER BY s.seat_no),down AS (PARTITION BY s.plan_id,s.room_id,s.seat_no ORDER BY s.row_no)) x GROUP BY plan_id`,
  [scope.institution, rows.map(r => r.id)])).rows.map(r => [r.plan_id, r]));
  const list: PlanSummary[] = [];
  for (const { over, ...row } of rows) list.push({ ...row, beside: near.get(row.id)?.beside ?? 0, behind: near.get(row.id)?.behind ?? 0, needs_check: row.state === "published" && !over && (await problems(db, scope.institution, row.id)).block.length > 0 });
  return list;
}

export type OpenSitting = { id: string; start: Date; finish: Date; slot: string; name: string; students: number };
/** Published, upcoming sittings with no seating plan yet, for the exam cell. */
const openSittings = (scope: Scope, slotOf: string | null = null) => db.query<OpenSitting>(`SELECT e.id,lower(e.slot) AS start,upper(e.slot) AS finish,e.slot::text,c.name||' · '||s.name||' · '||e.title AS name,
    (SELECT count(*)::int FROM roster r WHERE (r.institution_id,r.offering_id)=(e.institution_id,e.offering_id) AND r.role='student' AND r.ended_at IS NULL) AS students
  FROM exam_sitting e JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN section s ON (s.institution_id,s.id)=(e.institution_id,e.section_id)
  WHERE e.institution_id=$1 AND e.state='published' AND lower(e.slot)>clock_timestamp() AND ($2::uuid IS NULL OR e.slot=(SELECT slot FROM exam_seating_plan WHERE institution_id=$1 AND id=$2))
    AND NOT EXISTS (SELECT 1 FROM exam_seating_sitting x JOIN exam_seating_plan q ON (q.institution_id,q.id)=(x.institution_id,x.plan_id) AND q.state<>'withdrawn' WHERE x.institution_id=e.institution_id AND x.sitting_id=e.id)
  ORDER BY lower(e.slot),upper(e.slot),name,e.id LIMIT 200`, [scope.institution, slotOf]).then(r => r.rows);

export type MyRoom = { plan: string; room_id: string; room: string; location: string; start: Date; finish: Date; students: number };
/** Rooms the signed-in teacher looks after, once published. */
export async function myRooms(scope: Scope): Promise<MyRoom[]> {
  if (scope.role !== "faculty") return [];
  return (await db.query<MyRoom>(`SELECT p.id AS plan,r.room_id,cr.name AS room,cr.location,lower(p.slot) AS start,upper(p.slot) AS finish,
      (SELECT count(*)::int FROM exam_seat s WHERE (s.institution_id,s.plan_id,s.room_id)=(r.institution_id,r.plan_id,r.room_id)) AS students
    FROM exam_seating_plan p JOIN exam_seating_room r ON (r.institution_id,r.plan_id)=(p.institution_id,p.id) JOIN campus_resource cr ON (cr.institution_id,cr.id)=(r.institution_id,r.room_id)
    WHERE p.institution_id=$1 AND p.state='published' AND upper(p.slot)>clock_timestamp()-interval '2 days' AND ${invigilates} ORDER BY lower(p.slot),cr.name LIMIT 60`,
  [scope.institution, scope.account, scope.role])).rows;
}

export async function seatingHome(scope: Scope) {
  const cell = await hasDuty(scope, "exam_cell");
  if (!cell && !["faculty", "hod", "principal"].includes(scope.role)) return null;
  const [plans, open, rooms] = await Promise.all([cell || scope.role !== "faculty" ? summaries(scope, cell) : [], cell ? openSittings(scope) : [], myRooms(scope)]);
  return { cell, plans, open, rooms };
}

export type PlanSeat = { student_id: string; name: string; section: string; course_id: string; course: string; room_id: string; row: number; seat: number; fixed: boolean };
/** Everything the exam cell works with on one plan; null for everybody else. */
export async function seatingPlan(scope: Scope, id: string) {
  if (!z.uuid().safeParse(id).success || !(await hasDuty(scope, "exam_cell"))) return null;
  const at = [scope.institution, id];
  const { rows: [plan] } = await db.query<PlanRow & { start: Date; finish: Date; prepared: string; published: string | null; published_at: Date | null; approval_note: string | null; withdraw_reason: string | null; replaced_by: string | null }>(
    `SELECT ${planColumns},lower(p.slot) AS start,upper(p.slot) AS finish,u.name AS prepared,pu.name AS published,p.published_at,p.approval_note,p.withdraw_reason,
       (SELECT q.id FROM exam_seating_plan q WHERE q.institution_id=p.institution_id AND q.replaces_id=p.id AND q.state<>'withdrawn' ORDER BY q.created_at DESC LIMIT 1) AS replaced_by
     FROM exam_seating_plan p JOIN "user" u ON u.id=p.prepared_by LEFT JOIN "user" pu ON pu.id=p.published_by WHERE p.institution_id=$1 AND p.id=$2`, at);
  if (!plan) return null;
  const draft = plan.state === "draft";
  const [sittings, rooms, invigilators, seats, students, others, made, check, options, faculty, open] = await Promise.all([
    db.query<{ id: string; name: string; students: number }>(`SELECT e.id,c.name||' · '||s.name||' · '||e.title AS name,(SELECT count(*)::int FROM (${expected}) d WHERE d.sitting_id=e.id) AS students
      FROM exam_seating_sitting x JOIN exam_sitting e ON (e.institution_id,e.id)=(x.institution_id,x.sitting_id) JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(e.institution_id,e.section_id) WHERE x.institution_id=$1 AND x.plan_id=$2 ORDER BY name,e.id`, at),
    db.query<RoomRow & { location: string }>(`SELECT r.room_id AS id,cr.name,cr.location,r.rows_count,r.seats_per_row,r.unusable,r.easy,cr.capacity FROM exam_seating_room r
      JOIN campus_resource cr ON (cr.institution_id,cr.id)=(r.institution_id,r.room_id) WHERE r.institution_id=$1 AND r.plan_id=$2 ORDER BY cr.name,cr.id`, at),
    db.query<{ room_id: string; id: string; name: string }>(`SELECT v.room_id,u.id,u.name FROM exam_seating_invigilator v JOIN "user" u ON u.id=v.account_id WHERE v.institution_id=$1 AND v.plan_id=$2 ORDER BY u.name,u.id`, at),
    planSeats(db, scope.institution, id),
    db.query<{ id: string; name: string; section: string; easy: boolean }>(`WITH due AS (${expected}) SELECT DISTINCT ON (name,d.student_id) d.student_id AS id,${studentName("$1", "d.student_id")} AS name,sec.name AS section,
        EXISTS (SELECT 1 FROM exam_easy_seat z WHERE z.institution_id=$1 AND z.student_id=d.student_id) AS easy FROM due d JOIN "user" u ON u.id=d.student_id
      JOIN exam_sitting e ON e.institution_id=$1 AND e.id=d.sitting_id JOIN section sec ON (sec.institution_id,sec.id)=(e.institution_id,e.section_id) ORDER BY name,d.student_id`, at),
    draft ? db.query<{ id: string; name: string }>(checkers, at) : null,
    db.query<{ id: string; name: string }>(`SELECT u.id,u.name FROM "user" u WHERE u.id IN (${makers}) ORDER BY u.name,u.id`, at),
    plan.state === "withdrawn" || plan.over ? { block: [], warn: [] } : problems(db, scope.institution, id),
    draft ? db.query<{ id: string; name: string; location: string; capacity: number | null; taken: string | null }>(`SELECT cr.id,cr.name,cr.location,cr.capacity,${roomTaken("cr.id")} AS taken FROM campus_resource cr
      JOIN exam_seating_plan p ON p.institution_id=cr.institution_id AND p.id=$2 WHERE cr.institution_id=$1 AND cr.kind='room' ORDER BY cr.name,cr.location LIMIT 400`, at) : null,
    draft || plan.state === "published" && !plan.over ? db.query<{ id: string; name: string; taken: string | null }>(`SELECT u.id,u.name,${personTaken("u.id")} AS taken FROM (SELECT DISTINCT account_id FROM membership WHERE institution_id=$1 AND role='faculty' AND ended_at IS NULL) f
      JOIN "user" u ON u.id=f.account_id JOIN exam_seating_plan p ON p.institution_id=$1 AND p.id=$2 JOIN institution i ON i.id=p.institution_id ORDER BY u.name,u.id LIMIT 600`, at) : null,
    draft ? openSittings(scope, id) : [],
  ]);
  return { ...plan, makers: made.rows.length ? made.rows.map(m => m.name) : [plan.prepared], mine: plan.prepared_by === scope.account || made.rows.some(m => m.id === scope.account), sittings: sittings.rows, rooms: rooms.rows, invigilators: invigilators.rows, seats, students: students.rows, others: others?.rows ?? [],
    problems: check, options: options?.rows ?? [], faculty: faculty?.rows ?? [], open,
    ...countNeighbours(seats.map(s => ({ student: s.student_id, paper: s.course_id, room: s.room_id, row: s.row, seat: s.seat }))) };
}
export type SeatingPlan = NonNullable<Awaited<ReturnType<typeof seatingPlan>>>;

async function planSeats(client: Querier, institution: string, plan: string, room: string | null = null) {
  return (await client.query<PlanSeat>(`SELECT s.student_id,${studentName("$1", "s.student_id")} AS name,sec.name AS section,c.id AS course_id,c.name AS course,s.room_id,s.row_no AS row,s.seat_no AS seat,s.fixed
    FROM exam_seat s JOIN "user" u ON u.id=s.student_id JOIN exam_sitting e ON (e.institution_id,e.id)=(s.institution_id,s.sitting_id) JOIN section sec ON (sec.institution_id,sec.id)=(e.institution_id,e.section_id)
    JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE s.institution_id=$1 AND s.plan_id=$2 AND ($3::uuid IS NULL OR s.room_id=$3) ORDER BY s.room_id,s.row_no,s.seat_no`, [institution, plan, room])).rows;
}

export type RoomNote = { id: string; note: string; by: string; recorded_at: Date };
/** One room's list: the exam cell (any plan), or that room's own invigilator once published. An invigilator sees the notes
 * they wrote; the exam cell sees all. Who needs an easy-to-reach seat is never part of it. */
export async function roomSheet(scope: Scope, plan: string, room: string) {
  if (![plan, room].every(id => z.uuid().safeParse(id).success)) return null;
  const { rows: [head] } = await db.query<{ room: string; location: string; start: Date; finish: Date; state: PlanRow["state"]; rows_count: number; seats_per_row: number; cell: boolean; mine: boolean; open: boolean; college: string }>(
    `SELECT cr.name AS room,cr.location,lower(p.slot) AS start,upper(p.slot) AS finish,p.state,r.rows_count,r.seats_per_row,${holdsDuty("exam_cell")} AS cell,${invigilates} AS mine,${recordOpen} AS open,i.name AS college
     FROM exam_seating_room r JOIN exam_seating_plan p ON (p.institution_id,p.id)=(r.institution_id,r.plan_id) JOIN campus_resource cr ON (cr.institution_id,cr.id)=(r.institution_id,r.room_id)
     JOIN institution i ON i.id=p.institution_id WHERE r.institution_id=$1 AND r.plan_id=$4 AND r.room_id=$5`, [scope.institution, scope.account, scope.role, plan, room]);
  if (!head || !(head.cell || head.mine)) return null;
  const at = [scope.institution, plan, room];
  const [seats, people, absent, notes] = await Promise.all([planSeats(db, scope.institution, plan, room),
    db.query<{ name: string }>(`SELECT u.name FROM exam_seating_invigilator v JOIN "user" u ON u.id=v.account_id WHERE v.institution_id=$1 AND v.plan_id=$2 AND v.room_id=$3 ORDER BY u.name`, at),
    db.query<{ student_id: string }>(`SELECT student_id FROM (SELECT DISTINCT ON (student_id) student_id,kind FROM exam_room_record WHERE institution_id=$1 AND plan_id=$2 AND room_id=$3 AND student_id IS NOT NULL
      ORDER BY student_id,id DESC) x WHERE kind='absent'`, at),
    db.query<RoomNote>(`SELECT x.id::text,x.note,u.name AS by,x.recorded_at FROM exam_room_record x JOIN "user" u ON u.id=x.recorded_by WHERE x.institution_id=$1 AND x.plan_id=$2 AND x.room_id=$3
      AND x.kind='incident' AND ($4 OR x.recorded_by=$5) ORDER BY x.id`, [...at, head.cell, scope.account])]);
  const away = new Set(absent.rows.map(r => r.student_id));
  return { ...head, plan, room_id: room, invigilators: people.rows.map(p => p.name), notes: notes.rows,
    seats: seats.map(s => ({ student_id: s.student_id, name: s.name, section: s.section, course: s.course, row: s.row, seat: s.seat, absent: away.has(s.student_id) })) };
}
