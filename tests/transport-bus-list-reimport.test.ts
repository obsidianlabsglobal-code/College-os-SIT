// covers: TO-001, TR-003, TR-006
// Importing the bus sheet again over a bus in service, against PostgreSQL: a recorded bus fee never stops it and is never lost,
// a rider whose stop left the list is told once and named to the office, a stop only written differently keeps its riders, one
// service never gets two trips on a day, and changes at the same moment wait in one order. Every name is invented.
import "../scripts/environment";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { notifications } from "../lib/automation";
import { db } from "../lib/db";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { changeMyBus, importBusSheet, myBus, myStopRemoved, placeRouteStop, prepareBusTrips, prepareReturnTrips, saveMyStopPlace, type BusImportPreview, type BusImportResult,
  type BusTripPreview } from "../lib/transport/bus-list";
import { retireService } from "../lib/transport/retire-service";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { changeTransportOversight, transportOversight } from "../lib/transport/oversight";
import { routeSetupStatus } from "../lib/transport/route-setup-store";
import { changeTransportTrip } from "../lib/transport/trips";
import { clearBusListFixture, grantFakeTransportOffice } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = f.institution, tag = randomUUID().slice(0, 6), codes = ["A", "B", "C", "D", "E"].map(x => `Y${tag}${x}`), everyDay = [1, 2, 3, 4, 5, 6, 7];
const liveBefore = process.env.NEXUS_TRANSPORT_LIVE_ENABLED, people = ["student", "outsider", "faculty"] as const;
let office: Awaited<ReturnType<typeof grantFakeTransportOffice>>, T: Scope;
const as = {} as Record<(typeof people)[number], Scope>;
let choices: { student_id: string; route_id: string; stop_id: string }[] = [], buses: string[] = [], fees: unknown[] = [];
const rows = async <R extends object>(sql: string, args: unknown[] = []) => (await owner.query<R>(sql, args)).rows;
const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (n: number) => new Date(`${day(n)}T00:00:00Z`).getUTCDay() || 7;

type Row = [rider: string, stop: string, time: string];
const base: Row[] = [["One", "First Gate", "7:30 AM"], ["Two", "Lake Road", "7:40 AM"], ["Three", "Old Market", "7:50 AM"], ["Four", "College", "8:10 AM"]];
const head = "route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime";
async function save(sheet: Record<string, Row[]>) {
  const text = [head, ...Object.entries(sheet).flatMap(([code, list]) => list.map(([who, stop, time], n) =>
    `${code}\tFictional ${code}\t\t\t\t\t${n + 1}\t${Object.values(personas).some(p => p[0] === who) ? who : `${who} ${code}`}\t${stop}\t1st year\t${time}`))].join("\n");
  const preview = await importBusSheet(T, text) as BusImportPreview;
  assert.ok(preview.token, preview.problems.join(" "));
  return await importBusSheet(T, text, preview.token) as BusImportResult;
}
const busOf = async (code: string) => (await rows<{ id: string; m: string; e: string }>("SELECT id,route_id AS m,return_route_id AS e FROM transport_bus WHERE institution_id=$1 AND code=$2", [i, code]))[0]!;
const listStop = async (code: string, label: string) => (await rows<{ id: string; route: string }>(`SELECT id,route_stop_id AS route FROM transport_bus_stop
  WHERE institution_id=$1 AND bus_id=(SELECT id FROM transport_bus WHERE institution_id=$1 AND code=$2) AND label=$3 AND stop_order IS NOT NULL`, [i, code, label]))[0]!;
const choose = async (who: Scope, code: string, label: string) => changeMyBus(who, { bus: (await busOf(code)).id, stop: (await listStop(code, label)).id });
const choiceOf = async (who: Scope) => (await rows<{ label: string }>(`SELECT x.label FROM transport_choice c JOIN transport_route r ON (r.institution_id,r.id)=(c.institution_id,c.route_id)
  JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision,x.stop_id)=(r.institution_id,r.id,r.published_revision,c.stop_id) WHERE c.institution_id=$1 AND c.student_id=$2`, [i, who.account]))[0]?.label;
