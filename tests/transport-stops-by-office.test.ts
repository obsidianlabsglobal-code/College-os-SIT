// covers: TO-001, TR-003
// The office changes a bus's stops with its own forms (the server actions, a real session, the app's database role) after riders were recorded
// there: join, add, rename, move and remove. Finished trips stay as they ran, and the trip back from college always shows the same stops in
// reverse. One transaction that is rolled back; every name is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { formOf, person, signInAs, Stage, type Fields, type Person } from "./support/act";
import { day } from "./support/action-cases";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const stage = new Stage(), i = f.institution, code = "STP";
let office: Person, student: Person, routed: <T>(run: () => Promise<T>) => Promise<T>;
type Answer = { error?: string; message?: string; preview?: { token?: string; problems?: string[] } };
const lists = () => import("../app/actions/bus-list"), trips = () => import("../app/actions/transport");
type Action = (prior: object, form: FormData) => Promise<unknown>;
async function send(action: Action, who: Person, role: string, fields: Fields) {
  signInAs(who);
  const answer = await routed(() => action({}, formOf({ institution: i, role, ...fields }))) as Answer;
  assert.equal(answer.error, undefined, answer.error);
  return answer;
}
const asOffice = async (fields: Fields) => send((await trips()).transportAction, office, "transport", fields);
type Pin = Parameters<Awaited<ReturnType<typeof lists>>["stopPinAction"]>[2];
async function pin(input: Pin) {
  signInAs(office);
  const answer = await routed(async () => (await lists()).stopPinAction(i, "transport", input));
  assert.equal(answer.error, undefined, answer.error);
}
type Row = [rider: string, stop: string, time: string];
async function sheet(rows: Row[]) {
  const text = ["route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime",
    ...rows.map(([who, stop, time], n) => `${code}\tFictional line\t\t\t\t\t${n + 1}\t${who}\t${stop}\t1st year\t${time}`)].join("\n");
  const { importBusListAction } = await lists(), { preview } = await send(importBusListAction, office, "transport", { sheet: text, intent: "preview" });
  assert.ok(preview?.token, preview?.problems?.join(" "));
  return send(importBusListAction, office, "transport", { sheet: text, intent: "confirm", token: preview.token });
}
const bus = async () => (await stage.owner<{ id: string; morning: string; evening: string }>("SELECT id,route_id AS morning,return_route_id AS evening FROM transport_bus WHERE institution_id=$1 AND code=$2", [i, code]))[0]!;
const stops = (route: string) => stage.owner<{ id: string; label: string; offset: number }>(`SELECT x.stop_id AS id,x.label,x.arrival_offset_min AS "offset" FROM transport_route r
  JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision)=(r.institution_id,r.id,r.published_revision) WHERE r.institution_id=$1 AND r.id=$2 ORDER BY x.stop_order`, [i, route]);
const stopNamed = async (label: string) => (await stops((await bus()).morning)).find(x => x.label === label)!;
/** A trip `n` days from today, run by the office from start to end, at every stop on its list. */
async function run(route: string, n: number) {
  const on = day(n), weekday = new Date(`${on}T00:00:00Z`).getUTCDay() || 7;
  const [service] = await stage.owner<{ id: string }>("SELECT id FROM transport_schedule WHERE institution_id=$1 AND route_id=$2 AND weekday=$3 AND active", [i, route, weekday]);
  await asOffice({ operation: "create-trip", schedule: service!.id, day: on, mode: "simulated" });
  const [{ id }] = await stage.owner<{ id: string }>("SELECT id FROM transport_trip WHERE institution_id=$1 AND schedule_id=$2 AND service_on=$3", [i, service!.id, on]);
  await asOffice({ operation: "start-trip", trip: id });
  for (const stop of await stops(route)) for (const kind of ["arrival", "departure"]) await asOffice({ operation: "record-stop-event", trip: id, stop: stop.id, kind });
  await asOffice({ operation: "complete-trip", trip: id });
  return id;
}
/** Everything a finished trip says: itself, its stops, who rode from where and when it was at each stop. */
const whole = async (trip: string) => JSON.stringify(await stage.owner(`SELECT to_jsonb(t) AS trip,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.student_id) FROM transport_trip_rider p WHERE (p.institution_id,p.trip_id)=(t.institution_id,t.id)) AS riders,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.stop_id,e.event_kind) FROM transport_stop_event e WHERE (e.institution_id,e.trip_id)=(t.institution_id,t.id)) AS events,
  (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.stop_order) FROM transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision)=(t.institution_id,t.route_id,t.revision)) AS stops
  FROM transport_trip t WHERE t.institution_id=$1 AND t.id=$2`, [i, trip]));
