import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { decideOne } from "./operations";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// DH-018: department laboratories. The office records which rooms and pieces of equipment are a department's labs.
// The head of that department sees each lab room's taken and free times for a day or a week, the state of the lab's
// equipment, and requests a lab for one of the department's course sections, once, every day (except Sunday) over a
// date range, or weekly. A request becomes one ordinary facility booking per date, so the office decides it in the same
// booking queue and with the same clash checks (OP-014), one date at a time or all waiting dates together. Requests
// that clash with a class, a published exam, an approved booking or a confirmed event booking are refused up front.

const unavailable = stale;
const OPEN = "08:00", CLOSE = "18:00";
export const repeatLabels = { once: "Once", daily: "Every day except Sunday", weekly: "Every week on the same day" } as const;
const MAX_DATES = 40;

const hodDepartments = `SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL`;
async function lockHod(client: PoolClient, scope: Scope) {
  if (scope.role !== "hod") throw onlyFor("hod");
  const { rowCount } = await client.query(`${hodDepartments} FOR SHARE`, [scope.institution, scope.account]);
  if (!rowCount) throw unavailable();
}
async function lockAdmin(client: PoolClient, scope: Scope) {
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account]);
  if (scope.role !== "admin" || !rowCount) throw unavailable();
}

// Confirmed use of a room: classes, published exams, approved bookings and confirmed event bookings ($1 institution).
const taken = `SELECT cs.room_id AS room,cs.slot,'class' AS kind FROM class_session cs WHERE cs.institution_id=$1 AND cs.state IN ('published','conducted')
  UNION ALL SELECT e.room_id,e.slot,'exam' FROM exam_sitting e WHERE e.institution_id=$1 AND e.state='published'
  UNION ALL SELECT b.resource_id,b.slot,'booked' FROM facility_booking b WHERE b.institution_id=$1 AND b.state='approved'
  UNION ALL SELECT rb.resource_id,rb.slot,'event' FROM resource_booking rb WHERE rb.institution_id=$1 AND rb.state='confirmed'`;

export type LabRoom = { id: string; name: string; location: string; capacity: number | null; department: string };
export type LabEquipment = { id: string; name: string; location: string; department: string; state: "available" | "on loan" | "overdue";
  due_on: string | null; service_due: string | null; service_overdue: boolean };
export type Interval = { starts_at: Date; ends_at: Date };
export type LabTime = Interval & { kind: "class" | "exam" | "booked" | "event" | "requested" };
export type LabDay = { date: string; room: string; taken: LabTime[]; requested: LabTime[]; free: Interval[] };

const view = z.object({ date: z.iso.date().optional(), span: z.enum(["day", "week"]).default("day") }).strict();

