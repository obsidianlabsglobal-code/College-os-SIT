// covers: TO-001, TR-003
// A seeded random sequence of everything the office, a driver and a student do to one bus-list bus: import the sheet again with
// stops added, removed, renamed, swapped and retimed, join and move stops, place pins, publish stops by hand, add a second
// departure, create the week's trips, run and cancel trips, choose a stop. After every step the rules below must hold. A failure
// prints its seed and steps; the same seed repeats it. Every name is invented; live trips never leave this local database.
import "../scripts/environment";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { WorkflowError } from "../lib/assignments";
import { db } from "../lib/db";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { changeMyBus, importBusSheet, myBus, placeRouteStop, prepareBusTrips, prepareReturnTrips, type BusImportPreview, type BusImportResult, type BusTripPreview } from "../lib/transport/bus-list";
import { retireService } from "../lib/transport/retire-service";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { recordStopEvent } from "../lib/transport/stop-events";
import { changeTransportTrip } from "../lib/transport/trips";
import { clearBusListFixture, grantFakeTransportOffice } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = f.institution, everyDay = [1, 2, 3, 4, 5, 6, 7], lead = 10, liveBefore = process.env.NEXUS_TRANSPORT_LIVE_ENABLED;
const rows = async <T extends object>(sql: string, args: unknown[] = []) => (await owner.query<T>(sql, args)).rows;
const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() || 7;
const clock = (m: number) => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, "0")} ${m < 720 ? "AM" : "PM"}`;
const words = ["Kite", "Lima", "Mango", "Nectar", "Orbit", "Pearl", "Quartz", "Raven", "Sierra", "Tango", "Umbra", "Violet"];
const head = "route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime";
let office: Awaited<ReturnType<typeof grantFakeTransportOffice>>, T: Scope, S: Scope;
const codes: string[] = [];
let choiceBefore: { route_id: string; stop_id: string }[] = [], busBefore: string[] = [];

before(async () => {
  office = await grantFakeTransportOffice(owner);
  T = { institution: i, account: office.account, role: "transport" };
  S = { institution: i, account: (await rows<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]))[0]!.id, role: "student" };
  choiceBefore = await rows("SELECT route_id,stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2", [i, S.account]);
  busBefore = (await rows<{ id: string }>("UPDATE transport_bus_rider SET active=false WHERE institution_id=$1 AND account_id=$2 AND active RETURNING id", [i, S.account])).map(r => r.id);
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "true";
});
after(async () => {
  try {
    if (liveBefore === undefined) delete process.env.NEXUS_TRANSPORT_LIVE_ENABLED; else process.env.NEXUS_TRANSPORT_LIVE_ENABLED = liveBefore;
    await owner.query("DELETE FROM transport_bus_change WHERE institution_id=$1 AND to_bus IN (SELECT id FROM transport_bus WHERE institution_id=$1 AND code=ANY($2))", [i, codes]);
    await owner.query("DELETE FROM notification WHERE institution_id=$1 AND kind='bus' AND entity_id IN (SELECT id FROM transport_bus WHERE institution_id=$1 AND code=ANY($2))", [i, codes]);
    await clearBusListFixture(owner, codes);
    for (const c of choiceBefore) await owner.query(`INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id) VALUES($1,$2,$3,$4)
      ON CONFLICT (institution_id,student_id) DO UPDATE SET route_id=EXCLUDED.route_id,stop_id=EXCLUDED.stop_id`, [i, S.account, c.route_id, c.stop_id]);
    await owner.query("UPDATE transport_bus_rider SET active=true WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, busBefore]);
    if (office.granted) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'", [i, office.account]);
  } finally { await Promise.all([db.end(), owner.end()]); }
});

type Stop = { id: string; label: string; offset: number; lat: number | null; lon: number | null; confirmed: boolean; by: string | null };
const published = (route: string) => rows<Stop>(`SELECT x.stop_id AS id,x.label,x.arrival_offset_min AS "offset",x.lat::float AS lat,x.lon::float AS lon,x.confirmed,x.placed_by AS by
  FROM transport_route_stop x JOIN transport_route r ON (r.institution_id,r.id,r.published_revision)=(x.institution_id,x.route_id,x.revision) WHERE x.route_id=$1 ORDER BY x.stop_order`, [route]);
/** Everything a trip and its records say, exactly as stored. */
const whole = async (trip: string) => JSON.stringify((await rows(`SELECT to_jsonb(t) AS trip,(SELECT jsonb_agg(to_jsonb(p) ORDER BY p.student_id) FROM transport_trip_rider p WHERE p.trip_id=t.id) AS riders,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.recorded_at) FROM transport_stop_event e WHERE e.trip_id=t.id) AS events,
  (SELECT jsonb_agg(jsonb_build_array(x.stop_id,x.label,x.arrival_offset_min,x.stop_order) ORDER BY x.stop_order) FROM transport_route_stop x WHERE (x.route_id,x.revision)=(t.route_id,t.revision)) AS stops
  FROM transport_trip t WHERE t.id=$1`, [trip])));

async function sequence(start: number, steps: number) {
  let seed = start;
  const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = <V>(from: readonly V[]) => from[Math.floor(random() * from.length)]!;
  const code = `Z${randomUUID().slice(0, 6)}`; codes.push(code);
  type Row = { label: string; time: number };
  const save = async (list: Row[]) => {
    const text = [head, ...list.map((x, n) => `${code}\tFictional\tDriver ${code}\t\t\t\t${n + 1}\tRider ${n} ${code}\t${x.label}\t1st year\t${clock(x.time)}`)].join("\n");
    const preview = await importBusSheet(T, text) as BusImportPreview;
    assert.ok(preview.token, preview.problems.join(" "));
    return await importBusSheet(T, text, preview.token) as BusImportResult;
  };
  await save([["Alpha", 450], ["Bravo", 455], ["Bravoo", 455], ["Charlie", 462], ["Delta", 470], ["Echo", 470], ["Foxtrot", 480], ["College", 500]].map(([label, time]) => ({ label, time }) as Row));
  const preview = await prepareBusTrips(T, { seats: 40, days: everyDay }) as BusTripPreview;
  await prepareBusTrips(T, { seats: 40, days: everyDay }, preview.token);
  await prepareReturnTrips(T, { departure: "16:30", lead, days: everyDay });
  const [bus] = await rows<{ id: string; m: string; e: string }>("SELECT id,route_id AS m,return_route_id AS e FROM transport_bus WHERE institution_id=$1 AND code=$2", [i, code]);
  const both = [bus!.m, bus!.e], finished = new Map<string, string>(), twoADay = new Set<string>(), known = new Set<string>();

  const check = async () => {
    const m = await published(bus!.m), e = await published(bus!.e), last = Math.max(...m.map(x => x.offset));
    assert.deepEqual(e.map(x => [x.label, x.offset, x.lat, x.lon, x.confirmed, x.by]), [...m].reverse().map(x => [x.label, lead + last - x.offset, x.lat, x.lon, x.confirmed, x.by]),
      "the evening is the morning reversed");
    for (const [trip, was] of finished) assert.equal(await whole(trip), was, "a finished trip changed");
    // One active service per slot, on the published stops: one a weekday each way, two where a second departure was added.
    const services = await rows<{ slot: string; n: number; departures: number; services: number; current: boolean }>(`SELECT s.route_id||' '||s.weekday AS slot,count(*)::int AS n,
      count(DISTINCT s.departure)::int AS departures,count(DISTINCT s.service_id)::int AS services,bool_and(s.revision=r.published_revision) AS current
      FROM transport_schedule s JOIN transport_route r ON r.id=s.route_id WHERE s.route_id=ANY($1::uuid[]) AND s.active GROUP BY 1`, [both]);
    assert.equal(services.length, 14);
    for (const s of services) assert.deepEqual([s.n, s.departures, s.services, s.current], [twoADay.has(s.slot) ? 2 : 1, s.n, s.n, true], `services of ${s.slot}`);
    const trips = await rows<{ id: string; slot: string; day: string; route: string; service: string; state: string; current: boolean }>(`SELECT t.id,t.route_id||' '||EXTRACT(ISODOW FROM t.service_on) AS slot,
      t.service_on::text AS day,t.route_id AS route,s.service_id AS service,t.state,t.revision=r.published_revision AS current FROM transport_trip t JOIN transport_schedule s ON s.id=t.schedule_id
      JOIN transport_route r ON r.id=t.route_id WHERE t.route_id=ANY($1::uuid[])`, [both]);
    // Never two trips of one service on a day, whatever their state; and, without trusting the service id, never more trips than departures.
    const perService = new Set<string>(), perDay = new Map<string, number>();
    for (const t of trips) {
      assert.ok(!perService.has(`${t.service} ${t.day}`), `two trips of one service on ${t.day}`);
      perService.add(`${t.service} ${t.day}`);
      perDay.set(`${t.route} ${t.day}`, (perDay.get(`${t.route} ${t.day}`) ?? 0) + 1);
      assert.ok(perDay.get(`${t.route} ${t.day}`)! <= (twoADay.has(t.slot) ? 2 : 1), `a trip too many on ${t.day}`);
      if (t.state === "scheduled") assert.ok(t.current, "a coming trip runs the published stops");
    }
    for (const t of known) assert.ok(trips.some(x => x.id === t), "no trip is lost");
    for (const t of trips) known.add(t.id);
    assert.deepEqual(await rows(`SELECT c.student_id FROM transport_choice c JOIN transport_route r ON r.id=c.route_id WHERE c.route_id=ANY($1::uuid[]) AND NOT EXISTS
      (SELECT 1 FROM transport_route_stop x WHERE (x.route_id,x.revision,x.stop_id)=(r.id,r.published_revision,c.stop_id))`, [both]), [], "no choice at a stop that is not there");
    const mine = await myBus(S);
    if (mine) assert.equal(mine.removed, mine.stop === null, "a rider without a stop is told why");
  };

  const history: string[] = [];
  const act = async (op: string) => {
    const m = await published(bus!.m);
    if (op === "import") {
      let list = m.map(x => ({ label: x.label, time: 440 + x.offset }));
      for (let k = 0; k < 1 + random() * 3; k++) {
        const at = Math.floor(random() * list.length), kind = pick(["add", "remove", "rename", "swap", "time", "earlier"]);
        if (kind === "add" && list.length < 14) list.splice(at, 0, { label: `${pick(words)} ${Math.floor(random() * 99)}`, time: list[at]!.time });
        else if (kind === "remove" && list.length > 3) list.splice(at, 1);
        else if (kind === "rename") list[at]!.label = `${pick(words)} ${Math.floor(random() * 99)} gate`;
        else if (kind === "swap" && at) [list[at]!.label, list[at - 1]!.label] = [list[at - 1]!.label, list[at]!.label];
        else if (kind === "time" && at) for (const x of list.slice(at)) x.time += 2;
        else if (kind === "earlier") { const by = Math.floor(random() * 20) - 10; for (const x of list) x.time += by; }
      }
      const seen = new Set<string>();
      list = list.filter(x => !seen.has(x.label.toLowerCase()) && seen.add(x.label.toLowerCase()));
      await save(list);
    } else if (op === "join") {
      const list = await rows<{ id: string; time: string }>("SELECT route_stop_id AS id,pickup_time AS time FROM transport_bus_stop WHERE bus_id=$1 AND stop_order IS NOT NULL AND route_stop_id IS NOT NULL ORDER BY stop_order", [bus!.id]);
      const pairs = list.flatMap(x => list.filter(y => y !== x && y.time === x.time).map(y => [x.id, y.id] as const));
      if (pairs.length) { const [stop, into] = pick(pairs); await placeRouteStop(T, { operation: "join", route: bus!.m, stop, into }); }
    } else if (op === "move") await placeRouteStop(T, { operation: "move", route: bus!.m, stop: pick(m).id, direction: pick(["up", "down"]) });
    else if (op === "pin") await placeRouteStop(T, { operation: "place", route: bus!.m, stop: pick(m).id, lat: 12 + Math.round(random() * 1e5) / 1e6, lon: 76 + Math.round(random() * 1e5) / 1e6 });
    else if (op === "week") await changeTransportTrip(T, { operation: "create-week-trips" });
    else if (op === "choose") await changeMyBus(S, { bus: bus!.id, stop: pick(await rows<{ id: string }>("SELECT id FROM transport_bus_stop WHERE bus_id=$1 AND stop_order IS NOT NULL ORDER BY stop_order", [bus!.id])).id });
    else if (op === "second departure") {
      const on = pick(everyDay), [x] = await rows<{ v: string }>("SELECT vehicle_id AS v FROM transport_schedule WHERE route_id=$1 AND active LIMIT 1", [bus!.m]);
      if (twoADay.has(`${bus!.m} ${on}`)) return;
      await changeTransportCatalog(T, { operation: "create-schedule", route: bus!.m, vehicle: x!.v, weekday: on, departure: "11:45" });
      twoADay.add(`${bus!.m} ${on}`);
    } else if (op === "publish by hand") {
      const services = await rows<{ id: string; v: string; w: number; d: string }>("SELECT id,vehicle_id AS v,weekday AS w,to_char(departure,'HH24:MI') AS d FROM transport_schedule WHERE route_id=$1 AND active ORDER BY weekday,departure", [bus!.m]);
      const stops: { id?: string; label: string; lat: number; lon: number; offset: number }[] = m.map(x => ({ id: x.id, label: x.label, lat: x.lat ?? 12.3, lon: x.lon ?? 76.6, offset: x.offset - m[0]!.offset }));
      stops.splice(1, 0, { label: `Hand ${history.length}`, lat: 12.3, lon: 76.5, offset: 0 });
      for (let n = 1; n < stops.length; n++) stops[n]!.offset = Math.max(stops[n]!.offset, stops[n - 1]!.offset + 1);
      for (const x of services) await retireService(T, { schedule: x.id });
      const [r] = await rows<{ n: number }>("SELECT published_revision AS n FROM transport_route WHERE id=$1", [bus!.m]);
      await changeTransportCatalog(T, { operation: "publish-stops", route: bus!.m, expected: r!.n, stops });
      // Put back by hand, a few minutes later: still the same services.
      const later = Math.floor(random() * 3) * 5, retimed = (d: string) => clockOf(Number(d.slice(0, 2)) * 60 + Number(d.slice(3)) + later);
      for (const x of services) await changeTransportCatalog(T, { operation: "create-schedule", route: bus!.m, vehicle: x.v, weekday: x.w, departure: retimed(x.d) });
    } else {
      const route = pick(both), on = day(1 + Math.floor(random() * 6));
      let trip = (await rows<{ id: string }>("SELECT id FROM transport_trip WHERE route_id=$1 AND service_on=$2 AND state='scheduled' ORDER BY scheduled_departure_at LIMIT 1", [route, on]))[0]?.id;
      if (!trip) {
        const service = pick(await rows<{ id: string }>("SELECT id FROM transport_schedule WHERE route_id=$1 AND weekday=$2 AND active ORDER BY departure", [route, weekday(on)]));
        trip = String(await changeTransportTrip(T, { operation: "create-trip", schedule: service.id, day: on, mode: "simulated" }));
      }
      if (op === "cancel") { await changeTransportTrip(T, { operation: "cancel-trip", trip }); return; }
      await owner.query("UPDATE transport_trip SET mode='simulated' WHERE id=$1", [trip]);
      await changeTransportTrip(T, { operation: "start-trip", trip });
      const ran = await rows<{ id: string }>("SELECT x.stop_id AS id FROM transport_route_stop x JOIN transport_trip t ON (t.route_id,t.revision)=(x.route_id,x.revision) WHERE t.id=$1 ORDER BY x.stop_order", [trip]);
      await recordStopEvent(T, { trip, stop: pick(ran).id, kind: "arrival" });
      if (random() < 0.4) {
        await assert.rejects(() => placeRouteStop(T, { operation: "move", route: bus!.m, stop: m[1]!.id, direction: "down" }), /running/);
        const was = await whole(trip);
        await save([...m.slice(0, 1), { label: `Midway ${history.length}`, offset: m[1]!.offset }, ...m.slice(1)].map(x => ({ label: x.label, time: 440 + x.offset })));
        assert.equal(await whole(trip), was, "a running trip changed");
      }
      await changeTransportTrip(T, { operation: "complete-trip", trip });
      finished.set(trip, await whole(trip));
    }
  };
  try {
    await check();
    for (let n = 0; n < steps; n++) {
      let op = pick(["join", "move", "move", "import", "import", "import", "week", "run", "run", "pin", "cancel", "choose", "choose", "publish by hand", "second departure"]);
      if (op === "publish by hand" && random() < 0.6) op = "import";
      history.push(op);
      try { await act(op); }
      catch (e) { if (!(e instanceof WorkflowError)) throw e; history.push(`(refused: ${e.message})`); }
      await check();
    }
  } catch (e) { throw new Error(`seed ${start}: ${(e as Error).message}\n${history.join(" | ")}`, { cause: e }); }
  assert.ok(finished.size, "the sequence ran trips");
  await owner.query("UPDATE transport_bus_rider SET active=false WHERE institution_id=$1 AND account_id=$2 AND bus_id=$3", [i, S.account, bus!.id]);
}
const clockOf = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

for (const seed of [11, 24, 37, 52]) test(`random route changes, seed ${seed}`, () => sequence(seed, 70));