const rodeFrom = async (trip: string) => (await stage.owner<{ label: string }>(`SELECT x.label FROM transport_trip_rider p JOIN transport_trip t ON (t.institution_id,t.id)=(p.institution_id,p.trip_id)
  JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision,x.stop_id)=(t.institution_id,t.route_id,t.revision,p.stop_id) WHERE p.institution_id=$1 AND p.trip_id=$2 AND p.student_id=$3`, [i, trip, student.id])).map(x => x.label);

const finished = new Map<string, string>();
let days = 0;
/** After each change: both lists read right, what ran before is untouched, and tomorrow's two trips carry the student from the right stop. */
async function check(expected: [string, number][], from: string | null) {
  const { morning, evening } = await bus(), last = expected.at(-1)![1];
  assert.deepEqual((await stops(morning)).map(x => [x.label, x.offset]), expected);
  assert.deepEqual((await stops(evening)).map(x => [x.label, x.offset]), [...expected].reverse().map(([label, offset]) => [label, 10 + last - offset]), "the evening is the morning in reverse");
  for (const [trip, said] of finished) assert.equal(await whole(trip), said, "a finished trip changed");
  days++;
  for (const route of [morning, evening]) {
    const trip = await run(route, days);
    assert.deepEqual(await rodeFrom(trip), from ? [from] : []);
    finished.set(trip, await whole(trip));
  }
}

const kept = { ...process.env };
before(async () => {
  Object.assign(process.env, { NEXUS_TRANSPORT_SIMULATION_ENABLED: "true", NEXUS_TRANSPORT_LOCAL_TEST: "1" });
  await stage.open([]);
  const { routeDatabase } = await import("../lib/db"), pool = stage.pool();
  routed = run => routeDatabase(pool, run);
  [office, student] = [await person(stage, demoEmail("replacement")), await person(stage, demoEmail("student"))];
  await stage.owner("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'transport') ON CONFLICT DO NOTHING", [i, office.id]);
  await stage.owner("UPDATE transport_bus_rider SET active=false WHERE institution_id=$1 AND account_id=$2", [i, student.id]);
});
after(async () => {
  for (const key of Object.keys(process.env)) if (!(key in kept)) delete process.env[key];
  Object.assign(process.env, kept);
  await stage.close();
  await (await import("../lib/db")).db.end();
});

test("a bus gets its stops, its week and its trip back, and a student rides from a stop the sheet lists twice", async () => {
  await sheet([["One", "First Gate", "7:30 AM"], ["Two", "Paper Mill", "7:40 AM"], ["Three", "Peper Mill", "7:40 AM"], ["Four", "Lake Road", "7:50 AM"], ["Five", "College", "8:10 AM"]]);
  const everyDay = ["1", "2", "3", "4", "5", "6", "7"], { busTripsAction, returnTripsAction, busListAction } = await lists();
  const { preview } = await send(busTripsAction, office, "transport", { seats: "40", days: everyDay, intent: "preview" });
  await send(busTripsAction, office, "transport", { seats: "40", days: everyDay, intent: "confirm", token: preview!.token });
  await send(returnTripsAction, office, "transport", { departure: "16:30", lead: "10", days: everyDay });
  const { id } = await bus(), [stop] = await stage.owner<{ id: string }>("SELECT id FROM transport_bus_stop WHERE institution_id=$1 AND bus_id=$2 AND label='Peper Mill'", [i, id]);
  await send(busListAction, student, "student", { operation: "change-my-bus", choice: `${id}:${stop!.id}` });
  await check([["First Gate", 0], ["Paper Mill", 10], ["Peper Mill", 10], ["Lake Road", 20], ["College", 40]], "Peper Mill");
});

