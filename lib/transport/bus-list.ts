import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "../assignments";
import { db, transaction } from "../db";
import type { GuardianActor } from "../guardian";
import type { Scope } from "../scope";
import { notSuspendedSql } from "../suspension-sql";
import { transportMemberSql } from "./catalog";
import { computeTransportEta, type RoutePoint } from "./eta";
import { holdTransportAccess } from "./guardian-map";
import { tellStopRemoved, type RemovedStop } from "./bus-alerts";
import { clearLostChoices, followEvening, lockBuses, lockRoutes, publishedStops, publishRevision, startEvening, type LostChoice } from "./route-revision";
import { joinGroups } from "./stop-names";
import { nameKey, parseBusSheet, pickLinks, renamedStops, sheetTimeText, stopKey, timeMinutes, type BusSheet, type OddRow } from "./bus-list-sheet";

// Bus list (db/999_zzzzzzzz_bus_list.sql): the college's own sheet of buses, riders and pickup times, with no map positions.
// - The office (admin or transport role) imports the sheet (preview, then confirm), sets each bus's number plate and,
//   once a route's stops are on the map, the published route it runs as, and sees every change riders make.
// - A student or teacher sees their own bus, their stop and the stop list with rider COUNTS only (never other riders'
//   names), and can change their bus and stop; every change is logged for the office.
// - A guardian with a live transport grant sees their linked student's bus the same way.
// Live data joins only where a link exists: a bus with a route_id and the rider's active trip on that route.

const unavailable = () => new WorkflowError("The bus list is unavailable for this workspace.");
const fail = (message: string): never => { throw new WorkflowError(message); };
const officeWrite = ["admin", "transport"] as const;
const officeRead = ["admin", "transport", "principal"] as const;
export const canManageBusList = (s: Scope) => (officeWrite as readonly string[]).includes(s.role);
export const canSeeBusList = (s: Scope) => (officeRead as readonly string[]).includes(s.role);
const riderRoles = ["student", "faculty"] as const;

async function holdMember(c: PoolClient, s: Scope, roles: readonly string[]) {
  if (!roles.includes(s.role) || !(await c.query(`${transportMemberSql("$2", "$3")} FOR SHARE`, [s.institution, s.account, s.role])).rowCount) throw unavailable();
}
async function isMember(s: Scope, roles: readonly string[]) {
  return roles.includes(s.role) && Boolean((await db.query(transportMemberSql("$2", "$3"), [s.institution, s.account, s.role])).rowCount);
}

/** routeStop: the stable route stop this pickup point runs as (once the office got the bus ready for trips); placed: whether
 * that stop has a position on the map yet (null when not linked). */
export type BusStopView = { id: string; label: string; time: number | null; riders: number; routeStop: string | null; placed: boolean | null;
  lat: number | null; lon: number | null };
export type BusView = { id: string; code: string; area: string; plate: string | null; driverName: string | null; driverPhone: string | null;
  inchargeName: string | null; inchargePhone: string | null; routeId: string | null; stops: BusStopView[] };
type BusRow = { id: string; code: string; area: string; plate: string | null; driver_name: string | null; driver_phone: string | null;
  incharge_name: string | null; incharge_phone: string | null; route_id: string | null };
const busColumns = "b.id,b.code,b.area,b.plate,b.driver_name,b.driver_phone,b.incharge_name,b.incharge_phone,b.route_id";

async function stopsOf(c: Pick<PoolClient, "query">, institution: string, buses: string[]) {
  const { rows } = await c.query<{ bus_id: string; id: string; label: string; time: string | null; riders: number; route_stop: string | null;
    place: { lat: number | null; lon: number | null } | null }>(`
    SELECT s.bus_id,s.id,s.label,to_char(s.pickup_time,'HH24:MI') AS time,
      -- Linked only while the bus still runs as that route (the office can point a bus at another route later).
      CASE WHEN EXISTS (SELECT 1 FROM transport_bus b WHERE (b.institution_id,b.id,b.route_id)=(s.institution_id,s.bus_id,s.route_id))
        THEN s.route_stop_id END AS route_stop,
      (SELECT jsonb_build_object('lat',x.lat,'lon',x.lon) FROM transport_route r JOIN transport_route_stop x
        ON (x.institution_id,x.route_id,x.revision)=(r.institution_id,r.id,r.published_revision)
        WHERE (r.institution_id,r.id)=(s.institution_id,s.route_id) AND x.stop_id=s.route_stop_id) AS place,
      (SELECT count(*)::int FROM transport_bus_rider r WHERE (r.institution_id,r.bus_id,r.stop_id)=(s.institution_id,s.bus_id,s.id) AND r.active) AS riders
    FROM transport_bus_stop s WHERE s.institution_id=$1 AND s.bus_id=ANY($2::uuid[]) AND s.stop_order IS NOT NULL
    ORDER BY s.bus_id,s.stop_order`, [institution, buses]);
  const out = new Map<string, BusStopView[]>();
  for (const r of rows) out.set(r.bus_id, [...(out.get(r.bus_id) ?? []), { id: r.id, label: r.label, time: timeMinutes(r.time), riders: r.riders,
    routeStop: r.route_stop, placed: r.route_stop ? r.place?.lat != null : null,
    lat: r.route_stop && r.place?.lat != null ? Number(r.place.lat) : null, lon: r.route_stop && r.place?.lon != null ? Number(r.place.lon) : null }]);
  return out;
}
const view = (b: BusRow, stops: Map<string, BusStopView[]>): BusView => ({ id: b.id, code: b.code, area: b.area, plate: b.plate,
  driverName: b.driver_name, driverPhone: b.driver_phone, inchargeName: b.incharge_name, inchargePhone: b.incharge_phone,
  routeId: b.route_id, stops: stops.get(b.id) ?? [] });

