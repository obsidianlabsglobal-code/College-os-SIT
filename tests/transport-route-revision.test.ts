// covers: TO-001, TR-003
// Changing the stops of a route in service (db/999_zzzzzzzzzzzzzzzzzz_010_route_revision_follow.sql, lib/transport/route-revision.ts)
// against PostgreSQL: joining, moving and re-importing stops write a new published revision; finished and running trips keep
// theirs whole, trips that have not started move with their riders and notices, and the trip back from college stays in step.
// Every name is invented. Trips are simulated, so no live switch is needed.
import "../scripts/environment";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { importBusSheet, placeRouteStop, prepareBusTrips, prepareReturnTrips, setBusDetails, type BusImportPreview, type BusImportResult,
  type BusTripPreview } from "../lib/transport/bus-list";
import { officeBoardingLog } from "../lib/transport/boarding";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { recordStopEvent } from "../lib/transport/stop-events";
import { changeTransportTrip, officeTripStatus } from "../lib/transport/trips";
import { grantFakeTransportOffice } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = f.institution, tag = randomUUID().slice(0, 8), codes = [`R${tag}-1`, `R${tag}-2`], everyDay = [1, 2, 3, 4, 5, 6, 7];
const cases: string[] = [];
let office: Awaited<ReturnType<typeof grantFakeTransportOffice>>, transport: Scope, studentScope: Scope, student = "";
let studentChoice: { route_id: string; stop_id: string } | undefined, studentBus: string[] = [];

const head = "route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime";
type Row = [rider: string, stop: string, time: string];
const bus1: Row[] = [["One", "First Gate", "7:30 AM"], ["Two", "Paper Mill", "7:40 AM"], ["Three", "Peper Mill", "7:40 AM"], ["Four", "Lake Road", "7:50 AM"], ["Five", "College", "8:10 AM"]];
const bus2: Row[] = [["Six", "South Gate", "7:15 AM"], ["Seven", "River Bend", "7:25 AM"], ["Eight", "Hill View", "7:35 AM"], ["Nine", "College", "8:05 AM"]];
const sheet = (code: string, rows: Row[]) => [head, ...rows.map(([who, stop, time], n) =>
  `${code}\tFictional ${code}\t\t\t\t\t${n + 1}\t${who} ${tag}\t${stop}\t1st year\t${time}`)].join("\n");
async function save(code: string, rows: Row[]) {
  const text = sheet(code, rows), preview = await importBusSheet(transport, text) as BusImportPreview;
  assert.ok(preview.token, preview.problems.join(" "));
  return await importBusSheet(transport, text, preview.token) as BusImportResult;
}
type Stop = { id: string; label: string; offset: number; lat: string | null };
const stopsAt = async (route: string, revision?: number) => (await owner.query<Stop>(`SELECT x.stop_id AS id,x.label,x.arrival_offset_min AS "offset",x.lat
  FROM transport_route_stop x JOIN transport_route r ON (r.institution_id,r.id)=(x.institution_id,x.route_id)
  WHERE x.institution_id=$1 AND x.route_id=$2 AND x.revision=COALESCE($3,r.published_revision) ORDER BY x.stop_order`, [i, route, revision ?? null])).rows;
const published = async (route: string) => (await owner.query<{ n: number }>("SELECT published_revision AS n FROM transport_route WHERE institution_id=$1 AND id=$2", [i, route])).rows[0]!.n;
const routesOf = async (code: string) => (await owner.query<{ id: string; morning: string; evening: string }>(
  "SELECT id,route_id AS morning,return_route_id AS evening FROM transport_bus WHERE institution_id=$1 AND code=$2", [i, code])).rows[0]!;
