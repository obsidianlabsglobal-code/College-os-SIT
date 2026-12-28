// Bus trips from the bus list (db/999_zzzzzzzzzzz_bus_trips.sql) against PostgreSQL: "Get these buses ready for trips"
// (preview, signed confirm, idempotent), the week's trips with the bus-list driver, the driver's "Reached stop" placing a
// stop from a fresh fix, rider and parent progress from arrivals with stops that have no position, a rider saving their
// stop's place, and the office checking pins. Every name, phone and position is invented.
import "../scripts/environment";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { eveningShown, importBusSheet, myBus, officeBusList, officeStopPlaces, placeRouteStop, prepareBusTrips, prepareReturnTrips, saveMyStopPlace, setBusDetails, stopOffsets,
  type BusImportPreview, type BusTripPreview, type BusTripResult } from "../lib/transport/bus-list";
import { changeTransportTrip } from "../lib/transport/trips";
import { tripRiders } from "../lib/transport/bus-alerts";
import { configureDriverPhone, enrollDriverPhone, unlockDriverPhone } from "../lib/transport/driver-phone";
import { applyDriverCommand, checklist, driverReachedStop, driverToday } from "../lib/transport/driver-workspace";
import { acceptDriverPhonePosition } from "../lib/transport/telemetry";
import { studentTimeline } from "../lib/transport/student-timeline";
import { grantFakeTransportOffice } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const codes = [`B${tag}-1`, `B${tag}-2`];
const people: string[] = [];
let office: Awaited<ReturnType<typeof grantFakeTransportOffice>> | undefined;
let studentChoice: { route_id: string; stop_id: string } | null | undefined;
let student = "";
const liveBefore = process.env.NEXUS_TRANSPORT_LIVE_ENABLED;