/** The rider's active trip on the published route this bus runs as, when the office has linked one. Students only. */
async function liveTripOf(c: Pick<PoolClient, "query">, institution: string, student: string, route: string | null) {
  if (!route) return null;
  const { rows: [t] } = await c.query<{ id: string }>(`SELECT t.id FROM transport_trip t
    JOIN transport_trip_rider p ON (p.institution_id,p.trip_id)=(t.institution_id,t.id) AND p.student_id=$3 AND p.released_at IS NULL
    WHERE t.institution_id=$1 AND t.route_id=$2 AND t.state='active' AND t.started_at IS NOT NULL AND t.ended_at IS NULL
      AND (t.mode='simulated' OR $4::boolean) ORDER BY t.started_at DESC LIMIT 1`,
  [institution, route, student, process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true"]);
  return t?.id ?? null;
}

/** Progress of the bus's running trip, for the stop rail of everyone on this bus: passed and expected times per stop only
 * (no position, no other riders). From the bus position on the placed stops and from recorded arrivals. */
export type BusLive = { trip: string; updatedAt: string | null; stops: { id: string; label: string; passed: boolean; expected: string | null }[] };
async function busLiveOf(c: Pick<PoolClient, "query">, institution: string, route: string | null): Promise<BusLive | null> {
  if (!route) return null;
  const { rows: [t] } = await c.query<{ id: string; departure: Date; stops: RoutePoint[];
    fix: { lat: number; lon: number; observedAt: string; receivedAt: string } | null }>(`
    SELECT t.id,t.scheduled_departure_at AS departure,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',rs.stop_id,'label',rs.label,'lat',rs.lat,'lon',rs.lon,'offset',rs.arrival_offset_min,
          'arrival',arr.recorded_at) ORDER BY rs.stop_order)
        FROM transport_route_stop rs
        LEFT JOIN transport_stop_event arr ON (arr.institution_id,arr.trip_id,arr.stop_id,arr.event_kind)=(t.institution_id,t.id,rs.stop_id,'arrival')
        WHERE (rs.institution_id,rs.route_id,rs.revision)=(t.institution_id,t.route_id,t.revision)),'[]') AS stops,
      (SELECT jsonb_build_object('lat',x.latitude,'lon',x.longitude,'observedAt',x.observed_at,'receivedAt',x.received_at)
        FROM transport_latest_position l JOIN transport_position x ON (x.institution_id,x.id)=(l.institution_id,l.position_id)
        WHERE (l.institution_id,l.trip_id)=(t.institution_id,t.id) AND (x.trip_id,x.vehicle_id)=(t.id,t.vehicle_id) AND x.source=t.mode
          AND NOT x.quarantined AND x.observed_at>=t.started_at) AS fix
    FROM transport_trip t WHERE t.institution_id=$1 AND t.route_id=$2 AND t.state='active' AND t.started_at IS NOT NULL
      AND (t.mode='simulated' OR $3::boolean) ORDER BY t.started_at DESC LIMIT 1`,
  [institution, route, process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true"]);
  if (!t) return null;
  const eta = computeTransportEta({ departure: t.departure.toISOString(), stops: t.stops, pickup: "", fix: t.fix, now: new Date() });
  const arrived = t.stops.flatMap(x => x.arrival ? [Date.parse(x.arrival)] : []);
  const updated = Math.max(t.fix ? Date.parse(t.fix.observedAt) : 0, ...arrived);
  return { trip: t.id, updatedAt: updated > 0 ? new Date(updated).toISOString() : null,
    stops: eta.timeline.map(x => ({ id: x.id, label: x.label, passed: x.passed, expected: x.expected })) };
}

/** evening: the bus's trip back from college is the one shown (its stops reversed, drop times estimated); departure in
 * minutes after midnight, India time. removed: the rider's stop left the bus list and they have not chosen another. */
export type MyBus = { bus: BusView; stop: string | null; removed: boolean; liveTrip: string | null; live: BusLive | null; evening: { departure: number } | null };
const activeTripOn = async (c: Pick<PoolClient, "query">, institution: string, route: string) => Boolean((await c.query(`SELECT 1 FROM transport_trip
  WHERE institution_id=$1 AND route_id=$2 AND state='active' AND started_at IS NOT NULL AND ended_at IS NULL LIMIT 1`, [institution, route])).rowCount);
/** India time of day in minutes. */
export const istMinutes = (now: Date) => Math.floor((now.getTime() / 60_000 + 330) % 1440);
/** Morning or evening: a running trip decides; otherwise the trip back from college from noon (India time). */
export async function eveningShown(c: Pick<PoolClient, "query">, institution: string, inbound: string | null, outbound: string | null, now = new Date()) {
  if (!outbound) return false;
  if (await activeTripOn(c, institution, outbound)) return true;
  if (inbound && await activeTripOn(c, institution, inbound)) return false;
  return istMinutes(now) >= 12 * 60;
}
/**
 * The bus's stops for the trip back from college (db/999_zzzzzzzzzzzzzz_return_trips.sql): the morning pickup points in
 * reverse road order, each linked to its mirrored stop, with the estimated drop time (departure plus the stop's minutes).
 */
async function eveningStops(c: Pick<PoolClient, "query">, institution: string, outbound: string, morning: BusStopView[]) {
  const { rows } = await c.query<{ stop_id: string; mirror: string; offset: number; ord: number; departure: string | null }>(`
    SELECT m.stop_id,m.mirror_stop_id AS mirror,rs.arrival_offset_min AS offset,rs.stop_order AS ord,
      (SELECT to_char(x.departure,'HH24:MI') FROM transport_schedule x WHERE x.institution_id=r.institution_id AND x.route_id=r.id AND x.active
        AND x.revision=r.published_revision ORDER BY (x.weekday=EXTRACT(ISODOW FROM (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')))::int DESC,x.departure LIMIT 1) AS departure
    FROM transport_route r
    JOIN transport_route_stop rs ON (rs.institution_id,rs.route_id,rs.revision)=(r.institution_id,r.id,r.published_revision)
    JOIN transport_stop_mirror m ON (m.institution_id,m.mirror_route_id,m.mirror_stop_id)=(rs.institution_id,rs.route_id,rs.stop_id)
    WHERE r.institution_id=$1 AND r.id=$2 ORDER BY rs.stop_order`, [institution, outbound]);
  const departure = timeMinutes(rows[0]?.departure ?? null);
  if (departure === null) return null;
  const byStop = new Map(morning.filter(x => x.routeStop).map(x => [x.routeStop!, x]));
  const stops = rows.flatMap(r => { const m = byStop.get(r.stop_id); return m ? [{ ...m, routeStop: r.mirror, time: (departure + r.offset) % 1440 }] : []; });
  return stops.length ? { departure, stops } : null;
}
/** Whether this account's stop left the bus list and they have no stop since, on the bus list or on another route. */
const stopRemovedSql = (institution: string, account: string) => `EXISTS (SELECT 1 FROM transport_stop_removal x WHERE x.institution_id=${institution} AND x.account_id=${account}
  AND NOT EXISTS (SELECT 1 FROM transport_bus_rider y WHERE y.institution_id=x.institution_id AND y.account_id=x.account_id AND y.active AND y.stop_id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM transport_choice h WHERE h.institution_id=x.institution_id AND h.student_id=x.account_id AND h.changed_at>x.removed_at))`;
/** The same for a student or teacher who is on no bus list now (myBus gives null). */
export async function myStopRemoved(s: Scope) {
  if (!(await isMember(s, riderRoles))) return false;
  return (await db.query<{ removed: boolean }>(`SELECT ${stopRemovedSql("$1", "$2")} AS removed`, [s.institution, s.account])).rows[0]!.removed;
}
async function busOfAccount(c: Pick<PoolClient, "query">, institution: string, account: string, student: boolean): Promise<MyBus | null> {
  const { rows: [b] } = await c.query<BusRow & { stop_id: string | null; return_route_id: string | null; removed: boolean }>(`SELECT ${busColumns},b.return_route_id,r.stop_id,
      ${stopRemovedSql("r.institution_id", "r.account_id")} AS removed
    FROM transport_bus_rider r JOIN transport_bus b ON (b.institution_id,b.id)=(r.institution_id,r.bus_id)
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.active LIMIT 1`, [institution, account]);
  if (!b) return null;
  const stops = await stopsOf(c, institution, [b.id]);
  const bus = view(b, stops);
  const evening = b.route_id && await eveningShown(c, institution, b.route_id, b.return_route_id)
    ? await eveningStops(c, institution, b.return_route_id!, bus.stops) : null;
  const route = evening ? b.return_route_id : b.route_id;
  return { bus: evening ? { ...bus, routeId: route, stops: evening.stops } : bus, stop: b.stop_id, removed: b.removed,
    liveTrip: student ? await liveTripOf(c, institution, account, route) : null, live: await busLiveOf(c, institution, route),
    evening: evening ? { departure: evening.departure } : null };
}

/** The signed-in student's or teacher's own bus, or null when they are not on a bus list. */
export async function myBus(s: Scope): Promise<MyBus | null> {
  if (!(await isMember(s, riderRoles))) return null;
  return busOfAccount(db, s.institution, s.account, s.role === "student");
}

export type BusChoice = { id: string; code: string; area: string; stops: { id: string; label: string; time: number | null }[] };
/** Every bus with its pickup points, for the "Change bus or stop" form. No riders. */
export async function busChoices(s: Scope): Promise<BusChoice[]> {
  if (!(await isMember(s, riderRoles))) return [];
  const { rows } = await db.query<{ id: string; code: string; area: string }>(
    "SELECT id,code,area FROM transport_bus WHERE institution_id=$1 ORDER BY sort,code LIMIT 60", [s.institution]);
  const stops = await stopsOf(db, s.institution, rows.map(r => r.id));
  return rows.map(r => ({ ...r, stops: (stops.get(r.id) ?? []).map(({ id, label, time }) => ({ id, label, time })) })).filter(b => b.stops.length);
}

/** A guardian's linked student's bus (transport grant required, audited). Null when the student is on no bus list. */
export function guardianBus(actor: GuardianActor, link: unknown): Promise<MyBus | null> {
  return transaction(async c => {
    const access = await holdTransportAccess(c, actor, link, "guardian.used.transport.bus");
    return busOfAccount(c, access.institution_id, access.student_id, true);
  });
}

export type OfficeRider = { id: string; name: string; year: string | null; kind: "student" | "faculty"; stop: string | null;
  linked: boolean; source: "sheet" | "self"; note: string | null; listNo: number | null };
export type OfficeBus = BusView & { notes: string[]; riders: OfficeRider[]; linked: number; waiting: number; route: string | null; seats: number | null;
  /** Departure of the trip back from college (minutes after midnight), null when the bus has none. */
  evening: number | null };
export type OfficeChange = { id: string; who: string; from: string | null; to: string; at: Date; seen: boolean };
export type OfficeBusList = { buses: OfficeBus[]; changes: OfficeChange[]; unseen: number; routes: { id: string; label: string }[]; write: boolean;
  /** Stops of the buses' routes placed by a phone and not checked by the office yet. */
  unchecked: number };

/** Everything the transport office sees: buses, stops, riders, import notes and riders' changes. Admin, transport (and
 * principal, read-only). Null for anyone else. */
export async function officeBusList(s: Scope): Promise<OfficeBusList | null> {
  if (!(await isMember(s, officeRead))) return null;
  const { rows: buses } = await db.query<BusRow & { import_notes: string[]; route: string | null; seats: number | null; evening: string | null }>(`SELECT ${busColumns},b.import_notes,
      (SELECT to_char(min(x.departure),'HH24:MI') FROM transport_schedule x WHERE x.institution_id=b.institution_id AND x.route_id=b.return_route_id AND x.active) AS evening,
      CASE WHEN tr.id IS NULL THEN NULL ELSE tr.code||' · '||tr.label END AS route,
      (SELECT v.seat_capacity FROM transport_schedule sc JOIN transport_vehicle v ON (v.institution_id,v.id)=(sc.institution_id,sc.vehicle_id)
        WHERE sc.institution_id=b.institution_id AND sc.route_id=b.route_id AND sc.active ORDER BY sc.weekday LIMIT 1) AS seats
    FROM transport_bus b LEFT JOIN transport_route tr ON (tr.institution_id,tr.id)=(b.institution_id,b.route_id)
    WHERE b.institution_id=$1 ORDER BY b.sort,b.code LIMIT 60`, [s.institution]);
  const ids = buses.map(b => b.id);
  const [stops, riders, changes, routes] = await Promise.all([
    stopsOf(db, s.institution, ids),
    db.query<{ bus_id: string; id: string; name: string; year: string | null; kind: "student" | "faculty"; stop: string | null;
      linked: boolean; source: "sheet" | "self"; note: string | null; list_no: number | null }>(`
      SELECT r.bus_id,r.id,r.name,r.year,r.kind,st.label AS stop,r.account_id IS NOT NULL AS linked,r.source,r.note,r.list_no
      FROM transport_bus_rider r LEFT JOIN transport_bus_stop st ON (st.institution_id,st.id)=(r.institution_id,r.stop_id)
      WHERE r.institution_id=$1 AND r.active AND r.bus_id=ANY($2::uuid[])
      ORDER BY r.bus_id,st.stop_order NULLS LAST,r.list_no NULLS LAST,r.created_at`, [s.institution, ids]),
    db.query<{ id: string; who: string; from_bus: string | null; from_stop: string | null; to_bus: string; to_stop: string | null; at: Date; seen: boolean }>(`
      SELECT c.id,u.name AS who,fb.code AS from_bus,fs.label AS from_stop,tb.code AS to_bus,ts.label AS to_stop,c.changed_at AS at,c.seen_at IS NOT NULL AS seen
      FROM transport_bus_change c JOIN "user" u ON u.id=c.account_id
      JOIN transport_bus tb ON (tb.institution_id,tb.id)=(c.institution_id,c.to_bus)
      LEFT JOIN transport_bus fb ON (fb.institution_id,fb.id)=(c.institution_id,c.from_bus)
      LEFT JOIN transport_bus_stop fs ON (fs.institution_id,fs.id)=(c.institution_id,c.from_stop)
      LEFT JOIN transport_bus_stop ts ON (ts.institution_id,ts.id)=(c.institution_id,c.to_stop)
      WHERE c.institution_id=$1 ORDER BY c.seen_at IS NOT NULL,c.changed_at DESC LIMIT 100`, [s.institution]),
    db.query<{ id: string; label: string }>(`SELECT id,code||' · '||label||CASE WHEN direction='outbound' THEN ' (from campus)' ELSE '' END AS label
      FROM transport_route WHERE institution_id=$1 AND active AND published_revision IS NOT NULL ORDER BY code,direction LIMIT 100`, [s.institution]),
  ]);
  const byBus = new Map<string, OfficeRider[]>();
  for (const r of riders.rows) byBus.set(r.bus_id, [...(byBus.get(r.bus_id) ?? []), { id: r.id, name: r.name, year: r.year, kind: r.kind, stop: r.stop,
    linked: r.linked, source: r.source, note: r.note, listNo: r.list_no }]);
  const place = (bus: string | null, stop: string | null) => bus ? `${bus}${stop ? ` · ${stop}` : ""}` : null;
  const { rows: [{ unseen, unchecked }] } = await db.query<{ unseen: number; unchecked: number }>(`
    SELECT (SELECT count(*)::int FROM transport_bus_change WHERE institution_id=$1 AND seen_at IS NULL) AS unseen,
      (SELECT count(*)::int FROM transport_bus b JOIN transport_route r ON (r.institution_id,r.id)=(b.institution_id,b.route_id)
        JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision)=(r.institution_id,r.id,r.published_revision)
        WHERE b.institution_id=$1 AND x.lat IS NOT NULL AND NOT x.confirmed) AS unchecked`, [s.institution]);
  return {
    buses: buses.map(b => {
      const list = byBus.get(b.id) ?? [];
      return { ...view(b, stops), notes: b.import_notes, riders: list, route: b.route, seats: b.seats, evening: timeMinutes(b.evening),
        linked: list.filter(r => r.linked).length, waiting: list.filter(r => !r.linked).length };
    }),
    changes: changes.rows.map(c => ({ id: c.id, who: c.who, from: place(c.from_bus, c.from_stop), to: place(c.to_bus, c.to_stop)!, at: c.at, seen: c.seen })),
    unseen, unchecked, routes: routes.rows, write: canManageBusList(s),
  };
}

// ---------- Import ----------

export type BusImportPreview = { problems: string[]; rows: number; duplicates: number; odd: OddRow[]; token?: string;
  buses: { code: string; area: string; driver: boolean; stops: number; riders: number; faculty: number; links: number; existing: boolean; first: string | null }[] };
/** routes: buses whose running route took over the new stop list; kept: buses whose route keeps its stops (its stops were set
 * by hand on the map, or the new list is too short or has no first time). renamed: stops the sheet only
 * wrote differently, so their riders stay; removed: riders whose stop left the list and who were told to choose another. */
export type BusImportResult = { buses: number; created: number; stops: number; riders: number; linked: number; routes?: number; kept?: string[];
  renamed?: { bus: string; from: string; to: string }[]; removed?: RemovedStop[] };

const busKeySql = "lower(regexp_replace(b.code,'\\s+','','g'))";
const importDigest = (s: Scope, until: number, text: string) => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) return fail("The bus list import is unavailable until the server signing key is configured.");
  return createHmac("sha256", secret).update(JSON.stringify(["transport-bus-list-import-v1", s.institution, s.account, until,
    createHash("sha256").update(text).digest("hex")])).digest("hex");
};
const studentAccounts = (c: Pick<PoolClient, "query">, institution: string) => c.query<{ id: string; name: string }>(`
  SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
  WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")}`, [institution]).then(r => r.rows);
const existingBuses = (c: Pick<PoolClient, "query">, institution: string, keys: string[]) => c.query<{ id: string; key: string }>(
  `SELECT b.id,${busKeySql} AS key FROM transport_bus b WHERE b.institution_id=$1 AND ${busKeySql}=ANY($2::text[])`,
  [institution, keys]).then(r => new Map(r.rows.map(x => [x.key, x.id])));

function previewOf(sheet: BusSheet, existing: Map<string, string>, links: Map<string, string>): BusImportPreview {
  return { problems: sheet.problems, rows: sheet.rows, duplicates: sheet.duplicates, odd: sheet.odd,
    buses: sheet.buses.map((b, bi) => ({ code: b.code, area: b.area, driver: Boolean(b.driverName), stops: b.stops.length, riders: b.riders.length,
      faculty: b.riders.filter(r => r.kind === "faculty").length, links: b.riders.filter((_, ri) => links.has(`${bi}:${ri}`)).length,
      existing: existing.has(b.key), first: sheetTimeText(b.stops.find(x => x.time !== null)?.time ?? null) })) };
}

/** Preview (token null) or save a bus list. Saving replaces each listed bus's pickup points and sheet riders (riders who
 * chose a bus themselves stay, on the point with the same name, or with no point when it is gone). A bus that already runs a
 * route gets the new list on its coming trips, morning and evening (routeFollowsList). A rider whose stop is gone is told. One
 * transaction, with every lock taken first and in the order route-revision.ts gives. */
export async function importBusSheet(s: Scope, raw: unknown, token: unknown = null): Promise<BusImportPreview | BusImportResult> {
  const text = z.string().max(250_000).parse(raw);
  const sheet = parseBusSheet(text);
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    if (sheet.problems.length || !sheet.buses.length) return previewOf(sheet, new Map(), new Map());
    const students = await studentAccounts(c, s.institution);
    const links = pickLinks(sheet, students);
    if (token === null) {
      const existing = await existingBuses(c, s.institution, sheet.buses.map(b => b.key));
      const until = Date.now() + 15 * 60_000;
      return { ...previewOf(sheet, existing, links), token: `${until}.${importDigest(s, until, text)}` };
    }
    const checked = z.string().regex(/^\d{13}\.[a-f0-9]{64}$/).safeParse(token);
    if (!checked.success) return fail("Preview the sheet again before saving.");
    const [time, proof] = checked.data.split(".");
    if (Number(time) <= Date.now() || !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(importDigest(s, Number(time), text), "hex")))
      return fail("The preview expired or the sheet changed. Preview the sheet again.");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`bus-list-import:${s.institution}`]);
    await lockBuses(c, s.institution);
    const existing = await existingBuses(c, s.institution, sheet.buses.map(b => b.key));
    const { rows: running } = await c.query<{ id: string; route_id: string }>("SELECT id,route_id FROM transport_bus WHERE institution_id=$1 AND id=ANY($2::uuid[]) AND route_id IS NOT NULL",
      [s.institution, [...existing.values()]]);
    await lockRoutes(c, s.institution, running.map(r => r.route_id));
    for (const table of ["transport_bus_stop", "transport_bus_rider"])
      await c.query(`SELECT 1 FROM ${table} WHERE institution_id=$1 AND bus_id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`, [s.institution, [...existing.values()]]);
    const routeOf = new Map(running.map(r => [r.id, r.route_id]));
    // Everyone with a stop on these buses, before the sheet's own riders make way for the new rows. All at once, so someone the
    // sheet moves to another bus is free to be linked there.
    const { rows: had } = await c.query<{ account: string; stop: string }>(`SELECT account_id AS account,stop_id AS stop FROM transport_bus_rider
      WHERE institution_id=$1 AND bus_id=ANY($2::uuid[]) AND active AND account_id IS NOT NULL AND stop_id IS NOT NULL ORDER BY account_id`, [s.institution, [...existing.values()]]);
    await c.query("UPDATE transport_bus_rider SET active=false WHERE institution_id=$1 AND bus_id=ANY($2::uuid[]) AND source='sheet' AND active", [s.institution, [...existing.values()]]);
    const lost: { account: string; bus: string; label: string }[] = [], renamed: NonNullable<BusImportResult["renamed"]> = [];
    const result: BusImportResult = { buses: 0, created: 0, stops: 0, riders: 0, linked: 0 };
    for (const [bi, b] of sheet.buses.entries()) {
      const values = [b.area, b.driverName, b.driverPhone, b.inchargeName, b.inchargePhone, bi, b.notes];
      let bus = existing.get(b.key);
      if (bus) await c.query(`UPDATE transport_bus SET area=$3,driver_name=$4,driver_phone=$5,incharge_name=$6,incharge_phone=$7,sort=$8,import_notes=$9
        WHERE institution_id=$1 AND id=$2`, [s.institution, bus, ...values]);
      else {
        bus = (await c.query<{ id: string }>(`INSERT INTO transport_bus(institution_id,code,area,driver_name,driver_phone,incharge_name,incharge_phone,sort,import_notes)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [s.institution, b.code, ...values])).rows[0].id;
        result.created++;
      }
      const route = routeOf.get(bus), before = route ? await busStopList(c, s.institution, bus) : [];
      // Pickup points: keep a point whose name matches or was only written differently (riders who chose it keep it), retire the rest.
      const { rows: old } = await c.query<{ id: string; label: string; time: string | null; listed: boolean }>(`SELECT id,label,to_char(pickup_time,'HH24:MI') AS time,
        stop_order IS NOT NULL AS listed FROM transport_bus_stop WHERE institution_id=$1 AND bus_id=$2 ORDER BY stop_order NULLS LAST,id`, [s.institution, bus]);
      await c.query("UPDATE transport_bus_stop SET stop_order=NULL WHERE institution_id=$1 AND bus_id=$2 AND stop_order IS NOT NULL", [s.institution, bus]);
      const stopIds: string[] = [], byName: number[] = [];
      for (const stop of b.stops) byName.push(old.findIndex((o, n) => !byName.includes(n) && stopKey(o.label) === stop.key));
      const listed = old.filter(o => o.listed).map(o => ({ label: o.label, time: timeMinutes(o.time) })); // first in `old`, in pickup order
      const rewritten = new Map(renamedStops(listed, b.stops, byName.map(n => n < listed.length ? n : -1)).filter(([n]) => byName[n]! < 0));
      for (const [i, stop] of b.stops.entries()) {
        const match = old[rewritten.get(i) ?? byName[i]!];
        const time = sheetTimeText(stop.time);
        if (match) {
          if (rewritten.has(i)) renamed.push({ bus: b.code, from: match.label, to: stop.label });
          await c.query("UPDATE transport_bus_stop SET stop_order=$3,label=$4,pickup_time=$5 WHERE institution_id=$1 AND id=$2",
            [s.institution, match.id, i + 1, stop.label, time]);
          stopIds.push(match.id);
        } else stopIds.push((await c.query<{ id: string }>(`INSERT INTO transport_bus_stop(institution_id,bus_id,stop_order,label,pickup_time)
          VALUES($1,$2,$3,$4,$5) RETURNING id`, [s.institution, bus, i + 1, stop.label, time])).rows[0].id);
      }
      // Riders who chose this bus themselves stay (without a point if theirs is gone).
      await c.query(`UPDATE transport_bus_rider r SET stop_id=NULL WHERE r.institution_id=$1 AND r.bus_id=$2 AND r.active AND r.stop_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM transport_bus_stop x WHERE (x.institution_id,x.id)=(r.institution_id,r.stop_id) AND x.stop_order IS NOT NULL)`, [s.institution, bus]);
      const wanted = b.riders.map((_, ri) => links.get(`${bi}:${ri}`) ?? null);
      const taken = new Set((await c.query<{ account_id: string }>(
        "SELECT account_id FROM transport_bus_rider WHERE institution_id=$1 AND active AND account_id=ANY($2::text[])",
        [s.institution, wanted.filter(Boolean)])).rows.map(r => r.account_id));
      const accounts = wanted.map(a => (a && !taken.has(a) ? a : null));
      const notes = b.riders.map((r, ri) => r.email ? "Listed with an email address in place of a name."
        : wanted[ri] && taken.has(wanted[ri]!) ? "Already chose a bus or stop in the app." : null);
      await c.query(`INSERT INTO transport_bus_rider(institution_id,bus_id,stop_id,list_no,name,year,kind,account_id,source,note)
        SELECT $1,$2,x.stop,x.list_no,x.name,x.year,x.kind,x.account,'sheet',x.note
        FROM unnest($3::uuid[],$4::smallint[],$5::text[],$6::text[],$7::text[],$8::text[],$9::text[]) AS x(stop,list_no,name,year,kind,account,note)`,
      [s.institution, bus, b.riders.map(r => (r.stop === null ? null : stopIds[r.stop])), b.riders.map(r => r.listNo), b.riders.map(r => r.name),
        b.riders.map(r => r.year), b.riders.map(r => r.kind), accounts, notes]);
      if (route) {
        const { outcome, cleared } = await routeFollowsList(c, s, bus, route, before);
        lost.push(...cleared.map(x => ({ ...x, bus: bus! })));
        if (outcome === "published") result.routes = (result.routes ?? 0) + 1;
        if (outcome === "kept") result.kept = [...result.kept ?? [], b.code];
        else await listedRidersChooseRoute(c, s.institution, bus, route, true);
      }
      await audit(c, s, bus, "transport.bus_list_imported");
      result.buses++; result.stops += b.stops.length; result.riders += b.riders.length; result.linked += accounts.filter(Boolean).length;
    }
    // Names from the bus list first, then those of route choices.
    const { rows: without } = await c.query<{ account: string; bus: string; label: string }>(`SELECT h.account,x.bus_id AS bus,x.label
      FROM unnest($2::text[],$3::uuid[]) AS h(account,stop) JOIN transport_bus_stop x ON (x.institution_id,x.id)=($1::uuid,h.stop) AND x.stop_order IS NULL
      ORDER BY h.account`, [s.institution, had.map(x => x.account), had.map(x => x.stop)]);
    const removed = await tellStopRemoved(c, s, [...without, ...lost]);
    if (removed.length) result.removed = removed;
    if (renamed.length) result.renamed = renamed;
    await c.query(`DELETE FROM transport_stop_removal x WHERE x.institution_id=$1 AND EXISTS (SELECT 1 FROM transport_bus_rider r
      WHERE r.institution_id=x.institution_id AND r.account_id=x.account_id AND r.active AND r.stop_id IS NOT NULL)`, [s.institution]);
    return result;
  });
}

type ListedStop = { id: string; label: string; time: string | null; route_id: string | null; route_stop_id: string | null };
const busStopList = async (c: Pick<PoolClient, "query">, institution: string, bus: string) => (await c.query<ListedStop>(`
  SELECT id,label,to_char(pickup_time,'HH24:MI') AS time,route_id,route_stop_id FROM transport_bus_stop
  WHERE institution_id=$1 AND bus_id=$2 AND stop_order IS NOT NULL ORDER BY stop_order`, [institution, bus])).rows;
/** No two stops are further apart than this; a longer step past midnight is a time typed wrongly. */
const LONGEST_GAP = 180;
/** Minutes after the first stop. A stop with no time, or a time earlier than the stop before it, takes the stop before's. A bus that is
 * still on the road at midnight goes on into the next day: 12:10 AM after 11:50 PM is 20 minutes later, not a typing mistake. */
export function stopOffsets(times: readonly (number | null)[]) {
  const offsets: number[] = [];
  let untimed = 0, backwards = 0;
  for (const [n, t] of times.entries()) {
    const before = offsets[n - 1] ?? 0, first = times[0] ?? null;
    if (n === 0) offsets.push(0);
    else if (t === null || first === null) { untimed++; offsets.push(before); }
    else if (t - first >= before) offsets.push(Math.min(1439, t - first));
    else if (t + 1440 - first - before <= LONGEST_GAP) offsets.push(t + 1440 - first);
    else { backwards++; offsets.push(before); }
  }
  return { offsets, untimed, backwards };
}

/**
 * After the sheet is imported again, the route the bus runs as takes over the new pickup points: a new published revision
 * with the stops added, removed, renamed, put in order and timed as the list now says, and the trip back from college in
 * step (route-revision.ts). A point that stays keeps its stop and its place on the map; a new point waits for its place. A
 * new first time moves the weekly services that left at the old one. A running trip keeps the stops it started with. The
 * route is left alone ("kept") when its stops are not the bus list's own (set by hand on the map). `cleared` names the students
 * whose chosen stop left the route.
 */
async function routeFollowsList(c: PoolClient, s: Scope, bus: string, route: string, before: readonly ListedStop[]):
  Promise<{ outcome: "same" | "published" | "kept"; cleared: LostChoice[] }> {
  const list = await busStopList(c, s.institution, bus);
  const shape = (x: readonly ListedStop[]) => JSON.stringify(x.map(p => [p.id, p.label, p.time]));
  if (shape(list) === shape(before)) return { outcome: "same", cleared: [] };
  const current = await publishedStops(c, s.institution, route);
  const { rows: linked } = await c.query<{ stop: string }>(`SELECT route_stop_id AS stop FROM transport_bus_stop
    WHERE institution_id=$1 AND bus_id=$2 AND route_id=$3`, [s.institution, bus, route]);
  const own = new Set(linked.map(x => x.stop)), first = timeMinutes(list[0]?.time ?? null);
  const active = (await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND id=$2 AND active", [s.institution, route])).rowCount;
  if (!active || !current.length || current.some(x => !own.has(x.id)) || list.length < 2 || list.length > 100 || first === null) return { outcome: "kept", cleared: [] };
  const { offsets } = stopOffsets(list.map(x => timeMinutes(x.time)));
  const byId = new Map(current.map(x => [x.id, x]));
  const next = list.map((x, n) => {
    const id = x.route_id === route ? x.route_stop_id : null, was = id ? byId.get(id) : undefined;
    return { id, label: x.label, offset: offsets[n]!, lat: was?.lat ?? null, lon: was?.lon ?? null, placedBy: was?.placedBy ?? null,
      placedAt: was?.placedAt ?? null, confirmed: was?.confirmed ?? true };
  });
  const old = before[0]?.time ?? null;
  const ids = await publishRevision(c, s, route, next, old && old !== list[0]!.time ? { departureFrom: old, departureTo: list[0]!.time! } : {});
  for (const [n, x] of list.entries()) if (next[n]!.id === null) await c.query("UPDATE transport_bus_stop SET route_id=$3,route_stop_id=$4 WHERE institution_id=$1 AND id=$2",
    [s.institution, x.id, route, ids[n]]);
  const cleared = await clearLostChoices(c, s, route, ids, "clear");
  return { outcome: "published", cleared: [...cleared, ...await followEvening(c, s, route)] };
}

/** Students linked on the bus list ride the bus's route from their own stop, so trips carry them (alerts, parents' view).
 * keepOthers: a student who chose a route that no bus-list bus runs keeps it. */
async function listedRidersChooseRoute(c: PoolClient, institution: string, bus: string, route: string, keepOthers = false) {
  return (await c.query(`INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id)
    SELECT DISTINCT ON (r.account_id) r.institution_id,r.account_id,bs.route_id,bs.route_stop_id FROM transport_bus_rider r
    JOIN transport_bus_stop bs ON (bs.institution_id,bs.id)=(r.institution_id,r.stop_id) AND bs.route_id=$3
    WHERE r.institution_id=$1 AND r.bus_id=$2 AND r.active AND r.kind='student' AND r.account_id IS NOT NULL
      AND EXISTS (${transportMemberSql("r.account_id", "'student'")})
    ORDER BY r.account_id
    ON CONFLICT(institution_id,student_id) DO UPDATE SET route_id=EXCLUDED.route_id,stop_id=EXCLUDED.stop_id,changed_at=clock_timestamp()
      WHERE (transport_choice.route_id,transport_choice.stop_id)<>(EXCLUDED.route_id,EXCLUDED.stop_id) AND (NOT $4::boolean OR EXISTS (
        SELECT 1 FROM transport_bus b WHERE b.institution_id=transport_choice.institution_id AND b.route_id=transport_choice.route_id))`,
  [institution, bus, route, keepOthers])).rowCount ?? 0;
}

// ---------- Office and rider changes ----------

const plateInput = z.object({ bus: z.uuid(), plate: z.string().max(40), route: z.union([z.literal(""), z.uuid()]),
  seats: z.preprocess(v => v === "" || v === null || v === undefined ? null : v, z.coerce.number().int().min(1).max(250).nullable()).optional() });
/** Number plate (office fills it in) and the published route this bus runs as, for live times. Another route brings its own
 * trip back from college, or none until the office adds one. Admin or transport. */
export async function setBusDetails(s: Scope, raw: unknown) {
  const i = plateInput.parse(raw);
  const plate = i.plate.toUpperCase().replace(/[^A-Z0-9 -]+/g, " ").replace(/\s+/g, " ").trim() || null;
  if (plate && !/^[A-Z0-9][A-Z0-9 -]{1,18}[A-Z0-9]$/.test(plate)) fail("Type the number plate as it is painted, for example KA 09 AB 1234.");
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    if (i.route && !(await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND id=$2 AND active AND published_revision IS NOT NULL",
      [s.institution, i.route])).rowCount) fail("Choose a published route.");
    const { rowCount } = await c.query(`UPDATE transport_bus SET plate=$3,route_id=$4::uuid,
        return_route_id=CASE WHEN route_id IS NOT DISTINCT FROM $4::uuid THEN return_route_id ELSE (SELECT m.mirror_route_id FROM transport_stop_mirror m
          WHERE m.institution_id=$1 AND m.route_id=$4::uuid LIMIT 1) END WHERE institution_id=$1 AND id=$2`,
      [s.institution, i.bus, plate, i.route || null]);
    if (!rowCount) throw unavailable();
    // Seats belong to the vehicle that runs this bus's route; set them once the office knows them.
    if (i.seats && i.route) await c.query(`UPDATE transport_vehicle v SET seat_capacity=$3,permitted_capacity=GREATEST($3,COALESCE(v.permitted_capacity,$3))
      WHERE v.institution_id=$1 AND v.id IN (SELECT vehicle_id FROM transport_schedule WHERE institution_id=$1 AND route_id=$2 AND active)`,
      [s.institution, i.route, i.seats]);
    await audit(c, s, i.bus, "transport.bus_details_changed");
  });
}

const choiceInput = z.object({ bus: z.uuid(), stop: z.uuid() });
/** A student or teacher moves to another bus or stop. Their linked row moves; with none, an unlinked sheet row with their
 * own name on that bus is claimed, or a new row of their own is added. Every change is logged for the office. */
export async function changeMyBus(s: Scope, raw: unknown) {
  const i = choiceInput.parse(raw);
  return transaction(async c => {
    await holdMember(c, s, riderRoles);
    // Both stops first, then the rider: the order route-revision.ts gives, so this never waits on a sheet import that waits on it.
    const mine = "SELECT id,bus_id,stop_id FROM transport_bus_rider WHERE institution_id=$1 AND account_id=$2 AND active";
    type Mine = { id: string; bus_id: string; stop_id: string | null };
    const { rows: [seen] } = await c.query<Mine>(mine, [s.institution, s.account]);
    const { rows: held } = await c.query<{ id: string; bus_id: string; listed: boolean }>(`SELECT id,bus_id,stop_order IS NOT NULL AS listed FROM transport_bus_stop
      WHERE institution_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR SHARE`, [s.institution, [i.stop, seen?.stop_id].filter(Boolean)]);
    if (!held.some(x => x.id === i.stop && x.bus_id === i.bus && x.listed)) fail("Choose a bus and one of its stops.");
    const { rows: [current] } = await c.query<Mine>(`${mine} FOR UPDATE`, [s.institution, s.account]);
    if (current?.stop_id && !held.some(x => x.id === current.stop_id)) fail("The transport office changed your bus just now. Refresh the page and try again.");
    if (current && current.bus_id === i.bus && current.stop_id === i.stop) fail("That is already your bus and stop.");
    const kind = s.role === "faculty" ? "faculty" : "student";
    let rider = current?.id;
    if (current) await c.query("UPDATE transport_bus_rider SET bus_id=$3,stop_id=$4,source='self' WHERE institution_id=$1 AND id=$2",
      [s.institution, current.id, i.bus, i.stop]);
    else {
      const { rows: [{ name }] } = await c.query<{ name: string }>('SELECT name FROM "user" WHERE id=$1', [s.account]);
      const { rows: listed } = await c.query<{ id: string; name: string }>(`SELECT id,name FROM transport_bus_rider WHERE institution_id=$1 AND bus_id=$2
        AND active AND account_id IS NULL AND kind=$3 ORDER BY id FOR UPDATE`, [s.institution, i.bus, kind]);
      const mine = listed.filter(r => nameKey(r.name) === nameKey(name) && nameKey(name));
      if (mine.length === 1) {
        rider = mine[0].id;
        await c.query("UPDATE transport_bus_rider SET account_id=$3,stop_id=$4,source='self',note=NULL WHERE institution_id=$1 AND id=$2",
          [s.institution, rider, s.account, i.stop]);
      } else rider = (await c.query<{ id: string }>(`INSERT INTO transport_bus_rider(institution_id,bus_id,stop_id,name,kind,account_id,source)
        VALUES($1,$2,$3,$4,$5,$6,'self') RETURNING id`, [s.institution, i.bus, i.stop, name.trim().slice(0, 160) || "Unnamed rider", kind, s.account])).rows[0].id;
    }
    await c.query(`INSERT INTO transport_bus_change(institution_id,account_id,rider_id,from_bus,from_stop,to_bus,to_stop)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [s.institution, s.account, rider, current?.bus_id ?? null, current?.stop_id ?? null, i.bus, i.stop]);
    await c.query("DELETE FROM transport_stop_removal WHERE institution_id=$1 AND account_id=$2", [s.institution, s.account]);
    await audit(c, s, i.bus, "transport.bus_list_rider_changed");
    if (s.role === "student") await syncRouteChoice(c, s, i.stop);
    return rider!;
  });
}