const dayFrom = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
/** A simulated trip of the route's weekly service, `n` days from today. */
async function tripOn(route: string, n: number) {
  const day = dayFrom(n), weekday = new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
  const { rows: [x] } = await owner.query<{ id: string }>("SELECT id FROM transport_schedule WHERE institution_id=$1 AND route_id=$2 AND weekday=$3 AND active", [i, route, weekday]);
  return String(await changeTransportTrip(transport, { operation: "create-trip", schedule: x!.id, day, mode: "simulated" }));
}
/** Everything a trip and its records say, exactly as stored. */
const whole = async (trip: string) => JSON.stringify((await owner.query(`SELECT to_jsonb(t) AS trip,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.student_id) FROM transport_trip_rider p WHERE (p.institution_id,p.trip_id)=(t.institution_id,t.id)) AS riders,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.recorded_at) FROM transport_stop_event e WHERE (e.institution_id,e.trip_id)=(t.institution_id,t.id)) AS events,
  (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.stop_order) FROM transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision)=(t.institution_id,t.route_id,t.revision)) AS stops
  FROM transport_trip t WHERE t.institution_id=$1 AND t.id=$2`, [i, trip])).rows);
const revisionOf = async (trip: string) => (await owner.query<{ n: number }>("SELECT revision AS n FROM transport_trip WHERE institution_id=$1 AND id=$2", [i, trip])).rows[0]!.n;
/** The evening list is the morning list reversed, `lead` minutes to the first drop, places shared. */
async function assertInStep(code: string, lead: number) {
  const { morning, evening } = await routesOf(code), m = await stopsAt(morning), e = await stopsAt(evening), last = Math.max(...m.map(x => x.offset));
  assert.deepEqual(e.map(x => [x.label, x.offset, x.lat]), [...m].reverse().map(x => [x.label, lead + last - x.offset, x.lat]));
  const { rows } = await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM transport_schedule s JOIN transport_route r ON (r.institution_id,r.id)=(s.institution_id,s.route_id)
    WHERE s.institution_id=$1 AND s.route_id=ANY($2::uuid[]) AND s.active AND s.revision=r.published_revision`, [i, [morning, evening]]);
  assert.equal(rows[0]!.n, 14, "every weekly service, morning and evening, runs the published stops");
}

before(async () => {
  office = await grantFakeTransportOffice(owner);
  transport = { institution: i, account: office.account, role: "transport" };
  student = (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0]!.id;
  studentScope = { institution: i, account: student, role: "student" };
  studentChoice = (await owner.query<{ route_id: string; stop_id: string }>("SELECT route_id,stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2", [i, student])).rows[0];
  studentBus = (await owner.query<{ id: string }>("UPDATE transport_bus_rider SET active=false WHERE institution_id=$1 AND account_id=$2 AND active RETURNING id", [i, student])).rows.map(r => r.id);
  await save(codes[0]!, bus1);
  await save(codes[1]!, bus2);
  // The demo student rides bus 1 from the stop the sheet lists twice.
  await owner.query(`UPDATE transport_bus_rider SET account_id=$2,source='self' WHERE institution_id=$1 AND name=$3`, [i, student, `Three ${tag}`]);
  const preview = await prepareBusTrips(transport, { seats: 40, days: everyDay }) as BusTripPreview;
  await prepareBusTrips(transport, { seats: 40, days: everyDay }, preview.token);
  await prepareReturnTrips(transport, { departure: "16:30", lead: 10, days: everyDay });
});

after(async () => {
  try {
    const buses = "SELECT id FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)", routes = "SELECT id FROM transport_route WHERE institution_id=$1 AND code=ANY($2)";
    const trips = `SELECT id FROM transport_trip WHERE institution_id=$1 AND route_id IN (${routes})`, args = [i, codes];
    await owner.query(`DELETE FROM transport_replacement WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    for (const table of ["transport_disruption", "transport_stop_event", "transport_trip_rider", "transport_stop_forecast"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id IN (${trips})`, args);
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, cases]);
    for (const table of ["transport_trip", "transport_schedule", "transport_choice"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    if (studentChoice) await owner.query(`INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id) VALUES($1,$2,$3,$4)
      ON CONFLICT (institution_id,student_id) DO UPDATE SET route_id=EXCLUDED.route_id,stop_id=EXCLUDED.stop_id`, [i, student, studentChoice.route_id, studentChoice.stop_id]);
    for (const table of ["transport_bus_rider", "transport_bus_stop"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND bus_id IN (${buses})`, args);
    await owner.query("DELETE FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)", args);
    await owner.query("UPDATE transport_bus_rider SET active=true WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, studentBus]);
    await owner.query("UPDATE transport_route SET published_revision=NULL WHERE institution_id=$1 AND code=ANY($2)", args);
    for (const table of ["transport_stop_mirror", "transport_route_stop", "transport_route_revision", "transport_stop"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    await owner.query("DELETE FROM transport_route WHERE institution_id=$1 AND code=ANY($2)", args);
    await owner.query("DELETE FROM transport_vehicle WHERE institution_id=$1 AND label=ANY($2)", args);
    if (office.granted) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'", [i, office.account]);
  } finally {
    await Promise.all([db.end(), owner.end()]);
  }
});

test("joining a stop that a finished trip used: the finished trip stays whole, coming trips and the trip back move on", async () => {
  const { morning, evening } = await routesOf(codes[0]!);
  const first = await stopsAt(morning), [, keep, drop] = first.map(x => x.id) as [string, string, string];
  // A finished morning trip and a finished trip back, each with the student at the stop listed twice and an arrival there.
  const finished: string[] = [];
  for (const [route, stop] of [[morning, drop], [evening, (await stopsAt(evening))[2]!.id]] as const) {
    const trip = await tripOn(route, 1);
    await changeTransportTrip(transport, { operation: "start-trip", trip });
    await recordStopEvent(transport, { trip, stop, kind: "arrival" });
    await changeTransportTrip(transport, { operation: "complete-trip", trip });
    finished.push(trip);
  }
  const before = await Promise.all(finished.map(whole));
  assert.equal(before.every(x => x.includes(student)), true, "both trips carried the student");
  // Coming trips: one plain, one cancelled with a notice at the joined stop, one the replacement of that cancelled trip.
  const next = await tripOn(morning, 2), cancelled = await tripOn(morning, 3), nextEvening = await tripOn(evening, 2), replacement = await tripOn(morning, 4);
  const incident = (await owner.query<{ id: string; entry: string }>(`WITH entry AS (INSERT INTO case_record(institution_id,kind,subject_id,opened_by,title,body)
      VALUES($1,'transport_incident',$2,$2,'Fictional','Fictional') RETURNING id)
    INSERT INTO transport_disruption(institution_id,trip_id,route_id,revision,stop_id,case_id,kind,created_by)
    SELECT $1,$3,$4,1,$5,id,'trip_cancelled',$2 FROM entry RETURNING id,case_id AS entry`, [i, office.account, cancelled, morning, drop])).rows[0]!;
  cases.push(incident.entry);
  await changeTransportTrip(transport, { operation: "cancel-trip", trip: cancelled });
  await owner.query(`INSERT INTO transport_replacement(institution_id,disruption_id,replacement_trip_id,route_id,revision,stop_id) VALUES($1,$2,$3,$4,1,$5)`,
    [i, incident.id, replacement, morning, drop]);
  await placeRouteStop(transport, { operation: "place", route: morning, stop: drop, lat: 12.31, lon: 76.62 });
  const pinned = await Promise.all(finished.map(whole));

  await placeRouteStop(transport, { operation: "join", route: morning, stop: drop, into: keep });

  assert.deepEqual(await Promise.all(finished.map(whole)), pinned, "nothing about the finished trips changed");
  assert.deepEqual((await stopsAt(morning, 1)).map(x => x.id), first.map(x => x.id), "the old stop list is still there");
  const status = (await officeTripStatus(transport, dayFrom(1))).find(t => t.id === finished[0]);
  assert.deepEqual(status?.stops.map(x => x.label), bus1.map(x => x[1]), "the office reads the finished trip with the stops it ran");
  const log = (await officeBoardingLog(transport)).find(t => t.trip === finished[0]);
  assert.deepEqual(log?.manifest.map(x => x.stop), ["Peper Mill"], "its rider list still names the joined stop");
  const now = await stopsAt(morning);
  assert.deepEqual(now.map(x => [x.label, x.offset]), [["First Gate", 0], ["Paper Mill", 10], ["Lake Road", 20], ["College", 40]]);
  assert.equal(Number(now[1]!.lat), 12.31, "the place saved for the joined stop goes to the stop that stays");
  await assertInStep(codes[0]!, 10);
  assert.deepEqual(await Promise.all([next, cancelled, replacement].map(revisionOf)), [2, 2, 2]);
  assert.equal(await revisionOf(nextEvening), await published(evening));
  assert.deepEqual((await owner.query("SELECT revision,stop_id FROM transport_disruption WHERE institution_id=$1 AND id=$2", [i, incident.id])).rows, [{ revision: 2, stop_id: keep }]);
  assert.deepEqual((await owner.query("SELECT revision,stop_id FROM transport_replacement WHERE institution_id=$1 AND disruption_id=$2", [i, incident.id])).rows, [{ revision: 2, stop_id: keep }]);
  assert.deepEqual((await owner.query("SELECT stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2", [i, student])).rows, [{ stop_id: keep }]);

  // The next trips carry the student from the stop that stays, morning and evening.
  for (const [trip, stop] of [[next, keep], [nextEvening, (await stopsAt(evening))[2]!.id]] as const) {
    await changeTransportTrip(transport, { operation: "start-trip", trip });
    assert.deepEqual((await owner.query("SELECT stop_id FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2 AND student_id=$3", [i, trip, student])).rows, [{ stop_id: stop }]);
    await changeTransportTrip(transport, { operation: "complete-trip", trip });
  }
  // The cancelled day is still taken on the service that replaced the old one.
  await assert.rejects(() => tripOn(morning, 3), /already exists/);
  await assert.rejects(() => placeRouteStop(transport, { operation: "join", route: morning, stop: drop, into: keep }), /This stop changed/, "a second join is refused in words");
  assert.equal(await published(morning), 2, "and changes nothing");
});

test("a running trip keeps its stops: the office waits to join or move, and the database function leaves it alone", async () => {
  const { morning, evening } = await routesOf(codes[1]!);
  const stops = await stopsAt(morning), running = await tripOn(evening, 1), later = await tripOn(evening, 2);
  await changeTransportTrip(transport, { operation: "start-trip", trip: running });
  const before = await whole(running);
  await assert.rejects(() => placeRouteStop(transport, { operation: "move", route: morning, stop: stops[1]!.id, direction: "down" }), /evening trip of this bus is running/);
  await assert.rejects(() => placeRouteStop(transport, { operation: "join", route: morning, stop: stops[2]!.id, into: stops[1]!.id }), /evening trip of this bus is running/);
  // Importing the sheet again covers every bus, so it goes ahead: the running trip keeps its list, the later one moves.
  assert.equal((await save(codes[1]!, [bus2[0]!, bus2[2]!, bus2[1]!, bus2[3]!].map((r, n) => [r[0], r[1], bus2[n]![2]]))).routes, 1);
  assert.equal(await whole(running), before);
  assert.equal(await revisionOf(later), await published(evening));
  await assertInStep(codes[1]!, 10);
  await changeTransportTrip(transport, { operation: "complete-trip", trip: running });
});

test("importing the sheet again carries added, removed, renamed, reordered and retimed stops to both trips", async () => {
  const { id: bus, morning, evening } = await routesOf(codes[1]!);
  const before = await stopsAt(morning), coming = await tripOn(morning, 3), comingEvening = await tripOn(evening, 3);
  await placeRouteStop(transport, { operation: "place", route: morning, stop: before.find(x => x.label === "River Bend")!.id, lat: 12.29, lon: 76.61 });
  await owner.query("UPDATE transport_bus_rider SET active=false WHERE institution_id=$1 AND account_id=$2", [i, student]);
  await owner.query("UPDATE transport_choice SET route_id=$3,stop_id=$4 WHERE institution_id=$1 AND student_id=$2", [i, student, morning, before.find(x => x.label === "Hill View")!.id]);
  // Ten minutes earlier; Hill View leaves, Temple Street joins, River Bend is written differently.
  const result = await save(codes[1]!, [["Six", "South Gate", "7:05 AM"], ["Seven", "River  bend.", "7:20 AM"], ["Ten", "Temple Street", "7:30 AM"], ["Nine", "College", "8:05 AM"]]);
  assert.deepEqual([result.routes, result.kept], [1, undefined]);
  const now = await stopsAt(morning), label = now[1]!.label;
  assert.match(label, /River\s+bend/);
  assert.deepEqual(now.map(x => [x.label, x.offset]), [["South Gate", 0], [label, 15], ["Temple Street", 25], ["College", 60]]);
  assert.deepEqual([now[0]!.id, now[1]!.id, now[3]!.id], ["South Gate", "River Bend", "College"].map(l => before.find(x => x.label === l)!.id), "a stop that stays keeps its id");
  assert.equal(Number(now[1]!.lat), 12.29, "and its place");
  await assertInStep(codes[1]!, 10);
  assert.deepEqual(await Promise.all([revisionOf(coming), revisionOf(comingEvening)]), [await published(morning), await published(evening)]);
  const { rows: times } = await owner.query<{ route: string; at: string }>(`SELECT DISTINCT route_id AS route,to_char(departure,'HH24:MI') AS at FROM transport_schedule
    WHERE institution_id=$1 AND route_id=ANY($2::uuid[]) AND active`, [i, [morning, evening]]);
  assert.deepEqual(Object.fromEntries(times.map(x => [x.route, x.at])), { [morning]: "07:05", [evening]: "16:30" }, "the bus leaves at its new first time");
  assert.equal((await owner.query<{ at: string }>("SELECT to_char(scheduled_departure_at AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS at FROM transport_trip WHERE institution_id=$1 AND id=$2",
    [i, coming])).rows[0]!.at, "07:05");
  assert.equal((await owner.query("SELECT 1 FROM transport_choice WHERE institution_id=$1 AND student_id=$2", [i, student])).rowCount, 0, "a choice of a stop that left is cleared, so the student is asked again");
  assert.equal((await owner.query("SELECT 1 FROM transport_bus_stop WHERE institution_id=$1 AND bus_id=$2 AND stop_order IS NOT NULL AND route_stop_id IS NULL", [i, bus])).rowCount, 0);
  // The same sheet again publishes nothing.
  const revision = await published(morning);
  assert.equal((await save(codes[1]!, [["Six", "South Gate", "7:05 AM"], ["Seven", "River  bend.", "7:20 AM"], ["Ten", "Temple Street", "7:30 AM"], ["Nine", "College", "8:05 AM"]])).routes, undefined);
  assert.equal(await published(morning), revision);
});

test("stops published from the route map reach the trip back, and a route changed by hand is not overwritten by the sheet", async () => {
  const { id: bus, morning, evening } = await routesOf(codes[1]!);
  const list = async () => (await stopsAt(morning)).map((x, n) => ({ id: x.id, label: x.label, lat: 12.3 + n / 100, lon: 76.6, offset: x.offset }));
  const services = (await owner.query<{ id: string }>("SELECT id FROM transport_schedule WHERE institution_id=$1 AND route_id=$2 AND active", [i, morning])).rows;
  for (const x of services) await changeTransportCatalog(transport, { operation: "retire-schedule", schedule: x.id });
  const stops = await list();
  stops.splice(1, 0, { id: undefined as unknown as string, label: "Bridge End", lat: 12.305, lon: 76.6, offset: 5 });
  await changeTransportCatalog(transport, { operation: "publish-stops", route: morning, expected: await published(morning), stops });
  assert.deepEqual((await stopsAt(evening)).map(x => x.label), stops.map(x => x.label).reverse());
  const revision = await published(morning);
  const again = await save(codes[1]!, bus2);
  assert.deepEqual([again.routes, again.kept], [undefined, [codes[1]]]);
  assert.equal(await published(morning), revision);
  // Pointing the bus at another route takes that route's trip back with it, and back again.
  const other = await routesOf(codes[0]!);
  await setBusDetails(transport, { bus, plate: "", route: other.morning });
  assert.equal((await routesOf(codes[1]!)).evening, other.evening);
  await setBusDetails(transport, { bus, plate: "", route: morning });
  assert.equal((await routesOf(codes[1]!)).evening, evening);
});

test("two joins at the same moment give one clean result; only the college's office can join, in the app and in the database", async () => {
  await save(codes[0]!, bus1);
  const { morning } = await routesOf(codes[0]!), stops = await stopsAt(morning), revision = await published(morning);
  assert.equal(stops.length, 5, "the sheet lists the stop twice again");
  const [keep, drop] = [stops[1]!.id, stops[2]!.id];
  const outsider: Scope = { institution: f.otherInstitution, account: office.account, role: "transport" };
  for (const s of [studentScope, outsider]) await assert.rejects(() => placeRouteStop(s, { operation: "join", route: morning, stop: drop, into: keep }), /unavailable/);
  // As the app's own database role, with another college's id or another route's stop.
  const elsewhere = (await stopsAt((await routesOf(codes[1]!)).morning))[0]!.id;
  for (const [sql, args, message] of [
    ["SELECT transport_join_route_stop($1,$2,$3,$4)", [f.otherInstitution, morning, drop, keep], /no such published route/],
    ["SELECT transport_join_route_stop($1,$2,$3,$4)", [i, morning, elsewhere, keep], /not on this route/],
    ["SELECT transport_join_route_stop($1,$2,$3,$4)", [i, morning, drop, elsewhere], /not on this route/],
    ["SELECT transport_follow_revision($1,$2)", [f.otherInstitution, morning], /no such published route/],
    ["SELECT transport_follow_revision($1,$2,$3,$4)", [i, morning, elsewhere, keep], /not on this route/],
    ["SELECT transport_follow_revision($1,$2,$3,$4)", [i, morning, drop, elsewhere], /not on this route/],
  ] as [string, string[], RegExp][]) await assert.rejects(() => db.query(sql, args), message);
  assert.equal(await published(morning), revision);

  const both = await Promise.allSettled([1, 2].map(() => placeRouteStop(transport, { operation: "join", route: morning, stop: drop, into: keep })));
  assert.deepEqual(both.map(x => x.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((both.find(x => x.status === "rejected") as PromiseRejectedResult).reason), /This stop changed/);
  assert.equal(await published(morning), revision + 1, "one join, one new stop list");
  await assertInStep(codes[0]!, 10);
});

test("creating the week's trips never runs a day's service twice after its stops changed", async () => {
  const { morning } = await routesOf(codes[0]!), live = process.env.NEXUS_TRANSPORT_LIVE_ENABLED;
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "true";
  try {
    const stops = await stopsAt(morning);
    await placeRouteStop(transport, { operation: "move", route: morning, stop: stops[1]!.id, direction: "down" });
    await assertInStep(codes[0]!, 10);
    await changeTransportTrip(transport, { operation: "create-week-trips" });
    const { rows } = await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM transport_trip WHERE institution_id=$1 AND route_id=$2 AND service_on>=$3::date
      GROUP BY service_on`, [i, morning, dayFrom(1)]);
    assert.ok(rows.length >= 6);
    assert.ok(rows.every(r => r.n === 1), "finished, cancelled and new trips: one a day");
  } finally { if (live === undefined) delete process.env.NEXUS_TRANSPORT_LIVE_ENABLED; else process.env.NEXUS_TRANSPORT_LIVE_ENABLED = live; }
});