after(async () => {
  try {
    const i = f.institution;
    const buses = "SELECT id FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)";
    const routes = "SELECT id FROM transport_route WHERE institution_id=$1 AND code=ANY($2)";
    const trips = `SELECT id FROM transport_trip WHERE institution_id=$1 AND route_id IN (${routes})`;
    const vehicles = "SELECT id FROM transport_vehicle WHERE institution_id=$1 AND label LIKE ANY($2)";
    const args = [i, codes], vargs = [i, codes.map(c => `${c}%`)];
    for (const table of ["transport_stop_event", "transport_driver_check", "transport_driver_command", "transport_trip_rider", "transport_pickup_alert",
      "transport_bus_countdown", "transport_stop_forecast", "transport_latest_position", "transport_position", "transport_backup_fix"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id IN (${trips})`, args);
    await owner.query(`DELETE FROM transport_trip WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    await owner.query(`DELETE FROM transport_device WHERE institution_id=$1 AND vehicle_id IN (${vehicles})`, vargs);
    await owner.query(`DELETE FROM transport_driver_phone WHERE institution_id=$1 AND vehicle_id IN (${vehicles})`, vargs);
    await owner.query(`DELETE FROM transport_schedule WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    await owner.query(`DELETE FROM transport_stop_place_tap WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    await owner.query(`DELETE FROM transport_choice WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    if (studentChoice) await owner.query(`INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id) VALUES($1,$2,$3,$4)
      ON CONFLICT (institution_id,student_id) DO UPDATE SET route_id=EXCLUDED.route_id,stop_id=EXCLUDED.stop_id`, [i, student, studentChoice.route_id, studentChoice.stop_id]);
    await owner.query(`DELETE FROM transport_bus_change WHERE institution_id=$1 AND to_bus IN (${buses})`, args);
    await owner.query(`DELETE FROM transport_bus_rider WHERE institution_id=$1 AND bus_id IN (${buses})`, args);
    await owner.query(`DELETE FROM transport_bus_stop WHERE institution_id=$1 AND bus_id IN (${buses})`, args);
    await owner.query("DELETE FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)", args);
    await owner.query(`UPDATE transport_route SET published_revision=NULL WHERE institution_id=$1 AND code=ANY($2)`, args);
    await owner.query(`DELETE FROM transport_stop_mirror WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    for (const table of ["transport_route_stop", "transport_route_revision", "transport_stop"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND route_id IN (${routes})`, args);
    await owner.query("DELETE FROM transport_route WHERE institution_id=$1 AND code=ANY($2)", args);
    await owner.query("DELETE FROM transport_vehicle WHERE institution_id=$1 AND label LIKE ANY($2)", vargs);
    const drivers = (await owner.query<{ id: string }>(`SELECT u.id FROM "user" u WHERE u.name LIKE $1`, [`%Driver ${tag}`])).rows.map(r => r.id);
    const everyone = [...people, ...drivers];
    if (everyone.length) {
      await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=ANY($2::text[])", [i, everyone]);
      await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2::text[])", [i, everyone]);
      await owner.query(`DELETE FROM audit_event WHERE actor_id=ANY($1::text[])`, [everyone]);
      await owner.query(`DELETE FROM "user" WHERE id=ANY($1::text[])`, [everyone]);
    }
    if (office?.granted) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'", [i, office.account]);
  } finally {
    if (liveBefore === undefined) delete process.env.NEXUS_TRANSPORT_LIVE_ENABLED; else process.env.NEXUS_TRANSPORT_LIVE_ENABLED = liveBefore;
    await Promise.all([db.end(), owner.end()]);
  }
});

async function fictional(name: string, role: "faculty" | "driver", phone?: string) {
  const id = `bus-trips-${randomUUID()}`;
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)`, [id, name, `${id}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,$3)", [f.institution, id, role]);
  if (phone) await owner.query("INSERT INTO person_detail(institution_id,account_id,phone) VALUES($1,$2,$3)", [f.institution, id, phone]);
  people.push(id);
  return { institution: f.institution, account: id, role } as Scope;
}
const accountOf = async (alias: string) => (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
const indiaMinute = () => { const at = new Date(Date.now() + 330 * 60_000); return at.getUTCHours() * 60 + at.getUTCMinutes(); };
let leaves = 0;
/** "h:mm AM" in India, `minutes` from now. The first bus (20) leaves today at any hour, because only a trip still to come today is made:
 * near midnight it leaves sooner, and its later stops are after midnight. */
function clockIn(minutes: number) {
  const at = (leaves + minutes - 20) % 1440, h = Math.floor(at / 60), m = at % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

test("a bus still on the road at midnight goes on into the next day; a time typed too early takes the one before", () => {
  const at = (h: number, m: number) => h * 60 + m;
  assert.deepEqual(stopOffsets([at(23, 40), at(23, 55), at(0, 5), null, at(0, 30)]), { offsets: [0, 15, 25, 25, 50], untimed: 1, backwards: 0 });
  assert.deepEqual(stopOffsets([at(7, 30), at(7, 50), at(7, 40), at(8, 0)]), { offsets: [0, 20, 20, 30], untimed: 0, backwards: 1 });
  assert.deepEqual(stopOffsets([at(23, 50), at(7, 0)]), { offsets: [0, 0], untimed: 0, backwards: 1 }, "seven hours to the next stop is a typing mistake");
});

test("bus-list buses get ready for trips, run live with unplaced stops, and learn stop places from phones", async () => {
  // In the very last minute of the day nothing is still to come: this waits for the new day.
  while (indiaMinute() === 1439) await new Promise(done => setTimeout(done, 1_000));
  leaves = Math.min(indiaMinute() + 20, 1439);
  office = await grantFakeTransportOffice(owner);
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "true";
  const i = f.institution;
  const transport: Scope = { institution: i, account: office.account, role: "transport" };
  const admin: Scope = { institution: i, account: await accountOf("admin"), role: "admin" };
  student = await accountOf("student");
  const studentScope: Scope = { institution: i, account: student, role: "student" };
  studentChoice = (await owner.query<{ route_id: string; stop_id: string }>("SELECT route_id,stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2",
    [i, student])).rows[0] ?? null;
  const digits = String(Date.now()).slice(-8);
  const knownPhone = `91${digits}`, newPhone = `92${digits}`;
  const known = await fictional(`Known Driver ${tag}`, "driver", `+91 ${knownPhone.slice(0, 5)} ${knownPhone.slice(5)}`);
  const teacher = await fictional(`Fictional Teacher ${tag}`, "faculty");

  const head = "route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime";
  const sheet = [head,
    `${codes[0]}\tFictional North\tNew Driver ${tag}\t${newPhone}\t\t\t1\tRider One ${tag}\tFirst Gate\t1st year\t${clockIn(20)}`,
    `${codes[0]}\t\t\t\t\t\t2\tRider Two ${tag}\tSecond Cross\t2nd year\t${clockIn(30)}`,
    `${codes[0]}\t\t\t\t\t\t3\tFictional Teacher ${tag}\tThird Circle\tFaculty\t${clockIn(40)}`,
    `${codes[0]}\t\t\t\t\t\t4\tRider Four ${tag}\tFourth Main\t3rd year\t${clockIn(50)}`,
    `${codes[1]}\tFictional South\tSame Driver ${tag}\t${knownPhone}\t\t\t1\tRider Five ${tag}\tSouth Gate\t1st year\t${clockIn(25)}`,
    `${codes[1]}\t\t\t\t\t\t2\tRider Six ${tag}\tRiver Bend\t1st year\t`,
    `${codes[1]}\t\t\t\t\t\t3\tRider Seven ${tag}\tLast Stop\t1st year\t${clockIn(45)}`,
  ].join("\n");
  const imported = await importBusSheet(transport, sheet) as BusImportPreview;
  assert.ok(imported.token, imported.problems.join(" "));
  await importBusSheet(transport, sheet, imported.token);
  // The demo student rides bus 1 from its first stop; the teacher claims their own row.
  const bus1 = (await owner.query<{ id: string }>("SELECT id FROM transport_bus WHERE institution_id=$1 AND code=$2", [i, codes[0]])).rows[0].id;
  await owner.query("UPDATE transport_bus_rider SET account_id=NULL WHERE institution_id=$1 AND account_id=$2 AND active", [i, student]);
  await owner.query("UPDATE transport_bus_rider SET account_id=$3 WHERE institution_id=$1 AND bus_id=$2 AND name=$4", [i, bus1, student, `Rider One ${tag}`]);
  await owner.query("UPDATE transport_bus_rider SET account_id=$3 WHERE institution_id=$1 AND bus_id=$2 AND name=$4", [i, bus1, teacher.account, `Fictional Teacher ${tag}`]);

  // Preview: only the office; nothing written; the second bus reuses the driver with the same phone and fills a missing time.
  await assert.rejects(() => prepareBusTrips(studentScope, { seats: 40, days: [1, 2, 3, 4, 5, 6, 7] }));
  await assert.rejects(() => prepareBusTrips(transport, { seats: 0, days: [1] }));
  // Seats can stay empty until the office knows them (the college sheet has none).
  const preview = await prepareBusTrips(transport, { seats: "", days: [1, 2, 3, 4, 5, 6, 7] }) as BusTripPreview;
  assert.equal(preview.seats, null);
  const p1 = preview.plan.find(p => p.code === codes[0])!, p2 = preview.plan.find(p => p.code === codes[1])!;
  assert.deepEqual([p1.ready, p1.stops, p1.driver, p1.newVehicle, p1.vehicle], [true, 4, "new", true, codes[0]]);
  assert.deepEqual([p2.ready, p2.driver], [true, "existing"]);
  assert.ok(p2.notes.some(n => n.includes("no time")), p2.notes.join(" "));
  assert.ok(preview.token);
  assert.equal((await owner.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND code=ANY($2)", [i, codes])).rowCount, 0);
  await assert.rejects(() => prepareBusTrips(transport, { seats: 40, days: [1, 2, 3, 4, 5, 6, 7] }, "1.abc"), /Preview again/);
  await assert.rejects(() => prepareBusTrips(transport, { seats: 41, days: [1, 2, 3, 4, 5, 6, 7] }, preview.token), /preview expired or the bus list changed/);

  await assert.rejects(() => prepareBusTrips(admin, { seats: 40, days: [1, 2, 3, 4, 5, 6, 7] }, preview.token), /preview expired/, "a preview is the previewer's own");
  const done = await prepareBusTrips(transport, { seats: "", days: [1, 2, 3, 4, 5, 6, 7] }, preview.token) as BusTripResult;
  assert.ok(done.buses >= 2);
  assert.ok(done.drivers >= 1 && done.reused >= 1);
  const { rows: made } = await owner.query<{ code: string; route_id: string; driver_id: string | null; stops: number; placed: number; schedules: number;
    seats: number; published: number; linked: number }>(`
    SELECT b.code,b.route_id,b.driver_id,
      (SELECT count(*)::int FROM transport_route_stop x WHERE x.institution_id=b.institution_id AND x.route_id=b.route_id AND x.revision=1) AS stops,
      (SELECT count(*)::int FROM transport_route_stop x WHERE x.institution_id=b.institution_id AND x.route_id=b.route_id AND x.lat IS NOT NULL) AS placed,
      (SELECT count(*)::int FROM transport_schedule x WHERE x.institution_id=b.institution_id AND x.route_id=b.route_id AND x.active) AS schedules,
      (SELECT v.seat_capacity FROM transport_schedule x JOIN transport_vehicle v ON (v.institution_id,v.id)=(x.institution_id,x.vehicle_id)
        WHERE x.institution_id=b.institution_id AND x.route_id=b.route_id LIMIT 1) AS seats,
      (SELECT published_revision FROM transport_route r WHERE (r.institution_id,r.id)=(b.institution_id,b.route_id)) AS published,
      (SELECT count(*)::int FROM transport_bus_stop s WHERE (s.institution_id,s.bus_id)=(b.institution_id,b.id) AND s.route_stop_id IS NOT NULL) AS linked
    FROM transport_bus b WHERE b.institution_id=$1 AND b.code=ANY($2) ORDER BY b.code`, [i, codes]);
  assert.deepEqual(made.map(m => [m.code, m.stops, m.placed, m.schedules, m.seats, m.published, m.linked]),
    [[codes[0], 4, 0, 7, null, 1, 4], [codes[1], 3, 0, 7, null, 1, 3]]);
  const firstBus = (await owner.query<{ id: string }>("SELECT id FROM transport_bus WHERE institution_id=$1 AND code=$2", [i, codes[0]])).rows[0].id;
  await setBusDetails(transport, { bus: firstBus, plate: "", route: made[0].route_id, seats: "40" });
  assert.deepEqual((await owner.query(`SELECT v.seat_capacity,v.permitted_capacity FROM transport_schedule x JOIN transport_vehicle v
    ON (v.institution_id,v.id)=(x.institution_id,x.vehicle_id) WHERE x.institution_id=$1 AND x.route_id=$2 LIMIT 1`, [i, made[0].route_id])).rows[0],
    { seat_capacity: 40, permitted_capacity: 40 }, "the office adds the seats later");
  assert.equal(made[1].driver_id, known.account, "the driver with the same phone is reused");
  const driver = made[0].driver_id!;
  assert.ok(driver && driver !== known.account);
  assert.equal((await owner.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver' AND ended_at IS NULL", [i, driver])).rowCount, 1);
  assert.deepEqual((await owner.query("SELECT stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2 AND route_id=$3", [i, student, made[0].route_id])).rowCount, 1,
    "the linked student rides the route from their own stop");
  // Offsets from the first stop's time; the stop with no time takes the one before.
  const { rows: offsets } = await owner.query<{ offset: number }>(`SELECT arrival_offset_min AS offset FROM transport_route_stop
    WHERE institution_id=$1 AND route_id=$2 AND revision=1 ORDER BY stop_order`, [i, made[1].route_id]);
  assert.deepEqual(offsets.map(o => o.offset), [0, 0, 20]);

  // Doing it again changes nothing for these buses.
  const again = await prepareBusTrips(transport, { seats: 40, days: [1] }) as BusTripPreview;
  assert.equal(again.plan.some(p => codes.includes(p.code)), false);

  // The week's trips: every service day, with the bus list's driver until a bus phone is set up.
  await changeTransportTrip(transport, { operation: "create-week-trips" });
  const { rows: trips } = await owner.query<{ route_id: string; n: number; drivers: string[] }>(`SELECT route_id,count(*)::int AS n,array_agg(DISTINCT driver_id) AS drivers
    FROM transport_trip WHERE institution_id=$1 AND route_id=ANY($2::uuid[]) GROUP BY route_id`, [i, made.map(m => m.route_id)]);
  assert.equal(trips.length, 2);
  for (const t of trips) {
    assert.ok(t.n >= 6, `a week of trips for ${t.route_id}`);
    assert.deepEqual(t.drivers, [t.route_id === made[0].route_id ? driver : known.account]);
  }

  // The bus phone, then today's trip on bus 1 with no stop placed.
  const vehicle = (await owner.query<{ vehicle_id: string }>("SELECT vehicle_id FROM transport_schedule WHERE institution_id=$1 AND route_id=$2 LIMIT 1", [i, made[0].route_id])).rows[0].vehicle_id;
  const phone = (await enrollDriverPhone(await configureDriverPhone(transport, { operation: "bind-driver-phone", vehicle, driver, primaryPin: "4821" })))!;
  const session = (await unlockDriverPhone(phone, "4821"))!;
  const today = await driverToday(phone, session);
  assert.ok(today?.trip, "today's trip shows on the bus phone");
  const trip = today.trip!.id;
  await applyDriverCommand(phone, session, { id: randomUUID(), trip, operation: "check", results: Object.fromEntries(checklist.map(x => [x, true])) });
  await applyDriverCommand(phone, session, { id: randomUUID(), trip, operation: "start" });
  const running = (await driverToday(phone, session))!.trip!;
  assert.deepEqual(running.stops.map(s => [s.label, s.passed, s.placed]), [["First Gate", false, false], ["Second Cross", false, false],
    ["Third Circle", false, false], ["Fourth Main", false, false]]);
  assert.ok(running.stops.every(s => /^[0-9a-f-]{36}$/.test(s.id)));
  assert.doesNotMatch(JSON.stringify(running), /latitude/);

  // "Reached stop": no fresh fix, so no place; then a fresh, close fix places the next stop (unconfirmed).
  assert.deepEqual(await driverReachedStop(phone, session, { stopId: running.stops[0].id }), { result: "recorded", placed: false });
  assert.equal(await acceptDriverPhonePosition(phone, session, { observedAt: new Date().toISOString(), lat: 12.311111, lon: 76.644444, accuracy: 15 }), "accepted");
  assert.deepEqual(await driverReachedStop(phone, session, { stopId: running.stops[1].id }), { result: "recorded", placed: true });
  assert.equal((await driverReachedStop(phone, session, { stopId: running.stops[0].id })).result, "already");
  assert.equal((await driverReachedStop(phone, session, { stopId: randomUUID() })).result, "not-on-trip");
  assert.equal((await driverReachedStop(phone, session, { stopId: "nope" })).result, "not-on-trip");
  await assert.rejects(() => driverReachedStop(phone, "A".repeat(43), { stopId: running.stops[2].id }));
  const { rows: [second] } = await owner.query<{ lat: string; lon: string; placed_by: string; confirmed: boolean }>(`SELECT lat,lon,placed_by,confirmed
    FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 AND stop_id=$3 AND revision=1`, [i, made[0].route_id, running.stops[1].id]);
  assert.deepEqual([Number(second.lat), Number(second.lon), second.placed_by, second.confirmed], [12.311111, 76.644444, "driver", false]);
  const progressed = (await driverToday(phone, session))!.trip!;
  assert.deepEqual(progressed.stops.map(s => [s.passed, s.arrived, s.placed]), [[true, true, false], [true, true, true], [false, false, false], [false, false, false]]);

  // Riders and parents: progress from arrivals, live times after, no crash with stops that have no position.
  const mine = (await myBus(studentScope))!;
  assert.equal(mine.live?.trip, trip);
  assert.deepEqual(mine.live?.stops.map(s => s.passed), [true, true, false, false]);
  assert.ok(mine.live?.stops[2].expected, "a later stop has a live time");
  const timeline = (await studentTimeline(studentScope))!;
  assert.equal(timeline?.trip, trip, "the linked student rides the trip");
  assert.deepEqual(timeline.timeline.map(s => s.passed), [true, true, false, false]);
  assert.ok(timeline.position, "the bus is drawn even though most stops have no place");
  assert.equal(timeline.next?.name, "Third Circle");

  // A teacher at their stop saves its place: exact enough, once, a few times a day.
  await assert.rejects(() => saveMyStopPlace(teacher, { lat: 12.3, lon: 76.6, accuracy: 100 }), /not exact enough/);
  await assert.rejects(() => saveMyStopPlace(admin, { lat: 12.3, lon: 76.6, accuracy: 10 }));
  assert.equal(await saveMyStopPlace(teacher, { lat: 12.322222, lon: 76.655555, accuracy: 25 }), true);
  await assert.rejects(() => saveMyStopPlace(teacher, { lat: 12.3, lon: 76.6, accuracy: 10 }), /already has a place/);
  const teacherBus = (await myBus(teacher))!;
  assert.equal(teacherBus.bus.stops.find(s => s.id === teacherBus.stop)?.placed, true);
  await owner.query("INSERT INTO transport_stop_place_tap(institution_id,account_id,route_id,stop_id) VALUES($1,$2,$3,$4),($1,$2,$3,$4)",
    [i, teacher.account, made[0].route_id, running.stops[2].id]);
  await assert.rejects(() => saveMyStopPlace(teacher, { lat: 12.3, lon: 76.6, accuracy: 10 }), /3 times a day/);

  // The office sees what to place and check, and fixes pins; the change reaches the running trip at once.
  const places = (await officeStopPlaces(admin))!.find(r => r.route === made[0].route_id)!;
  assert.deepEqual([places.unplaced, places.unchecked], [2, 2]);
  assert.deepEqual(places.stops.map(s => s.placedBy), [null, "driver", "rider", null]);
  assert.equal((await officeBusList(transport))!.unchecked >= 2, true);
  assert.equal(await officeStopPlaces(studentScope), null);
  await assert.rejects(() => placeRouteStop(studentScope, { operation: "confirm", route: made[0].route_id, stop: running.stops[1].id }));
  await placeRouteStop(admin, { operation: "confirm", route: made[0].route_id, stop: running.stops[1].id });
  await placeRouteStop(transport, { operation: "place", route: made[0].route_id, stop: running.stops[0].id, lat: 12.300001, lon: 76.633333 });
  await placeRouteStop(admin, { operation: "clear", route: made[0].route_id, stop: running.stops[2].id });
  await assert.rejects(() => placeRouteStop(admin, { operation: "confirm", route: made[0].route_id, stop: running.stops[2].id }), /changed/);
  const after = (await officeStopPlaces(transport))!.find(r => r.route === made[0].route_id)!;
  assert.deepEqual(after.stops.map(s => [s.placedBy, s.confirmed, s.lat === null]),
    [["office", true, false], ["driver", true, false], [null, true, true], [null, true, true]]);
  assert.deepEqual([after.unplaced, after.unchecked], [2, 0]);
  const withPins = (await studentTimeline(studentScope))!;
  assert.deepEqual(withPins.timeline.map(s => s.lat === null), [false, false, true, true]);

  // The office puts stops in road order: not while the trip runs; then the stop and the bus list move, times stay in order.
  const route = made[0].route_id;
  await assert.rejects(() => placeRouteStop(admin, { operation: "move", route, stop: running.stops[2].id, direction: "up" }), /running/);
  await owner.query("UPDATE transport_trip SET state='completed',ended_at=clock_timestamp() WHERE institution_id=$1 AND route_id=$2 AND state='active'", [i, route]);
  await assert.rejects(() => placeRouteStop(studentScope, { operation: "move", route, stop: running.stops[2].id, direction: "up" }));
  await assert.rejects(() => placeRouteStop(admin, { operation: "move", route, stop: running.stops[0].id, direction: "up" }), /first stop/);
  const before = (await owner.query<{ stop_id: string; arrival_offset_min: number }>(`SELECT stop_id,arrival_offset_min FROM transport_route_stop x
    JOIN transport_route r ON (r.institution_id,r.id,r.published_revision)=(x.institution_id,x.route_id,x.revision) WHERE x.institution_id=$1 AND x.route_id=$2
    ORDER BY x.stop_order`, [i, route])).rows;
  await placeRouteStop(transport, { operation: "move", route, stop: running.stops[2].id, direction: "up" });
  const moved = (await owner.query<{ stop_id: string; arrival_offset_min: number }>(`SELECT stop_id,arrival_offset_min FROM transport_route_stop x
    JOIN transport_route r ON (r.institution_id,r.id,r.published_revision)=(x.institution_id,x.route_id,x.revision) WHERE x.institution_id=$1 AND x.route_id=$2
    ORDER BY x.stop_order`, [i, route])).rows;
  assert.deepEqual(moved.map(r => r.stop_id), [before[0]!.stop_id, before[2]!.stop_id, before[1]!.stop_id, before[3]!.stop_id]);
  assert.deepEqual(moved.map(r => r.arrival_offset_min), before.map(r => r.arrival_offset_min));
  const listed = (await owner.query<{ route_stop_id: string }>(`SELECT route_stop_id FROM transport_bus_stop WHERE institution_id=$1 AND route_id=$2
    AND stop_order IS NOT NULL ORDER BY stop_order`, [i, route])).rows.map(r => r.route_stop_id);
  assert.deepEqual(listed, moved.map(r => r.stop_id));

  // Evening trips back from college: same stops reversed, drop minutes from the morning gaps, places shared both ways.
  await assert.rejects(() => prepareReturnTrips(studentScope, { departure: "16:30", lead: 10, days: [1, 2, 3, 4, 5, 6] }));
  const back = await prepareReturnTrips(transport, { departure: "16:30", lead: 10, days: [1, 2, 3, 4, 5, 6] });
  assert.equal(back.buses >= 1, true);
  await assert.rejects(() => prepareReturnTrips(transport, { departure: "16:30", lead: 10, days: [1] }), /already/);
  const { rows: [bus] } = await owner.query<{ return_route_id: string; code: string }>("SELECT return_route_id,code FROM transport_bus WHERE institution_id=$1 AND route_id=$2", [i, route]);
  const { rows: [outbound] } = await owner.query<{ direction: string; code: string }>("SELECT direction,code FROM transport_route WHERE institution_id=$1 AND id=$2", [i, bus.return_route_id]);
  assert.deepEqual([outbound.direction, outbound.code], ["outbound", bus.code]);
  const stopsOn = async (r: string) => (await owner.query<{ stop_id: string; label: string; arrival_offset_min: number; lat: string | null }>(`SELECT x.stop_id,x.label,
    x.arrival_offset_min,x.lat FROM transport_route_stop x JOIN transport_route r ON (r.institution_id,r.id,r.published_revision)=(x.institution_id,x.route_id,x.revision)
    WHERE x.institution_id=$1 AND x.route_id=$2 ORDER BY x.stop_order`, [i, r])).rows;
  const morning = await stopsOn(route), evening = await stopsOn(bus.return_route_id);
  assert.deepEqual(evening.map(x => x.label), morning.map(x => x.label).reverse());
  const lastOffset = Math.max(...morning.map(x => x.arrival_offset_min));
  assert.deepEqual(evening.map(x => x.arrival_offset_min), [...morning].reverse().map(x => 10 + lastOffset - x.arrival_offset_min));
  assert.deepEqual(evening.map(x => x.lat), [...morning].reverse().map(x => x.lat));
  const { rows: schedules } = await owner.query<{ departure: string }>("SELECT to_char(departure,'HH24:MI') AS departure FROM transport_schedule WHERE institution_id=$1 AND route_id=$2", [i, bus.return_route_id]);
  assert.deepEqual([schedules.length, schedules[0]!.departure], [6, "16:30"]);
  // A pin saved on the morning stop reaches its evening stop, and the other way round.
  await placeRouteStop(transport, { operation: "place", route, stop: morning[3]!.stop_id, lat: 12.311111, lon: 76.622222 });
  assert.equal(Number((await stopsOn(bus.return_route_id))[0]!.lat), 12.311111);
  await placeRouteStop(admin, { operation: "clear", route, stop: morning[3]!.stop_id });
  assert.equal((await stopsOn(bus.return_route_id))[0]!.lat, null);
  // Moving a morning stop moves its evening stop the other way.
  await placeRouteStop(transport, { operation: "move", route, stop: morning[1]!.stop_id, direction: "down" });
  const m2 = await stopsOn(route), e2 = await stopsOn(bus.return_route_id);
  assert.deepEqual(e2.map(x => x.label), m2.map(x => x.label).reverse());
  assert.deepEqual(e2.map(x => x.arrival_offset_min), evening.map(x => x.arrival_offset_min));
  // Which trip riders see: a running trip decides, otherwise evening from noon India time.
  const noon = new Date("2026-12-15T06:30:00Z"), morningTime = new Date("2026-12-15T02:00:00Z");
  assert.equal(await eveningShown(db, i, route, bus.return_route_id, noon), true);
  assert.equal(await eveningShown(db, i, route, bus.return_route_id, morningTime), false);
  assert.equal(await eveningShown(db, i, route, null, noon), false);

  // A stop listed twice is joined into its neighbour: riders move, the bus list and both trips show one stop, a saved place
  // goes to the stop that stays. Stops with different pickup times are refused; only the office can join.
  const [keep, drop] = [m2[2]!.stop_id, m2[3]!.stop_id];
  await assert.rejects(() => placeRouteStop(transport, { operation: "join", route, stop: drop, into: keep }), /different pickup times/);
  await owner.query(`UPDATE transport_bus_stop SET pickup_time=(SELECT pickup_time FROM transport_bus_stop WHERE institution_id=$1 AND route_id=$2 AND route_stop_id=$3
    AND stop_order IS NOT NULL) WHERE institution_id=$1 AND route_id=$2 AND route_stop_id=$4 AND stop_order IS NOT NULL`, [i, route, keep, drop]);
  await assert.rejects(() => placeRouteStop(studentScope, { operation: "join", route, stop: drop, into: keep }));
  await placeRouteStop(transport, { operation: "place", route, stop: drop, lat: 12.322222, lon: 76.633333 });
  const busStopOf = async (routeStop: string) => (await owner.query<{ id: string; stop_order: number | null }>(`SELECT id,stop_order FROM transport_bus_stop
    WHERE institution_id=$1 AND route_id=$2 AND route_stop_id=$3`, [i, route, routeStop])).rows[0]!;
  const [keptStop, droppedStop] = [await busStopOf(keep), await busStopOf(drop)];
  await placeRouteStop(transport, { operation: "join", route, stop: drop, into: keep });
  const m3 = await stopsOn(route), e3 = await stopsOn(bus.return_route_id);
  assert.deepEqual(m3.map(x => x.stop_id), m2.slice(0, 3).map(x => x.stop_id));
  assert.deepEqual(e3.map(x => x.label), m3.map(x => x.label).reverse());
  assert.equal(Number(m3[2]!.lat), 12.322222);
  assert.equal(Number(e3[0]!.lat), 12.322222);
  assert.equal((await busStopOf(drop)).stop_order, null);
  const { rows: moved4 } = await owner.query<{ stop_id: string }>("SELECT stop_id FROM transport_bus_rider WHERE institution_id=$1 AND name=$2", [i, `Rider Four ${tag}`]);
  assert.deepEqual(moved4.map(r => r.stop_id), [keptStop.id]);
  assert.notEqual(droppedStop.id, keptStop.id);
  assert.equal((await owner.query("SELECT 1 FROM transport_stop_mirror WHERE institution_id=$1 AND route_id=$2 AND stop_id=$3", [i, route, drop])).rowCount, 0);
  await assert.rejects(() => placeRouteStop(transport, { operation: "join", route, stop: drop, into: keep }));

  // The evening trip back from college has the same riders as the morning: the student's own choice at the mirrored stop,
  // the bus-list teacher for alerts, and both counted on the driver's stops (db/999_zzzzzzzzzzzzzzzz_evening_riders.sql).
  await changeTransportTrip(transport, { operation: "create-week-trips" });
  let { rows: [eveningTrip] } = await owner.query<{ id: string }>(`SELECT id FROM transport_trip WHERE institution_id=$1 AND route_id=$2 AND state='scheduled'
    AND service_on=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date LIMIT 1`, [i, bus.return_route_id]);
  if (!eveningTrip) eveningTrip = (await owner.query<{ id: string }>(`UPDATE transport_trip SET service_on=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date,
    scheduled_departure_at=clock_timestamp()+interval '20 minutes' WHERE id=(SELECT id FROM transport_trip WHERE institution_id=$1 AND route_id=$2
    AND state='scheduled' ORDER BY service_on LIMIT 1) RETURNING id`, [i, bus.return_route_id])).rows[0]!;
  assert.ok(eveningTrip, "the office's week of trips includes the trip back");
  // The morning trip was ended directly above; ending it on the phone also lets its riders go (closeTransportTrip).
  await owner.query("UPDATE transport_trip_rider SET released_at=clock_timestamp() WHERE institution_id=$1 AND trip_id=$2 AND released_at IS NULL", [i, trip]);
  const homeward = (await driverToday(phone, session))!.trip!;
  assert.equal(homeward.id, eveningTrip.id, "after the morning trip the bus phone shows the trip back");
  await applyDriverCommand(phone, session, { id: randomUUID(), trip: homeward.id, operation: "check", results: Object.fromEntries(checklist.map(x => [x, true])) });
  await applyDriverCommand(phone, session, { id: randomUUID(), trip: homeward.id, operation: "start" });
  const e4 = await stopsOn(bus.return_route_id);
  const choice = (await owner.query<{ stop_id: string }>("SELECT stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2", [i, student])).rows[0]!;
  const mirrored = (await owner.query<{ mirror_stop_id: string }>(`SELECT mirror_stop_id FROM transport_stop_mirror WHERE institution_id=$1 AND route_id=$2
    AND stop_id=$3`, [i, route, choice.stop_id])).rows[0]!.mirror_stop_id;
  assert.deepEqual((await owner.query("SELECT route_id,stop_id FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2 AND student_id=$3",
    [i, homeward.id, student])).rows, [{ route_id: bus.return_route_id, stop_id: mirrored }], "the student rides home from their own stop");
  const riders = await tripRiders(db, i, homeward.id);
  assert.deepEqual([...new Set(riders.filter(r => r.account === student).map(r => r.routeStop))], [mirrored], "the student gets the trip back's alerts");
  const teacherRow = riders.find(r => r.account === teacher.account);
  assert.ok(teacherRow && e4.some(x => x.stop_id === teacherRow.routeStop), "the bus-list teacher gets alerts at their evening stop");
  const onPhone = (await driverToday(phone, session))!.trip!;
  const { rows: [{ listed: onList }] } = await owner.query<{ listed: number }>(`SELECT count(*)::int AS listed FROM transport_bus_rider br
    JOIN transport_bus_stop st ON (st.institution_id,st.id)=(br.institution_id,br.stop_id) WHERE br.institution_id=$1 AND br.bus_id=$2 AND br.active
    AND st.stop_order IS NOT NULL AND st.route_stop_id IS NOT NULL`, [i, bus1]);
  assert.ok(onList >= 2);
  assert.equal(onPhone.stops.reduce((n, x) => n + x.riders, 0), onList, "the driver counts every bus-list rider on the trip back, the student once");
  assert.equal(onPhone.stops.find(x => x.id === mirrored)!.riders >= 1, true);
  assert.equal((await myBus(studentScope))!.liveTrip, homeward.id, "the student's bus page follows the running trip back");
  await owner.query("UPDATE transport_trip SET state='completed',ended_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [i, homeward.id]);
});