/** HOD: their departments' lab rooms and equipment, and each room's taken, requested and free times (08:00 to 18:00). */
export async function departmentLabs(scope: Scope, raw: unknown = {}) {
  if (scope.role !== "hod") return null;
  const input = view.parse(raw);
  const args = [scope.institution, scope.account];
  const [{ rows: rooms }, { rows: equipment }, { rows: [today] }] = await Promise.all([
    db.query<LabRoom>(`SELECT r.id,r.name,r.location,r.capacity,d.name AS department FROM campus_resource r
      JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.lab_department_id)
      WHERE r.institution_id=$1 AND r.kind='room' AND r.lab_department_id IN (${hodDepartments}) ORDER BY d.name,r.name`, args),
    db.query<LabEquipment>(`WITH t AS (SELECT (clock_timestamp() AT TIME ZONE timezone)::date AS today FROM institution WHERE id=$1)
      SELECT r.id,r.name,r.location,d.name AS department,
        CASE WHEN l.id IS NULL THEN 'available' WHEN l.due_on < t.today THEN 'overdue' ELSE 'on loan' END AS state,
        to_char(l.due_on,'YYYY-MM-DD') AS due_on,to_char(m.due_on,'YYYY-MM-DD') AS service_due,coalesce(m.due_on < t.today,false) AS service_overdue
      FROM campus_resource r JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.lab_department_id) CROSS JOIN t
      LEFT JOIN custody_loan l ON (l.institution_id,l.resource_id)=(r.institution_id,r.id) AND l.returned_at IS NULL
      LEFT JOIN equipment_maintenance m ON (m.institution_id,m.resource_id)=(r.institution_id,r.id) AND m.completed_at IS NULL
      WHERE r.institution_id=$1 AND r.kind='equipment' AND r.lab_department_id IN (${hodDepartments}) ORDER BY d.name,r.name`, args),
    db.query<{ today: string }>("SELECT to_char((clock_timestamp() AT TIME ZONE timezone)::date,'YYYY-MM-DD') AS today FROM institution WHERE id=$1", [scope.institution]),
  ]);
  const date = input.date ?? today.today, length = input.span === "week" ? 7 : 1;
  const { rows: windows } = await db.query<{ date: string; opens: Date; closes: Date }>(`SELECT to_char(d,'YYYY-MM-DD') AS date,
      (d::date + $3::time) AT TIME ZONE i.timezone AS opens,(d::date + $4::time) AT TIME ZONE i.timezone AS closes
    FROM institution i, generate_series($2::date,$2::date+($5::int-1),interval '1 day') d WHERE i.id=$1 ORDER BY 1`, [scope.institution, date, OPEN, CLOSE, length]);
  const ids = rooms.map(room => room.id);
  const busy = !ids.length ? [] : (await db.query<LabTime & { room: string }>(`WITH span AS (SELECT tstzrange($3::timestamptz,$4::timestamptz) AS w),
      busy AS (${taken} UNION ALL SELECT b.resource_id,b.slot,'requested' FROM facility_booking b WHERE b.institution_id=$1 AND b.state='requested')
    SELECT b.room,lower(b.slot) AS starts_at,upper(b.slot) AS ends_at,b.kind FROM busy b,span WHERE b.room=ANY($2::uuid[]) AND b.slot && span.w
    ORDER BY 2,3`, [scope.institution, ids, windows[0].opens, windows[windows.length - 1].closes])).rows;
  const days: LabDay[] = [];
  for (const window of windows) for (const room of rooms) {
    const within = busy.filter(b => b.room === room.id && b.starts_at < window.closes && b.ends_at > window.opens)
      .map(b => ({ kind: b.kind, starts_at: new Date(Math.max(+b.starts_at, +window.opens)), ends_at: new Date(Math.min(+b.ends_at, +window.closes)) }));
    const held = within.filter(b => b.kind !== "requested"), requested = within.filter(b => b.kind === "requested");
    const free: Interval[] = [];
    let cursor = +window.opens;
    for (const b of [...held].sort((x, y) => +x.starts_at - +y.starts_at)) {
      if (+b.starts_at - cursor >= 15 * 60000) free.push({ starts_at: new Date(cursor), ends_at: b.starts_at });
      cursor = Math.max(cursor, +b.ends_at);
    }
    if (+window.closes - cursor >= 15 * 60000) free.push({ starts_at: new Date(cursor), ends_at: window.closes });
    days.push({ date: window.date, room: room.id, taken: held, requested, free });
  }
  return { date, span: input.span, opens: OPEN, closes: CLOSE, rooms, equipment, days };
}

export type LabAllocation = { id: string; room: string; room_id: string; department: string; course: string; section: string; requested_by: string;
  repeat: keyof typeof repeatLabels; first_on: string; last_on: string; starts: string; minutes: number; purpose: string; created_at: Date;
  state: "requested" | "approved" | "declined" | "partly approved" | "cancelled"; requested_count: number; approved: number; declined: number; cancelled: number;
  dates: { id: string; starts_at: string; state: string; reason: string | null }[] };

/** HOD: their departments' allocation requests. Office: every request, those with dates still waiting first. */
export async function labAllocations(scope: Scope) {
  const visible = scope.role === "hod" ? `a.department_id IN (${hodDepartments})` : scope.role === "admin" ? "true" : null;
  if (!visible) return [];
  return (await db.query<LabAllocation>(`SELECT a.id,r.name AS room,r.id AS room_id,d.name AS department,c.name AS course,s.name AS section,u.name AS requested_by,
      a.repeat,to_char(a.first_on,'YYYY-MM-DD') AS first_on,to_char(a.last_on,'YYYY-MM-DD') AS last_on,to_char(a.starts,'HH24:MI') AS starts,a.minutes,a.purpose,a.created_at,
      x.requested AS requested_count,x.approved,x.declined,x.cancelled,
      CASE WHEN x.requested>0 THEN 'requested' WHEN x.approved>0 AND x.declined=0 THEN 'approved' WHEN x.approved>0 THEN 'partly approved'
        WHEN x.declined>0 THEN 'declined' ELSE 'cancelled' END AS state,x.dates
    FROM lab_allocation a JOIN campus_resource r ON (r.institution_id,r.id)=(a.institution_id,a.resource_id)
    JOIN department d ON (d.institution_id,d.id)=(a.institution_id,a.department_id) JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN "user" u ON u.id=a.requested_by
    CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE b.state='requested')::int AS requested,count(*) FILTER (WHERE b.state='approved')::int AS approved,
        count(*) FILTER (WHERE b.state='declined')::int AS declined,count(*) FILTER (WHERE b.state='cancelled')::int AS cancelled,
        json_agg(json_build_object('id',b.id,'starts_at',lower(b.slot),'state',b.state,'reason',b.reason) ORDER BY lower(b.slot)) AS dates
      FROM facility_booking b WHERE (b.institution_id,b.allocation_id)=(a.institution_id,a.id)) x
    WHERE a.institution_id=$1 AND ${visible}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY (x.requested>0) DESC,a.created_at DESC LIMIT 60`, [scope.institution, scope.account, scope.role])).rows;
}