const seenInput = z.object({ change: z.union([z.literal(""), z.uuid()]) });
/** Marks one rider change, or every unseen one, as seen. Admin or transport. */
export async function markBusChangesSeen(s: Scope, raw: unknown) {
  const i = seenInput.parse(raw);
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    const { rowCount } = await c.query(`UPDATE transport_bus_change SET seen_at=clock_timestamp(),seen_by=$2
      WHERE institution_id=$1 AND seen_at IS NULL AND ($3::uuid IS NULL OR id=$3::uuid)`, [s.institution, s.account, i.change || null]);
    await audit(c, s, i.change || s.institution, "transport.bus_list_changes_seen", rowCount ?? 0);
    return rowCount ?? 0;
  });
}

// ---------- Live trips from the bus list (db/999_zzzzzzzzzzz_bus_trips.sql) ----------
// "Get these buses ready for trips" turns each bus with no route into what the trip system needs: a driver account, a
// vehicle, a route with its stops in order (no positions yet), a published revision and weekly services. "Create trips for
// the next 7 days" then makes the trips. Stop positions are learned later: the driver's "Reached stop", a rider's "I'm at my
// stop now", or the office placing a pin; phone-placed positions wait for the office to confirm them.

/** Route stop rows whose position a change should reach: the published revision and any revision a scheduled or running
 * trip uses. The stop id is the same in each, so riders and trips keep it. */