const alerts = async (who: Scope) => (await notifications(who)).filter(n => n.kind === "bus" && n.title.includes(tag)).map(n => n.title);
const tripsOf = (route: string) => rows<{ day: string; at: string; state: string }>(`SELECT service_on::text AS day,to_char(scheduled_departure_at AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS at,state
  FROM transport_trip WHERE institution_id=$1 AND route_id=$2 ORDER BY 1,2`, [i, route]);
const serviceOn = async (route: string, n: number, departure?: string) => (await rows<{ id: string; vehicle: string }>(`SELECT id,vehicle_id AS vehicle FROM transport_schedule
  WHERE institution_id=$1 AND route_id=$2 AND weekday=$3 AND active AND ($4::time IS NULL OR departure=$4::time) ORDER BY departure`, [i, route, weekday(n), departure ?? null]))[0]!;
const create = async (route: string, n: number, departure?: string) => String(await changeTransportTrip(T, { operation: "create-trip", schedule: (await serviceOn(route, n, departure)).id, day: day(n), mode: "simulated" }));
async function ready(sheet: Record<string, Row[]>) {
  await save(sheet);
  const preview = await prepareBusTrips(T, { seats: 40, days: everyDay }) as BusTripPreview;
  await prepareBusTrips(T, { seats: 40, days: everyDay }, preview.token);
  await prepareReturnTrips(T, { departure: "16:30", lead: 10, days: everyDay });
}