/** HOD: the department's course sections that a lab can be requested for. */
export async function labOfferings(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<{ id: string; label: string }>(`SELECT o.id,c.name||' · '||s.name||' · '||t.name AS label FROM offering o
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    WHERE o.institution_id=$1 AND c.department_id IN (${hodDepartments}) ORDER BY 2 LIMIT 200`, [scope.institution, scope.account])).rows;
}

const requestInput = z.object({ room: z.uuid(), offering: z.uuid(), purpose: z.string().trim().min(1).max(200), repeat: z.enum(["once", "daily", "weekly"]),
  first_on: z.iso.date(), last_on: z.iso.date().optional(), starts: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), minutes: z.coerce.number().int().min(15).max(600) }).strict();

/** HOD: request one of their department's lab rooms for one of their department's course sections. */
export function requestLabAllocation(scope: Scope, raw: unknown) {
  const input = requestInput.parse(raw);
  const last = input.repeat === "once" ? input.first_on : input.last_on ?? input.first_on;
  if (last < input.first_on) throw new WorkflowError("The last date must be on or after the first date.");
  if ((Date.parse(last) - Date.parse(input.first_on)) / 86400000 > 120) throw new WorkflowError("Choose a date range of at most 120 days.");
  return transaction(async client => {
    await lockHod(client, scope);
    const { rows: [lab] } = await client.query<{ department_id: string; name: string }>(`SELECT lab_department_id AS department_id,name FROM campus_resource
      WHERE institution_id=$1 AND id=$3 AND kind='room' AND lab_department_id IN (${hodDepartments})`, [scope.institution, scope.account, input.room]);
    if (!lab) throw new WorkflowError("Choose a laboratory of your department.");
    const { rows: [offering] } = await client.query<{ label: string }>(`SELECT c.name||' · '||s.name AS label FROM offering o
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      WHERE o.institution_id=$1 AND o.id=$3 AND c.department_id IN (${hodDepartments})`, [scope.institution, scope.account, input.offering]);
    if (!offering) throw new WorkflowError("Choose a course section of your department.");
    const { rows: dates } = await client.query<{ on: string; slot: string; future: boolean }>(`SELECT to_char(d,'YYYY-MM-DD') AS on,
        tstzrange((d::date + $4::time) AT TIME ZONE i.timezone,(d::date + $4::time) AT TIME ZONE i.timezone + make_interval(mins=>$5::int))::text AS slot,
        (d::date + $4::time) AT TIME ZONE i.timezone > clock_timestamp() AS future
      FROM institution i, generate_series($2::date,$3::date,interval '1 day') d
      WHERE i.id=$1 AND ($6='once' OR ($6='daily' AND extract(isodow FROM d)<7) OR ($6='weekly' AND extract(isodow FROM d)=extract(isodow FROM $2::date)))
      ORDER BY d`, [scope.institution, input.first_on, last, input.starts, input.minutes, input.repeat]);
    if (!dates.length) throw new WorkflowError("No dates fall in that range.");
    if (dates.length > MAX_DATES) throw new WorkflowError(`Choose at most ${MAX_DATES} dates in one request.`);
    if (!dates[0].future) throw new WorkflowError("Choose a future start.");
    // Lock the room's bookings so two requests cannot both pass the clash check.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`lab:${scope.institution}:${input.room}`]);
    const { rows: [clash] } = await client.query<{ on: string; kind: string }>(`WITH busy AS (${taken})
      SELECT to_char(lower(d.slot) AT TIME ZONE i.timezone,'DD Mon YYYY') AS on,b.kind FROM unnest($3::tstzrange[]) AS d(slot)
      JOIN busy b ON b.room=$2 AND b.slot && d.slot JOIN institution i ON i.id=$1 ORDER BY lower(d.slot) LIMIT 1`,
    [scope.institution, input.room, dates.map(row => row.slot)]);
    if (clash) throw new WorkflowError(`${lab.name} is already taken on ${clash.on} (${{ class: "a class", exam: "an exam", booked: "an approved booking", event: "an event booking" }[clash.kind] ?? "in use"}). Choose another time or laboratory.`);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO lab_allocation (institution_id,department_id,resource_id,offering_id,requested_by,repeat,first_on,last_on,starts,minutes,purpose)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::time,$10,$11) RETURNING id`,
    [scope.institution, lab.department_id, input.room, input.offering, scope.account, input.repeat, input.first_on, last, input.starts, input.minutes, input.purpose]);
    const purpose = `${offering.label}: ${input.purpose}`.slice(0, 300);
    const { rows: bookings } = await client.query<{ id: string }>(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot,allocation_id)
      SELECT $1,$2,$3,$4,d.slot,$5 FROM unnest($6::tstzrange[]) AS d(slot) RETURNING id`, [scope.institution, input.room, scope.account, purpose, row.id, dates.map(d => d.slot)]);
    // After its dates: the office is told of a request whose dates wait (lib/waiting.ts).
    await audit(client, scope, row.id, "lab_allocation.requested");
    for (const booking of bookings) await audit(client, scope, booking.id, "booking.requested");
    return { id: row.id, dates: bookings.length };
  });
}