const liveRevisionsSql = (route: string, column = "revision") => `(${column} IN (SELECT r.published_revision FROM transport_route r WHERE r.institution_id=$1 AND r.id=${route}
  AND r.published_revision IS NOT NULL) OR ${column} IN (SELECT t.revision FROM transport_trip t WHERE t.institution_id=$1 AND t.route_id=${route}
  AND t.state IN ('scheduled','active')))`;

/** A student's route choice follows their bus-list stop: the linked route stop when the bus runs a route, otherwise none
 * (only a choice on a bus-list route is removed; a choice the student made on another route stays). */
async function syncRouteChoice(c: PoolClient, s: Scope, busStop: string) {
  const { rows: [t] } = await c.query<{ route_id: string | null; route_stop_id: string | null; ok: boolean }>(`
    SELECT bs.route_id,bs.route_stop_id,EXISTS (SELECT 1 FROM transport_route r JOIN transport_route_stop x
      ON (x.institution_id,x.route_id,x.revision)=(r.institution_id,r.id,r.published_revision)
      WHERE (r.institution_id,r.id)=(bs.institution_id,bs.route_id) AND r.active AND x.stop_id=bs.route_stop_id) AS ok
    FROM transport_bus_stop bs JOIN transport_bus b ON (b.institution_id,b.id)=(bs.institution_id,bs.bus_id) AND b.route_id=bs.route_id
    WHERE bs.institution_id=$1 AND bs.id=$2`, [s.institution, busStop]);
  if (t?.route_id && t.route_stop_id && t.ok) {
    await c.query(`INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id) VALUES($1,$2,$3,$4)
      ON CONFLICT(institution_id,student_id) DO UPDATE SET route_id=EXCLUDED.route_id,stop_id=EXCLUDED.stop_id,changed_at=clock_timestamp()`,
    [s.institution, s.account, t.route_id, t.route_stop_id]);
    await audit(c, s, t.route_id, "transport.choice_updated", undefined, s.account);
  } else if ((await c.query(`DELETE FROM transport_choice c WHERE c.institution_id=$1 AND c.student_id=$2
      AND EXISTS (SELECT 1 FROM transport_bus b WHERE b.institution_id=c.institution_id AND b.route_id=c.route_id)`, [s.institution, s.account])).rowCount)
    await audit(c, s, s.institution, "transport.choice_cleared", undefined, s.account);
}