before(async () => {
  office = await grantFakeTransportOffice(owner);
  T = { institution: i, account: office.account, role: "transport" };
  for (const p of people) as[p] = { institution: i, account: (await rows<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(p)]))[0]!.id, role: personas[p][2] as Scope["role"] };
  const ids = people.map(p => as[p].account);
  choices = await rows("SELECT student_id,route_id,stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=ANY($2)", [i, ids]);
  fees = await rows("SELECT * FROM transport_fee_status WHERE institution_id=$1 AND student_id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM transport_fee_status WHERE institution_id=$1 AND student_id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM transport_choice WHERE institution_id=$1 AND student_id=ANY($2)", [i, ids]);
  buses = (await rows<{ id: string }>("UPDATE transport_bus_rider SET active=false WHERE institution_id=$1 AND account_id=ANY($2) AND active RETURNING id", [i, ids])).map(r => r.id);
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "true";
});
after(async () => {
  try {
    if (liveBefore === undefined) delete process.env.NEXUS_TRANSPORT_LIVE_ENABLED; else process.env.NEXUS_TRANSPORT_LIVE_ENABLED = liveBefore;
    const ids = people.map(p => as[p].account);
    await owner.query("DELETE FROM notification WHERE institution_id=$1 AND kind='bus' AND title LIKE $2", [i, `%${tag}%`]);
    await owner.query("DELETE FROM transport_bus_change WHERE institution_id=$1 AND (to_bus IN (SELECT id FROM transport_bus WHERE code=ANY($2)) OR from_bus IN (SELECT id FROM transport_bus WHERE code=ANY($2)))", [i, codes]);
    await owner.query("DELETE FROM transport_stop_place_tap WHERE institution_id=$1 AND route_id IN (SELECT id FROM transport_route WHERE code=ANY($2))", [i, codes]);
    await owner.query("DELETE FROM transport_fee_status WHERE institution_id=$1 AND student_id=ANY($2)", [i, ids]);
    await clearBusListFixture(owner, codes);
    for (const c of choices) await owner.query("INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", [i, c.student_id, c.route_id, c.stop_id]);
    for (const r of fees) await owner.query("INSERT INTO transport_fee_status SELECT * FROM jsonb_populate_record(NULL::transport_fee_status,$1::jsonb)", [JSON.stringify(r)]);
    await owner.query("UPDATE transport_bus_rider SET active=true WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, buses]);
    if (office.granted) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'", [i, office.account]);
  } finally { await Promise.all([db.end(), owner.end()]); }
});

test("a stop with a fee-paying rider leaves the sheet: the import works, the fee stays, the rider is told once and My bus says so until they choose", async () => {
  const [A] = codes as [string], { student, faculty } = as;
  await ready({ [A]: base });
  await choose(student, A, "Old Market");
  await choose(faculty, A, "Old Market");
  await changeTransportOversight(T, { operation: "fee-status", student: student.account, status: "paid" });
  assert.equal(await choiceOf(student), "Old Market");
  const short = base.filter(r => r[1] !== "Old Market");

  const result = await save({ [A]: short });
  assert.equal(result.routes, 1);
  assert.deepEqual(result.removed?.map(r => [r.name, r.bus, r.stop]).sort(), [["Asha Sen", A, "Old Market"], ["Riya Rao", A, "Old Market"]], "the office sees who, on which bus and which stop");
  const fee = async () => (await transportOversight(T)).fees.find(x => x.id === student.account);
  assert.deepEqual([(await fee())?.status, (await fee())?.route], ["paid", null], "the fee record is kept and still listed while the student has no stop");
  await changeTransportOversight(T, { operation: "fee-status", student: student.account, status: "exempt" });
  assert.equal((await fee())?.status, "exempt", "and the office can still correct it");
  for (const who of [student, faculty]) {
    assert.deepEqual(await alerts(who), [`Your stop was removed from the bus list · Old Market (${A}). Choose another stop in My bus.`]);
    const mine = await myBus(who);
    assert.deepEqual([mine?.stop, mine?.removed, await myStopRemoved(who)], [null, true, true]);
  }
  assert.deepEqual([await myStopRemoved(T), await alerts(as.outsider), await myStopRemoved(as.outsider), await myStopRemoved({ ...student, institution: f.otherInstitution })], [false, [], false, false]);

  // The same sheet, and a later one, tell nobody again; the line stays until a stop is chosen.
  assert.equal((await save({ [A]: short })).removed, undefined);
  assert.equal((await save({ [A]: [...short.slice(0, 2), ["Nine", "Temple Street", "7:55 AM"], short[2]!] })).removed, undefined);
  assert.deepEqual([(await alerts(student)).length, (await myBus(student))?.removed], [1, true]);
  await choose(student, A, "Temple Street");
  assert.deepEqual([(await myBus(student))?.removed, await choiceOf(student), (await fee())?.status], [false, "Temple Street", "exempt"]);
  assert.equal((await myBus(faculty))?.removed, true);
});

test("a sheet rider who is dropped with their stop is told too, and one the sheet moves to another stop or bus just moves", async () => {
  const [A, B] = codes as [string, string], { outsider } = as;
  const listed = (stop: string, time: string): Row => [personas.outsider[0], stop, time];
  const second: Row[] = [["One", "South Gate", "7:20 AM"], ["Two", "River Bend", "7:35 AM"], ["Three", "College", "8:05 AM"]];
  await ready({ [A]: base, [B]: [...second.slice(0, 2), listed("Hill View", "7:45 AM"), second[2]!] });
  assert.deepEqual([(await myBus(outsider))?.bus.code, await choiceOf(outsider)], [B, "Hill View"]);
  // Their stop leaves and the sheet lists them at another one: no alert, the choice follows.
  assert.equal((await save({ [B]: [second[0]!, listed("River Bend", "7:35 AM"), second[2]!] })).removed, undefined);
  assert.deepEqual([await choiceOf(outsider), (await myBus(outsider))?.removed, await alerts(outsider)], ["River Bend", false, []]);
  // Moved to another bus in the same sheet: linked there at once.
  assert.equal((await save({ [A]: [...base, listed("Lake Road", "7:40 AM")], [B]: second })).linked, 1);
  assert.deepEqual([(await myBus(outsider))?.bus.code, await choiceOf(outsider)], [A, "Lake Road"]);
  // The person and the stop both leave the sheet.
  const { removed } = await save({ [A]: base.filter(r => r[1] !== "Lake Road") });
  assert.deepEqual(removed?.map(r => [r.name, r.stop]), [["Neel Das", "Lake Road"]]);
  assert.deepEqual([await myBus(outsider), await myStopRemoved(outsider), (await alerts(outsider)).length], [null, true, 1]);
  await choose(outsider, B, "South Gate");
  assert.equal(await myStopRemoved(outsider), false);
});

test("a stop the sheet only writes differently, or moves in the order, keeps its riders, their choice and its place", async () => {
  const [, B] = codes as [string, string], { outsider } = as;
  await save({ [B]: [["One", "South Gate", "7:20 AM"], ["Two", "River Bend", "7:35 AM"], ["Three", "Paper Mill Circle", "7:45 AM"], ["Four", "College", "8:05 AM"]] });
  await choose(outsider, B, "Paper Mill Circle");
  const stop = await listStop(B, "Paper Mill Circle"), { m } = await busOf(B);
  await placeRouteStop(T, { operation: "place", route: m, stop: stop.route, lat: 12.3, lon: 76.61 });
  // Spelt differently and at another minute; then with a word added; then earlier in the order.
  for (const [label, order] of [["Pepper Mill Circle", ["South Gate 7:20", "River Bend 7:35", "Pepper Mill Circle 7:47", "College 8:05"]],
    ["Pepper Mill Circle Temple", ["South Gate 7:20", "River Bend 7:35", "Pepper Mill Circle Temple 7:47", "College 8:05"]],
    ["Pepper Mill Circle Temple", ["South Gate 7:20", "Pepper Mill Circle Temple 7:30", "River Bend 7:40", "College 8:05"]]] as const) {
    const result = await save({ [B]: order.map((x, n) => [`Rider${n}`, x.slice(0, -5), `${x.slice(-4)} AM`] as Row) });
    assert.equal(result.removed, undefined);
    assert.deepEqual(await listStop(B, label), stop, `${label} is the same stop`);
    assert.deepEqual([await choiceOf(outsider), (await myBus(outsider))?.stop, (await myBus(outsider))?.removed], [label, stop.id, false]);
  }
  assert.deepEqual((await rows("SELECT x.lat::float AS lat FROM transport_route_stop x JOIN transport_route r ON (r.id,r.published_revision)=(x.route_id,x.revision) WHERE x.stop_id=$1", [stop.route])), [{ lat: 12.3 }]);
  // The office is told what was read as a new name. Another name at the same place and minute is another stop: its rider is asked.
  const next = (label: string) => save({ [B]: [["One", "South Gate", "7:20 AM"], ["Two", label, "7:30 AM"], ["Three", "River Bend", "7:40 AM"], ["Four", "College", "8:05 AM"]] });
  assert.deepEqual((await next("Pepper Mill Temple")).renamed, [{ bus: B, from: "Pepper Mill Circle Temple", to: "Pepper Mill Temple" }]);
  const other = await next("Clock Tower");
  assert.deepEqual([other.renamed, other.removed?.map(r => [r.name, r.stop])], [undefined, [["Neel Das", "Pepper Mill Temple"]]]);
});

test("a cancelled or finished day never comes back after a new time, by the sheet or by hand; two departures a day both run", async () => {
  const [, , C] = codes as [string, string, string];
  await ready({ [C]: base });
  const { m } = await busOf(C), first = (await rows<{ id: string }>("SELECT x.stop_id AS id FROM transport_route_stop x WHERE route_id=$1 AND stop_order=1", [m]))[0]!.id;
  await changeTransportTrip(T, { operation: "create-week-trips" });
  const tripOn = async (n: number) => (await rows<{ id: string }>("SELECT id FROM transport_trip WHERE route_id=$1 AND service_on=$2", [m, day(n)]))[0]!.id;
  // Day 2 ran. Day 3 was cancelled with a notice at the first stop, so it cannot move to a list without that stop.
  const ran = await tripOn(2), cancelled = await tripOn(3);
  await owner.query("UPDATE transport_trip SET mode='simulated' WHERE id=$1", [ran]);
  await changeTransportTrip(T, { operation: "start-trip", trip: ran });
  await changeTransportTrip(T, { operation: "complete-trip", trip: ran });
  await owner.query(`WITH entry AS (INSERT INTO case_record(institution_id,kind,subject_id,opened_by,title,body) VALUES($1,'transport_incident',$2,$2,'Fictional','Fictional') RETURNING id)
    INSERT INTO transport_disruption(institution_id,trip_id,route_id,revision,stop_id,case_id,kind,created_by) SELECT $1,$3,$4,1,$5,id,'trip_cancelled',$2 FROM entry`, [i, office.account, cancelled, m, first]);
  await changeTransportTrip(T, { operation: "cancel-trip", trip: cancelled });
  await save({ [C]: [["Zero", "New Start", "7:20 AM"], ...base.slice(1)] });
  assert.equal((await rows("SELECT 1 FROM transport_schedule WHERE route_id=$1 AND active AND departure<>'07:20'", [m])).length, 0);

  assert.equal(await changeTransportTrip(T, { operation: "create-week-trips" }), "0", "every coming day already has its trip");
  const once = async () => { const trips = (await tripsOf(m)).filter(t => t.day > day(0)); assert.equal(new Set(trips.map(t => t.day)).size, trips.length, "one trip a day"); return trips; };
  const after = await once();
  assert.deepEqual(after.filter(t => [day(2), day(3), day(4)].includes(t.day)).map(t => [t.at, t.state]), [["07:30", "completed"], ["07:30", "cancelled"], ["07:20", "scheduled"]]);
  for (const n of [2, 3]) await assert.rejects(() => create(m, n), /already exists for this service on that day/);
  const status = await routeSetupStatus(T);
  assert.equal(status?.coveredTrips, status?.expectedTrips, "the setup checklist counts the cancelled day as done");

  // By hand: the office retires day 3's and day 4's services and adds them a little later.
  for (const n of [3, 4]) {
    const old = await serviceOn(m, n);
    await retireService(T, { schedule: old.id });
    await changeTransportCatalog(T, { operation: "create-schedule", route: m, vehicle: old.vehicle, weekday: weekday(n), departure: "07:35" });
  }
  await changeTransportTrip(T, { operation: "create-week-trips" });
  assert.deepEqual((await once()).filter(t => [day(3), day(4)].includes(t.day)).map(t => [t.at, t.state]), [["07:30", "cancelled"], ["07:35", "scheduled"]],
    "the cancelled day stays cancelled, and the trip still to come leaves at the new time");

  // A second departure on the finished day and the cancelled day is another service, and runs.
  for (const n of [2, 3]) await changeTransportCatalog(T, { operation: "create-schedule", route: m, vehicle: (await serviceOn(m, n)).vehicle, weekday: weekday(n), departure: "09:30" });
  assert.equal(await changeTransportTrip(T, { operation: "create-week-trips" }), "2");
  assert.deepEqual((await tripsOf(m)).filter(t => [day(2), day(3)].includes(t.day)).map(t => [t.day, t.at, t.state]),
    [[day(2), "07:30", "completed"], [day(2), "09:30", "scheduled"], [day(3), "07:30", "cancelled"], [day(3), "09:30", "scheduled"]]);
  await assert.rejects(() => create(m, 2, "09:30"), /already exists/);
});

test("the database keeps the rule for the previous build too: its statements make no second trip after a stop join", async () => {
  const [, , , D] = codes as [string, string, string, string];
  await ready({ [D]: [base[0]!, ["Two", "Paper Mill", "7:40 AM"], ["Three", "Peper Mill", "7:40 AM"], base[3]!] });
  const { m } = await busOf(D), trip = await create(m, 1);
  await changeTransportTrip(T, { operation: "start-trip", trip });
  await changeTransportTrip(T, { operation: "complete-trip", trip });
  const [, keep, drop] = await rows<{ id: string }>("SELECT stop_id AS id FROM transport_route_stop WHERE route_id=$1 ORDER BY stop_order", [m]);
  await placeRouteStop(T, { operation: "join", route: m, stop: drop!.id, into: keep!.id });
  // As dc2fd23e writes them (lib/transport/trips.ts there): no check for a trip left on the service's old row.
  const insert = `INSERT INTO transport_trip(institution_id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,created_by)
    SELECT x.institution_id,x.id,x.route_id,x.revision,x.vehicle_id,d.day,(d.day+x.departure) AT TIME ZONE 'Asia/Kolkata','live',$2 FROM transport_schedule x
    CROSS JOIN LATERAL (SELECT ((clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date+n) AS day FROM generate_series(1,6) n) d
    WHERE x.institution_id=$1 AND x.route_id=$3 AND x.active AND x.weekday=EXTRACT(ISODOW FROM d.day) ON CONFLICT (institution_id,schedule_id,service_on) DO NOTHING RETURNING id`;
  assert.equal((await db.query(insert, [i, office.account, m])).rowCount, 5, "the five days without a trip, in one statement that does not fail");
  assert.equal((await db.query(insert, [i, office.account, m])).rowCount, 0);
  assert.deepEqual((await tripsOf(m)).map(t => t.day), [1, 2, 3, 4, 5, 6].map(day));
  // Its insert of a weekly service, which names no service, still works.
  const { rows: [x] } = await db.query<{ id: string; service_id: string }>(`INSERT INTO transport_schedule(institution_id,route_id,revision,vehicle_id,weekday,departure)
    SELECT institution_id,route_id,revision,vehicle_id,weekday,'18:00' FROM transport_schedule WHERE institution_id=$1 AND route_id=$2 AND active LIMIT 1 RETURNING id,service_id`, [i, m]);
  assert.equal(x!.service_id, x!.id);
  for (const s of [{ ...T, institution: f.otherInstitution }]) await assert.rejects(() => db.query("SELECT transport_take_over_trips($1,$2)", [s.institution, x!.id]), /no such weekly service/);
});

test("changes at the same moment wait in one order: bus, route, stop, rider", async () => {
  const [, , , , E] = codes as [string, string, string, string, string], { student } = as;
  await ready({ [E]: base });
  await choose(student, E, "Lake Road");
  const { id: bus, m } = await busOf(E), stop = await listStop(E, "Lake Road"), market = await listStop(E, "Old Market");
  /** With `held` locked by someone else, `change` waits, and meanwhile holds nothing that comes later in the order. */
  async function waitsBefore(held: [string, string[]], change: () => Promise<unknown>, later: [string, string[]]) {
    const c = await owner.connect();
    try {
      await c.query("BEGIN");
      await c.query(`${held[0]} FOR UPDATE`, held[1]);
      const work = change();
      for (let n = 0; !(await rows("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='nexus_app' AND wait_event_type='Lock'")).length; n++) {
        assert.ok(n < 200, "the change waits for the row it needs first");
        await new Promise(r => setTimeout(r, 20));
      }
      await c.query(`${later[0]} FOR UPDATE NOWAIT`, later[1]);
      await c.query("ROLLBACK");
      await work;
    } finally { await c.query("ROLLBACK"); c.release(); }
  }
  const busRow: [string, string[]] = ["SELECT 1 FROM transport_bus WHERE id=$1", [bus]], routeRow: [string, string[]] = ["SELECT 1 FROM transport_route WHERE id=$1", [m]];
  const riderRow: [string, string[]] = ["SELECT 1 FROM transport_bus_rider WHERE active AND account_id=$1", [student.account]];
  await waitsBefore(busRow, () => placeRouteStop(T, { operation: "move", route: m, stop: market.route, direction: "up" }), routeRow);
  await waitsBefore(busRow, () => save({ [E]: base }), routeRow);
  await waitsBefore(["SELECT 1 FROM transport_bus_stop WHERE id=$1", [market.id]], () => choose(student, E, "Old Market"), riderRow);
  await waitsBefore(routeRow, () => saveMyStopPlace(student, { lat: 12.31, lon: 76.6, accuracy: 10 }), riderRow);
  // And all of them at once, several rounds: refusals in words are fine, a deadlock (40P01) is not.
  const failures: string[] = [];
  const busy = async (rounds: number, change: (n: number) => Promise<unknown>) => {
    for (let n = 0; n < rounds; n++) try { await change(n); } catch (e) { if ((e as { code?: string }).code) failures.push(`${(e as { code: string }).code} ${(e as Error).message}`); }
  };
  await Promise.all([busy(6, n => save({ [E]: n % 2 ? base : base.filter(r => r[1] !== "Old Market") })), ...["up", "down"].map(direction => busy(12, () => placeRouteStop(T, { operation: "move", route: m, stop: stop.route, direction }))),
    busy(20, n => choose(student, E, n % 2 ? "Lake Road" : "First Gate")), busy(10, () => changeTransportTrip(T, { operation: "create-week-trips" }))]);
  assert.deepEqual(failures, []);
});