const decideInput = z.object({ allocation: z.uuid(), decision: z.enum(["approved", "declined"]), reason: z.string().trim().min(1).max(500) }).strict();
/** Office: decide every date of one allocation that is still waiting, with the booking queue's own checks. A clash on any
 * date stops the whole decision so the department never gets half an allocation by accident. */
export function decideLabAllocation(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  return transaction(async client => {
    await lockAdmin(client, scope);
    const { rows: waiting } = await client.query<{ id: string; on: string }>(`SELECT b.id,to_char(lower(b.slot) AT TIME ZONE i.timezone,'DD Mon YYYY') AS on
      FROM facility_booking b JOIN institution i ON i.id=b.institution_id JOIN lab_allocation a ON (a.institution_id,a.id)=(b.institution_id,b.allocation_id)
      WHERE b.institution_id=$1 AND b.allocation_id=$2 AND b.state='requested' ORDER BY lower(b.slot) FOR UPDATE OF b`, [scope.institution, input.allocation]);
    if (!waiting.length) throw new WorkflowError("No date in this request is waiting for a decision.");
    for (const booking of waiting) await decideOne(client, scope, { booking: booking.id, decision: input.decision, reason: input.reason }, ` (${booking.on})`);
    await audit(client, scope, input.allocation, `lab_allocation.${input.decision}`);
    return waiting.length;
  });
}

/** Office: the rooms and equipment that can be recorded as labs, with their current department. */
export async function labResources(scope: Scope) {
  if (scope.role !== "admin") return null;
  const args = [scope.institution, scope.account];
  const [{ rows: resources }, { rows: departments }] = await Promise.all([
    db.query<{ id: string; name: string; kind: string; location: string; department: string | null }>(`SELECT r.id,r.name,r.kind,r.location,d.name AS department
      FROM campus_resource r LEFT JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.lab_department_id)
      WHERE r.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
      ORDER BY r.kind DESC,r.name LIMIT 300`, args),
    db.query<{ id: string; name: string }>(`SELECT id,name FROM department WHERE institution_id=$1
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL) ORDER BY name`, args)]);
  return { resources, departments };
}

/** Office: record a room or piece of equipment as a department's laboratory, or clear it. */
export function setLabDepartment(scope: Scope, raw: unknown) {
  const input = z.object({ resource: z.uuid(), department: z.union([z.uuid(), z.literal("")]) }).strict().parse(raw);
  return transaction(async client => {
    await lockAdmin(client, scope);
    if (input.department && !(await client.query("SELECT 1 FROM department WHERE institution_id=$1 AND id=$2", [scope.institution, input.department])).rowCount)
      throw new WorkflowError("Choose a department.");
    const { rowCount } = await client.query("UPDATE campus_resource SET lab_department_id=$3 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.resource, input.department || null]);
    if (!rowCount) throw new WorkflowError("Choose a room or piece of equipment.");
    await audit(client, scope, input.resource, input.department ? "resource.lab_assigned" : "resource.lab_cleared");
  });
}