const tripsInput = z.object({ seats: z.preprocess(v => v === "" || v === null || v === undefined ? null : v, z.coerce.number().int().min(1).max(250).nullable()),
  days: z.array(z.coerce.number().int().min(1).max(7)).min(1).max(7).transform(d => [...new Set(d)].sort()) });
export type BusTripPlan = { code: string; area: string; stops: number; departure: number | null; driver: "new" | "existing" | "none" | "unclear";
  driverName: string | null; vehicle: string; newVehicle: boolean; ready: boolean; problems: string[]; notes: string[] };
export type BusTripPreview = { plan: BusTripPlan[]; seats: number | null; days: number[]; token?: string };
export type BusTripResult = { buses: number; routes: number; stops: number; schedules: number; vehicles: number; drivers: number;
  reused: number; choices: number; noDriver: string[]; skipped: string[] };

type PlanBus = { id: string; code: string; area: string; plate: string | null; driver_name: string | null; driver_phone: string | null;
  stops: { id: string; label: string; time: string | null }[] };
type Planned = BusTripPlan & { bus: PlanBus; offsets: number[]; driverId: string | null; vehicleId: string | null; phoneKey: string | null };

const phoneKeySql = (v: string) => `right(regexp_replace(${v},'\\D','','g'),10)`;
/** What getting the buses ready would do, bus by bus. Reads only; the same plan is rebuilt and compared when saving. */
async function busTripPlan(c: Pick<PoolClient, "query">, s: Scope): Promise<Planned[]> {
  const { rows: buses } = await c.query<PlanBus>(`SELECT b.id,b.code,b.area,b.plate,b.driver_name,b.driver_phone,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',x.id,'label',x.label,'time',to_char(x.pickup_time,'HH24:MI')) ORDER BY x.stop_order)
        FROM transport_bus_stop x WHERE (x.institution_id,x.bus_id)=(b.institution_id,b.id) AND x.stop_order IS NOT NULL),'[]') AS stops
    FROM transport_bus b WHERE b.institution_id=$1 AND b.route_id IS NULL ORDER BY b.sort,b.code LIMIT 60`, [s.institution]);
  const out: Planned[] = [];
  const runDrivers = new Map<string, string>();
  for (const b of buses) {
    const problems: string[] = [], notes: string[] = [];
    const times = b.stops.map(x => timeMinutes(x.time));
    if (b.stops.length < 2) problems.push("Needs at least two pickup points.");
    if (b.stops.length > 100) problems.push("Has more than 100 pickup points.");
    if (times[0] === null || times[0] === undefined) problems.push("The first pickup point has no time, so the bus has no departure time.");
    if ((await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND code=$2 AND direction='inbound'", [s.institution, b.code])).rowCount)
      problems.push(`A route with the code ${b.code} already exists. Choose it under “Number plate and live route” instead.`);
    const { offsets, untimed, backwards } = stopOffsets(times);
    if (untimed) notes.push(`${untimed} ${untimed === 1 ? "pickup point has" : "pickup points have"} no time and will use the time of the point before.`);
    if (backwards) notes.push(`${backwards} ${backwards === 1 ? "time is" : "times are"} earlier than the point before; the time before is used.`);
    // Driver: an active driver of this college with the same phone (last 10 digits) is reused; otherwise one is added.
    let driver: Planned["driver"] = "none", driverId: string | null = null;
    const phoneKey = b.driver_phone ? b.driver_phone.slice(-10) : null;
    const nameKey = b.driver_name ? `name:${nameKeyOf(b.driver_name)}` : null;
    if (b.driver_name || b.driver_phone) {
      const runKey = phoneKey ? `phone:${phoneKey}` : nameKey;
      const earlier = runKey ? runDrivers.get(runKey) : undefined;
      if (earlier) { driver = earlier === "new" ? "new" : "existing"; driverId = earlier === "new" ? null : earlier; }
      else if (phoneKey) {
        const { rows: found } = await c.query<{ id: string }>(`SELECT DISTINCT m.account_id AS id FROM membership m
          JOIN person_detail d ON (d.institution_id,d.account_id)=(m.institution_id,m.account_id)
          WHERE m.institution_id=$1 AND m.role='driver' AND m.ended_at IS NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")}
            AND d.phone IS NOT NULL AND ${phoneKeySql("d.phone")}=$2 ORDER BY 1`, [s.institution, phoneKey]);
        if (found.length > 1) { driver = "unclear"; notes.push("Two drivers in NEXUS share this driver’s phone, so no driver is set. Choose one when setting up the bus phone."); }
        else if (found.length === 1) { driver = "existing"; driverId = found[0].id; }
        else if (b.driver_name) driver = "new";
        else { driver = "none"; notes.push("The bus list has a driver phone but no driver name, so no driver is added."); }
      } else driver = "new";
      // Only a bus that will be made ready shares its driver with later buses of the same run.
      if (runKey && !problems.length && driver !== "unclear" && driver !== "none") runDrivers.set(runKey, driverId ?? "new");
    }
    if (driver === "none" && !b.driver_name && !b.driver_phone) notes.push("No driver is listed for this bus.");
    const vehicle = `${b.code}${b.plate ? ` · ${b.plate}` : ""}`.slice(0, 80);
    const { rows: [v] } = await c.query<{ id: string }>("SELECT id FROM transport_vehicle WHERE institution_id=$1 AND label=$2 AND active", [s.institution, vehicle]);
    const { rows: [retired] } = v ? { rows: [] } : await c.query<{ id: string }>("SELECT id FROM transport_vehicle WHERE institution_id=$1 AND label=$2", [s.institution, vehicle]);
    if (retired) problems.push(`A retired vehicle is named ${vehicle}. Rename or reactivate it first.`);
    out.push({ code: b.code, area: b.area, stops: b.stops.length, departure: times[0] ?? null, driver, driverName: b.driver_name,
      vehicle, newVehicle: !v, ready: !problems.length, problems, notes, bus: b, offsets, driverId, vehicleId: v?.id ?? null, phoneKey });
  }
  return out;
}
const nameKeyOf = (v: string) => nameKey(v) || v.trim().toLowerCase();
const publicPlan = (p: Planned[]): BusTripPlan[] => p.map(x => ({ code: x.code, area: x.area, stops: x.stops, departure: x.departure, driver: x.driver,
  driverName: x.driverName, vehicle: x.vehicle, newVehicle: x.newVehicle, ready: x.ready, problems: x.problems, notes: x.notes }));
const tripsDigest = (s: Scope, until: number, seats: number | null, days: number[], plan: Planned[]) => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) return fail("Getting buses ready is unavailable until the server signing key is configured.");
  return createHmac("sha256", secret).update(JSON.stringify(["transport-bus-trips-v1", s.institution, s.account, until, seats, days,
    plan.map(p => [p.bus.id, p.bus.code, p.bus.area, p.bus.stops, p.offsets, p.driver, p.driverId, p.vehicle, p.vehicleId, p.ready])])).digest("hex");
};