test("two stops with riders on finished trips are joined into one", async () => {
  await pin({ operation: "join", route: (await bus()).morning, stop: (await stopNamed("Peper Mill")).id, into: (await stopNamed("Paper Mill")).id });
  await check([["First Gate", 0], ["Paper Mill", 10], ["Lake Road", 20], ["College", 40]], "Paper Mill");
});

test("a stop added to the morning sheet is in the evening list too", async () => {
  await sheet([["One", "First Gate", "7:30 AM"], ["Two", "Paper Mill", "7:40 AM"], ["Four", "Lake Road", "7:50 AM"], ["Six", "Temple Street", "8:00 AM"], ["Five", "College", "8:10 AM"]]);
  await check([["First Gate", 0], ["Paper Mill", 10], ["Lake Road", 20], ["Temple Street", 30], ["College", 40]], "Paper Mill");
});

test("a stop written differently has its new name on both trips and keeps its riders", async () => {
  const { id } = await stopNamed("Paper Mill");
  await sheet([["One", "First Gate", "7:30 AM"], ["Two", "Paper  mill.", "7:40 AM"], ["Four", "Lake Road", "7:50 AM"], ["Six", "Temple Street", "8:00 AM"], ["Five", "College", "8:10 AM"]]);
  const renamed = (await stops((await bus()).morning))[1]!;
  assert.deepEqual([renamed.id, renamed.label !== "Paper Mill"], [id, true]);
  await check([["First Gate", 0], [renamed.label, 10], ["Lake Road", 20], ["Temple Street", 30], ["College", 40]], renamed.label);
});

test("a stop moved down one place moves on both trips", async () => {
  const [, mill] = await stops((await bus()).morning);
  await pin({ operation: "move", route: (await bus()).morning, stop: mill!.id, direction: "down" });
  await check([["First Gate", 0], ["Lake Road", 10], [mill!.label, 20], ["Temple Street", 30], ["College", 40]], mill!.label);
});

test("a stop with riders on finished trips is removed: it leaves both trips, and the student is told to choose again", async () => {
  const { message } = await sheet([["One", "First Gate", "7:30 AM"], ["Four", "Lake Road", "7:40 AM"], ["Six", "Temple Street", "8:00 AM"], ["Five", "College", "8:10 AM"]]);
  assert.match(message!, /1 rider lost their stop/);
  await check([["First Gate", 0], ["Lake Road", 10], ["Temple Street", 30], ["College", 40]], null);
  assert.equal(finished.size, 12, "every finished trip was compared after each change that followed it");
});

test("a route, stop or trip of another college reads nothing", async () => {
  const { officeTripLoads } = await import("../lib/transport/boarding"), { routeStopDemand } = await import("../lib/transport/oversight"), { officeTrackHistory } = await import("../lib/transport/telemetry");
  const { publishedStops } = await import("../lib/transport/route-revision"), { transportStoredGeometry } = await import("../lib/transport/route-geometry"), { backupView } = await import("../lib/transport/rider-backup");
  const { morning } = await bus();
  await stage.owner("UPDATE transport_trip SET service_on=current_date-20-(service_on-current_date) WHERE institution_id=$1 AND route_id=$2", [i, morning]);
  await stage.owner("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'transport'),($1,$2,'student') ON CONFLICT DO NOTHING", [f.otherInstitution, office.id]);
  const read = (institution: string) => routed(async () => {
    const s = { institution, account: office.id, role: "transport" as const }, { db } = await import("../lib/db");
    return [(await officeTripLoads(s, 90, morning)).length, (await routeStopDemand(s, morning, 90)).length, (await publishedStops(db, institution, morning)).length];
  });
  assert.deepEqual(await read(i), [6, 4, 4]);
  assert.deepEqual(await read(f.otherInstitution), [0, 0, 0]);
  const there = { institution: f.otherInstitution, account: office.id };
  assert.deepEqual(await routed(() => officeTrackHistory({ ...there, role: "transport" }, 7, morning)), []);
  assert.equal((await routed(() => transportStoredGeometry({ ...there, role: "transport" }, [morning]))).size, 0);
  assert.equal(await routed(() => backupView({ ...there, role: "student" }, [...finished.keys()][0]!)), null);
});