/**
 * Preview (token null) or do "Get these buses ready for trips" for every bus with no route yet. Admin or transport office.
 * One transaction; a bus that already runs a route is left alone, so doing it twice changes nothing the second time.
 * Seats go only to new vehicles (an existing vehicle with the bus's name keeps its own). Nothing here invents a position.
 */
export async function prepareBusTrips(s: Scope, raw: unknown, token: unknown = null): Promise<BusTripPreview | BusTripResult> {
  const i = tripsInput.parse(raw);
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    if (token === null) {
      const plan = await busTripPlan(c, s);
      const until = Date.now() + 15 * 60_000;
      return { plan: publicPlan(plan), seats: i.seats, days: i.days, token: plan.some(p => p.ready) ? `${until}.${tripsDigest(s, until, i.seats, i.days, plan)}` : undefined };
    }
    const checked = z.string().regex(/^\d{13}\.[a-f0-9]{64}$/).safeParse(token);
    if (!checked.success) return fail("Preview again before getting the buses ready.");
    await lockBuses(c, s.institution);
    const plan = await busTripPlan(c, s);
    const [time, proof] = checked.data.split(".");
    if (Number(time) <= Date.now() || !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(tripsDigest(s, Number(time), i.seats, i.days, plan), "hex")))
      return fail("The preview expired or the bus list changed. Preview again.");
    const tenant = s.institution;
    const result: BusTripResult = { buses: 0, routes: 0, stops: 0, schedules: 0, vehicles: 0, drivers: 0, reused: 0, choices: 0, noDriver: [], skipped: [] };
    const madeDrivers = new Map<string, string>();
    for (const p of plan) {
      if (!p.ready) { result.skipped.push(p.code); continue; }
      const b = p.bus;
      // Driver: reuse, or add a driver account with no email (drivers unlock the bus phone with a PIN, see lib/institution.ts).
      let driverId = p.driverId;
      const runKey = p.phoneKey ? `phone:${p.phoneKey}` : b.driver_name ? `name:${nameKeyOf(b.driver_name)}` : null;
      if (p.driver === "new" && runKey && madeDrivers.has(runKey)) driverId = madeDrivers.get(runKey)!;
      else if (p.driver === "new" && b.driver_name?.trim()) {
        const account = randomUUID();
        await c.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,false,now(),now())`,
          [account, b.driver_name!.trim().slice(0, 120), `driver-${randomUUID()}@drivers.nexus.invalid`]);
        const { rows: [m] } = await c.query<{ id: string }>("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'driver') RETURNING id", [tenant, account]);
        if (b.driver_phone) await c.query(`INSERT INTO person_detail (institution_id,account_id,phone) VALUES ($1,$2,$3)
          ON CONFLICT (institution_id,account_id) DO UPDATE SET phone=EXCLUDED.phone,updated_at=clock_timestamp()`, [tenant, account, b.driver_phone]);
        await audit(c, s, m.id, "transport.bus_list_driver_added");
        driverId = account;
        if (runKey) madeDrivers.set(runKey, account);
        result.drivers++;
      } else if (driverId) result.reused++;
      if (!driverId) result.noDriver.push(p.code);
      let vehicle = p.vehicleId;
      if (!vehicle) {
        vehicle = (await c.query<{ id: string }>(`INSERT INTO transport_vehicle(institution_id,label,seat_capacity,permitted_capacity)
          VALUES($1,$2,$3,$3) RETURNING id`, [tenant, p.vehicle, i.seats])).rows[0].id;
        await audit(c, s, vehicle, "transport.vehicle_created");
        result.vehicles++;
      }
      const route = (await c.query<{ id: string }>("INSERT INTO transport_route(institution_id,code,label,direction) VALUES($1,$2,$3,'inbound') RETURNING id",
        [tenant, b.code, b.area.slice(0, 120)])).rows[0].id;
      await audit(c, s, route, "transport.route_created");
      await c.query("INSERT INTO transport_route_revision(institution_id,route_id,revision,published_at) VALUES($1,$2,1,clock_timestamp())", [tenant, route]);
      for (const [n, stop] of b.stops.entries()) {
        const id = (await c.query<{ id: string }>("INSERT INTO transport_stop(institution_id,route_id) VALUES($1,$2) RETURNING id", [tenant, route])).rows[0].id;
        await c.query(`INSERT INTO transport_route_stop(institution_id,route_id,revision,stop_id,stop_order,label,lat,lon,arrival_offset_min)
          VALUES($1,$2,1,$3,$4,$5,NULL,NULL,$6)`, [tenant, route, id, n + 1, stop.label, p.offsets[n]]);
        await c.query("UPDATE transport_bus_stop SET route_id=$3,route_stop_id=$4 WHERE institution_id=$1 AND id=$2", [tenant, stop.id, route, id]);
      }
      await c.query("UPDATE transport_route SET published_revision=1 WHERE institution_id=$1 AND id=$2", [tenant, route]);
      await audit(c, s, route, "transport.stops_published", 1);
      for (const day of i.days) {
        const schedule = (await c.query<{ id: string }>(`INSERT INTO transport_schedule(institution_id,route_id,revision,vehicle_id,weekday,departure)
          VALUES($1,$2,1,$3,$4,$5::time) RETURNING id`, [tenant, route, vehicle, day, sheetTimeText(p.departure)])).rows[0].id;
        await audit(c, s, schedule, "transport.schedule_created");
        result.schedules++;
      }
      await c.query("UPDATE transport_bus SET route_id=$3,driver_id=$4 WHERE institution_id=$1 AND id=$2", [tenant, b.id, route, driverId]);
      const choices = await listedRidersChooseRoute(c, tenant, b.id, route);
      result.choices += choices;
      await audit(c, s, b.id, "transport.bus_trips_ready", choices);
      result.buses++; result.routes++; result.stops += b.stops.length;
    }
    if (!result.buses) return fail("No bus is ready to get trips. Check the notes in the preview.");
    return result;
  });
}

const returnInput = z.object({ departure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  lead: z.coerce.number().int().min(0).max(120),
  days: z.array(z.coerce.number().int().min(1).max(7)).min(1).max(7).transform(d => [...new Set(d)].sort()) });
export type ReturnTripsResult = { buses: number; stops: number; schedules: number; skipped: string[] };
/**
 * "Add the evening trips back from college" (admin or transport office), for every bus that runs a route and has no trip
 * back yet: a route from college with the same stops in reverse order (each stop mirrors its morning stop, so a place saved
 * on either reaches both), drop times estimated from the morning gaps (lead minutes from college to the first drop, then the
 * morning minutes between stops), on the same vehicle at the departure time on the chosen days. Doing it twice changes nothing.
 */
export async function prepareReturnTrips(s: Scope, raw: unknown): Promise<ReturnTripsResult> {
  const i = returnInput.parse(raw);
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    const tenant = s.institution;
    await lockBuses(c, tenant);
    const { rows: buses } = await c.query<{ id: string; code: string; area: string; route_id: string }>(`SELECT b.id,b.code,b.area,b.route_id
      FROM transport_bus b WHERE b.institution_id=$1 AND b.route_id IS NOT NULL AND b.return_route_id IS NULL ORDER BY b.sort,b.code LIMIT 60`, [tenant]);
    await lockRoutes(c, tenant, buses.map(b => b.route_id));
    const result: ReturnTripsResult = { buses: 0, stops: 0, schedules: 0, skipped: [] };
    for (const b of buses) {
      const { rows: [r] } = await c.query<{ code: string; label: string }>(
        "SELECT code,label FROM transport_route WHERE institution_id=$1 AND id=$2 FOR UPDATE", [tenant, b.route_id]);
      const stops = await publishedStops(c, tenant, b.route_id);
      const { rows: [vehicle] } = await c.query<{ vehicle_id: string }>(`SELECT vehicle_id FROM transport_schedule WHERE institution_id=$1 AND route_id=$2
        AND active ORDER BY weekday LIMIT 1`, [tenant, b.route_id]);
      const taken = r ? (await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND code=$2 AND direction='outbound'", [tenant, r.code])).rowCount : 1;
      if (!r || stops.length < 2 || !vehicle || taken) { result.skipped.push(b.code); continue; }
      const route = (await c.query<{ id: string }>("INSERT INTO transport_route(institution_id,code,label,direction) VALUES($1,$2,$3,'outbound') RETURNING id",
        [tenant, r.code, r.label])).rows[0].id;
      await audit(c, s, route, "transport.route_created");
      await startEvening(c, s, b.route_id, route, i.lead);
      for (const day of i.days) {
        const schedule = (await c.query<{ id: string }>(`INSERT INTO transport_schedule(institution_id,route_id,revision,vehicle_id,weekday,departure)
          VALUES($1,$2,1,$3,$4,$5::time) RETURNING id`, [tenant, route, vehicle.vehicle_id, day, i.departure])).rows[0].id;
        await audit(c, s, schedule, "transport.schedule_created");
        result.schedules++;
      }
      await c.query("UPDATE transport_bus SET return_route_id=$3 WHERE institution_id=$1 AND id=$2", [tenant, b.id, route]);
      await audit(c, s, b.id, "transport.bus_return_trips_ready");
      result.buses++; result.stops += stops.length;
    }
    if (!result.buses) return fail(buses.length ? "No bus could get a trip back. Each needs its stops and a weekly service first." : "Every bus already has its trip back from college.");
    return result;
  });
}

// ---------- Stop places ----------

const placeInput = z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), accuracy: z.number().min(0).max(5000) });
export const riderPlaceAccuracy = 60, riderPlacesPerDay = 3;
/**
 * A student or teacher standing at their own pickup point saves it as the stop's place, when it has none yet. One fix,
 * 60 m accuracy or better; at most three taps a day. Only the stop's place is kept (on the stop), not where the person was.
 */
export async function saveMyStopPlace(s: Scope, raw: unknown) {
  const i = placeInput.parse(raw);
  if (i.accuracy > riderPlaceAccuracy) fail(`Your phone’s location is not exact enough yet (about ${Math.round(i.accuracy)} m). Try again outside, away from buildings.`);
  return transaction(async c => {
    await holdMember(c, s, riderRoles);
    const own = `SELECT bs.route_id,bs.route_stop_id
      FROM transport_bus_rider r JOIN transport_bus_stop bs ON (bs.institution_id,bs.id)=(r.institution_id,r.stop_id) AND bs.stop_order IS NOT NULL
      JOIN transport_bus b ON (b.institution_id,b.id)=(bs.institution_id,bs.bus_id) AND b.route_id=bs.route_id
      WHERE r.institution_id=$1 AND r.account_id=$2 AND r.active`;
    // The route first, then the rider, as everywhere else; the stop is read again once the route is held.
    const { rows: [first] } = await c.query<{ route_id: string }>(own, [s.institution, s.account]);
    if (first) await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND id=$2 FOR UPDATE", [s.institution, first.route_id]);
    const { rows: [mine] } = await c.query<{ route_id: string; route_stop_id: string }>(`${own} FOR SHARE OF r`, [s.institution, s.account]);
    if (!mine || mine.route_id !== first?.route_id) return fail("Your stop isn’t on a running bus route yet.");
    const { rows: [{ taps }] } = await c.query<{ taps: number }>(`SELECT count(*)::int AS taps FROM transport_stop_place_tap
      WHERE institution_id=$1 AND account_id=$2 AND tapped_at>clock_timestamp()-interval '1 day'`, [s.institution, s.account]);
    if (taps >= riderPlacesPerDay) fail(`You can save a stop’s place ${riderPlacesPerDay} times a day. Try again tomorrow.`);
    const { rowCount } = await c.query(`UPDATE transport_route_stop SET lat=round($4::numeric,6),lon=round($5::numeric,6),placed_by='rider',
        placed_at=clock_timestamp(),confirmed=false
      WHERE institution_id=$1 AND route_id=$2 AND stop_id=$3 AND lat IS NULL AND ${liveRevisionsSql("$2")}`,
    [s.institution, mine.route_id, mine.route_stop_id, i.lat, i.lon]);
    if (!rowCount) return fail("Your stop already has a place on the map. Ask the transport office if it looks wrong.");
    await c.query("INSERT INTO transport_stop_place_tap(institution_id,account_id,route_id,stop_id) VALUES($1,$2,$3,$4)",
      [s.institution, s.account, mine.route_id, mine.route_stop_id]);
    await audit(c, s, mine.route_id, "transport.stop_placed_by_rider");
    return true;
  });
}

export type StopPlace = { id: string; order: number; label: string; lat: number | null; lon: number | null; placedBy: "office" | "driver" | "rider" | null;
  placedAt: Date | null; confirmed: boolean; time: string | null; riders: number };
export type BusPlaces = { route: string; code: string; area: string; bus: string; stops: StopPlace[]; unplaced: number; unchecked: number };
/** Every bus-list route with its stops' places, for the office to place and check pins. Admin or transport office. */
export async function officeStopPlaces(s: Scope): Promise<BusPlaces[] | null> {
  if (!(await isMember(s, officeWrite))) return null;
  const { rows } = await db.query<Omit<BusPlaces, "unplaced" | "unchecked">>(`SELECT r.id AS route,r.code,r.label AS area,b.code AS bus,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',x.stop_id,'order',x.stop_order,'label',x.label,'lat',x.lat,'lon',x.lon,
        'placedBy',x.placed_by,'placedAt',x.placed_at,'confirmed',x.confirmed,
        'time',(SELECT to_char(bs.pickup_time,'HH24:MI') FROM transport_bus_stop bs WHERE bs.institution_id=x.institution_id AND bs.route_id=x.route_id
          AND bs.route_stop_id=x.stop_id AND bs.stop_order IS NOT NULL LIMIT 1),
        'riders',(SELECT count(*)::int FROM transport_bus_stop bs JOIN transport_bus_rider br ON (br.institution_id,br.stop_id)=(bs.institution_id,bs.id) AND br.active
          WHERE bs.institution_id=x.institution_id AND bs.route_id=x.route_id AND bs.route_stop_id=x.stop_id AND bs.stop_order IS NOT NULL)) ORDER BY x.stop_order)
        FROM transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision)=(r.institution_id,r.id,r.published_revision)),'[]') AS stops
    FROM transport_bus b JOIN transport_route r ON (r.institution_id,r.id)=(b.institution_id,b.route_id)
    WHERE b.institution_id=$1 AND r.active AND r.published_revision IS NOT NULL ORDER BY b.sort,b.code LIMIT 60`, [s.institution]);
  return rows.map(r => {
    const stops = r.stops.map(x => ({ ...x, lat: x.lat === null ? null : Number(x.lat), lon: x.lon === null ? null : Number(x.lon),
      placedAt: x.placedAt ? new Date(x.placedAt) : null }));
    return { ...r, stops, unplaced: stops.filter(x => x.lat === null).length, unchecked: stops.filter(x => x.lat !== null && !x.confirmed).length };
  });
}

const pinInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("place"), route: z.uuid(), stop: z.uuid(), lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }),
  z.object({ operation: z.literal("confirm"), route: z.uuid(), stop: z.uuid() }),
  z.object({ operation: z.literal("clear"), route: z.uuid(), stop: z.uuid() }),
  z.object({ operation: z.literal("move"), route: z.uuid(), stop: z.uuid(), direction: z.enum(["up", "down"]) }),
  z.object({ operation: z.literal("join"), route: z.uuid(), stop: z.uuid(), into: z.uuid() }),
]);
/** The office places or moves a bus-list stop's pin (confirmed), confirms a pin a phone placed, or clears a wrong one.
 * The change reaches the published stops and any scheduled or running trip at once. Moving a stop up or down and joining two
 * stops publish a new stop list for the coming trips instead (route-revision.ts). Admin or transport office. */
export async function placeRouteStop(s: Scope, raw: unknown) {
  const i = pinInput.parse(raw);
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    await lockRoutes(c, s.institution, [i.route]);
    if (!(await c.query(`SELECT 1 FROM transport_route r WHERE r.institution_id=$1 AND r.id=$2 AND r.active
      AND EXISTS (SELECT 1 FROM transport_bus b WHERE b.institution_id=r.institution_id AND b.route_id=r.id) FOR UPDATE`, [s.institution, i.route])).rowCount)
      fail("Choose a bus route from the bus list.");
    if (i.operation === "move") return moveRouteStop(c, s, i.route, i.stop, i.direction);
    if (i.operation === "join") return joinRouteStop(c, s, i.route, i.stop, i.into);
    const where = `institution_id=$1 AND route_id=$2 AND stop_id=$3 AND ${liveRevisionsSql("$2")}`;
    const { rowCount } = i.operation === "place"
      ? await c.query(`UPDATE transport_route_stop SET lat=round($4::numeric,6),lon=round($5::numeric,6),placed_by='office',placed_at=clock_timestamp(),
          confirmed=true WHERE ${where}`, [s.institution, i.route, i.stop, i.lat, i.lon])
      : i.operation === "confirm"
        ? await c.query(`UPDATE transport_route_stop SET confirmed=true WHERE ${where} AND lat IS NOT NULL`, [s.institution, i.route, i.stop])
        : await c.query(`UPDATE transport_route_stop SET lat=NULL,lon=NULL,placed_by=NULL,placed_at=NULL,confirmed=true WHERE ${where}`, [s.institution, i.route, i.stop]);
    if (!rowCount) fail("This stop changed. Refresh the page and try again.");
    await audit(c, s, i.route, `transport.stop_place_${i.operation === "place" ? "set" : i.operation === "confirm" ? "confirmed" : "cleared"}`);
  });
}

/** Refused while the bus runs its morning trip or its trip back: riders and the driver are following that stop list. */
async function noTripRunning(c: PoolClient, institution: string, route: string, doing: string) {
  const { rows: [t] } = await c.query<{ evening: boolean }>(`SELECT t.route_id<>$2 AS evening FROM transport_trip t WHERE t.institution_id=$1 AND t.state='active'
    AND (t.route_id=$2 OR t.route_id IN (SELECT b.return_route_id FROM transport_bus b WHERE b.institution_id=$1 AND b.route_id=$2)) LIMIT 1`, [institution, route]);
  if (t) fail(`${t.evening ? "The evening trip of this bus" : "A trip on this bus"} is running. ${doing} after it ends.`);
}

/** Swaps a bus-list route stop with its neighbour, in a new published revision (coming trips move to it, finished ones keep
 * theirs) and in the bus list; the trip back from college follows. Times stay with their position (the earlier time goes to
 * the stop that now comes first), so a rider's pickup time follows the new order. Refused while a trip on the bus is running. */
async function moveRouteStop(c: PoolClient, s: Scope, route: string, stop: string, direction: "up" | "down") {
  await noTripRunning(c, s.institution, route, "Change the stop order");
  const stops = await publishedStops(c, s.institution, route);
  const at = stops.findIndex(x => x.id === stop), to = direction === "up" ? at - 1 : at + 1;
  if (at < 0) fail("This stop changed. Refresh the page and try again.");
  if (!stops[to]) fail(direction === "up" ? "This is already the first stop." : "This is already the last stop.");
  const a = stops[at]!, b = stops[to]!;
  const next = stops.map((x, n) => n === at ? { ...b, offset: a.offset } : n === to ? { ...a, offset: b.offset } : x);
  await publishRevision(c, s, route, next);
  const { rows: list } = await c.query<{ id: string; route_stop_id: string; stop_order: number; pickup_time: string | null }>(`SELECT id,route_stop_id,stop_order,pickup_time
    FROM transport_bus_stop WHERE institution_id=$1 AND route_id=$2 AND route_stop_id=ANY($3::uuid[]) AND stop_order IS NOT NULL ORDER BY id FOR UPDATE`,
  [s.institution, route, [stop, b.id]]);
  const mine = list.find(r => r.route_stop_id === stop), theirs = list.find(r => r.route_stop_id === b.id);
  if (mine && theirs) {
    await c.query("UPDATE transport_bus_stop SET stop_order=NULL WHERE institution_id=$1 AND id=$2", [s.institution, mine.id]);
    await c.query("UPDATE transport_bus_stop SET stop_order=$3,pickup_time=$4 WHERE institution_id=$1 AND id=$2", [s.institution, theirs.id, mine.stop_order, mine.pickup_time]);
    await c.query("UPDATE transport_bus_stop SET stop_order=$3,pickup_time=$4 WHERE institution_id=$1 AND id=$2", [s.institution, mine.id, theirs.stop_order, theirs.pickup_time]);
  }
  await followEvening(c, s, route);
  await audit(c, s, route, "transport.stop_order_moved");
}

/** Joins a stop the bus sheet lists twice into the stop that stays (same place, same pickup time): its riders and route
 * choices move to the stop that stays, it leaves the bus list, and a new published revision without it carries the coming
 * trips, morning and evening, a place saved for it going to the stop that stays if that has none
 * (db/999_zzzzzzzzzzzzzzzzzz_010_route_revision_follow.sql). Finished trips keep the stop with their riders and arrivals.
 * The caller holds the office membership and the route locks. */
async function joinRouteStop(c: PoolClient, s: Scope, route: string, stop: string, into: string) {
  if (stop === into) fail("Choose two different stops.");
  await noTripRunning(c, s.institution, route, "Join the stops");
  const stops = await publishedStops(c, s.institution, route);
  if (![stop, into].every(id => stops.some(x => x.id === id))) fail("This stop changed. Refresh the page and try again.");
  if (stops.length < 3) fail("A bus needs at least two stops, so these two can’t be joined.");
  const { rows: list } = await c.query<{ id: string; route_stop_id: string; time: string | null }>(`SELECT id,route_stop_id,to_char(pickup_time,'HH24:MI') AS time
    FROM transport_bus_stop WHERE institution_id=$1 AND route_id=$2 AND route_stop_id=ANY($3::uuid[]) AND stop_order IS NOT NULL ORDER BY id FOR UPDATE`,
  [s.institution, route, [stop, into]]);
  const gone = list.find(r => r.route_stop_id === stop), kept = list.find(r => r.route_stop_id === into);
  if (!kept) fail("This stop changed. Refresh the page and try again.");
  if (gone && gone.time !== kept!.time) fail("These two stops have different pickup times, so they can’t be joined. Move or fix one first.");
  const { rows: [mirror] } = await c.query<{ id: string }>("SELECT mirror_stop_id AS id FROM transport_stop_mirror WHERE institution_id=$1 AND route_id=$2 AND stop_id=$3",
    [s.institution, route, stop]);
  if (gone) {
    await c.query("UPDATE transport_bus_rider SET stop_id=$3 WHERE institution_id=$1 AND stop_id=$2", [s.institution, gone.id, kept!.id]);
    await c.query("UPDATE transport_bus_stop SET stop_order=NULL WHERE institution_id=$1 AND id=$2", [s.institution, gone.id]);
  }
  await c.query("UPDATE transport_choice SET stop_id=$4,changed_at=clock_timestamp() WHERE institution_id=$1 AND route_id=$2 AND stop_id=$3",
    [s.institution, route, stop, into]);
  await c.query("SELECT public.transport_join_route_stop($1,$2,$3,$4)", [s.institution, route, stop, into]);
  await followEvening(c, s, route, mirror ? { joined: { gone: mirror.id, into } } : {});
  await audit(c, s, route, "transport.stop_joined");
}

export type JoinPlan = { route: string; bus: string; area: string; groups: { keep: { id: string; label: string }; drop: { id: string; label: string }[]; time: string | null; riders: number }[];
  check: { a: string; b: string; why: "time" | "apart" | "name" }[] };
/** Stops each bus lists twice: neighbours with look-alike names and the same pickup time (joined in one step), and
 * look-alikes to check by hand. Admin or transport office. */
export async function stopJoinPlan(s: Scope): Promise<JoinPlan[] | null> {
  const routes = await officeStopPlaces(s);
  if (!routes) return null;
  return routes.map(r => {
    const stops = r.stops.filter(x => x.time !== null);
    const { groups, check } = joinGroups(stops);
    return { route: r.route, bus: r.bus, area: r.area,
      groups: groups.map(g => ({ keep: { id: g.keep.id, label: g.keep.label }, drop: g.drop.map(d => ({ id: d.id, label: d.label })), time: g.keep.time,
        riders: g.keep.riders + g.drop.reduce((n, d) => n + d.riders, 0) })),
      check: check.map(c => ({ a: c.a.label, b: c.b.label, why: c.why })) };
  }).filter(r => r.groups.length || r.check.length);
}

/** Joins every group stopJoinPlan finds, bus by bus. A group that is refused (the bus is running a trip) is skipped and
 * named. Admin or transport office. */
export async function joinLookAlikeStops(s: Scope) {
  const plan = await stopJoinPlan(s);
  if (!plan) throw unavailable();
  let joined = 0;
  const skipped: string[] = [];
  for (const r of plan) for (const g of r.groups) for (const d of g.drop) {
    try { await placeRouteStop(s, { operation: "join", route: r.route, stop: d.id, into: g.keep.id }); joined++; }
    catch (e) { if (e instanceof WorkflowError) skipped.push(`${r.bus} ${d.label}`); else throw e; }
  }
  return { joined, skipped };
}
