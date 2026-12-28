// covers: TO-004, TO-005 (bus trips make themselves every night; holidays; the office's switch)
import "../scripts/environment";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { holidayOn } from "../lib/academic-day";
import { addCalendarEntry, withdrawCalendarEntry } from "../lib/calendar";
import { db } from "../lib/db";
import { scheduleHandlers } from "../lib/schedules";
import type { Scope } from "../lib/scope";
import { retireService } from "../lib/transport/retire-service";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";
import { routeSetupStatus } from "../lib/transport/route-setup-store";
import { upcomingRiderTrips } from "../lib/transport/rider-schedule";
import { changeTransportTrip } from "../lib/transport/trips";
import { changeWeekTrips, noBusDays, noBusToday, tripDays, weekCover, weekPlan, weekWords, type WeekDay } from "../lib/transport/week-trips";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { clearTransportFixture, grantFakeTransportOffice, scheduledTransportTestPool } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), worker = scheduledTransportTestPool();
const tag = randomUUID().slice(0, 6), codes = [`T${tag}`, `R${tag}`], titles = [`Fictional bus T${tag}`, `Fictional bus U${tag}`];
let gate: Awaited<ReturnType<typeof grantFakeTransportOffice>>;
let T: Scope, admin: Scope, student: Scope, route = "", vehicle = "", other = "", today = "";
const N = f.institution, far = f.otherInstitution;
const q = async <R extends object>(sql: string, args: unknown[] = []) => (await owner.query<R & Record<string, unknown>>(sql, args)).rows as R[];
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (n: number) => new Date(`${day(n)}T00:00:00Z`).getUTCDay() || 7;
const night = () => scheduleHandlers["transport-trips"]!(worker, Infinity);
const button = async () => Number(await changeTransportTrip(T, { operation: "create-week-trips" }));
type Trip = { id: string; day: string; state: string; created_by: string | null; auto: boolean; mode: string; departs: string; holiday: string | null };
const trips = (routes = [route]) => q<Trip>(`SELECT id,service_on::text AS day,state,created_by,made_automatically AS auto,mode,holiday_entry_id AS holiday,
  to_char(scheduled_departure_at AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS departs FROM transport_trip WHERE route_id=ANY($1::uuid[]) ORDER BY service_on,scheduled_departure_at`, [routes]);
const wipe = async () => {
  const mine = `(SELECT t.id FROM transport_trip t JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id) WHERE r.code IN ('${codes.join("','")}'))`;
  for (const table of ["transport_driver_check", "transport_trip_rider", "transport_stop_forecast"]) await owner.query(`DELETE FROM ${table} WHERE trip_id IN ${mine}`);
  await owner.query(`DELETE FROM transport_trip WHERE id IN ${mine}`);
};
const holiday = (title: string, from: number, to = from, s = admin) => addCalendarEntry(s, { title: `${title} ${tag}`, kind: "holiday", from: day(from), to: day(to) });
/** Everything that could reach a person. */
const reached = async () => (await q<{ n: string }>(`SELECT (SELECT count(*) FROM notification)||'/'||(SELECT count(*) FROM push_message)||'/'||(SELECT count(*) FROM job) AS n`))[0]!.n;

before(async () => {
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "true";
  gate = await grantFakeTransportOffice(owner);
  const person = async (alias: string) => (await q<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]))[0]!.id;
  T = { institution: N, account: gate.account, role: "transport" };
  admin = { institution: N, account: await person("admin"), role: "admin" };
  student = { institution: N, account: await person("student"), role: "student" };
  today = (await q<{ d: string }>("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date::text AS d"))[0]!.d;
  route = await changeTransportCatalog(T, { operation: "create-route", code: codes[0], title: "Fictional T route", direction: "inbound" });
  await changeTransportCatalog(T, { operation: "publish-stops", route, expected: 0, stops: fictionalTransportRoutes[0].stops });
  vehicle = await changeTransportCatalog(T, { operation: "create-vehicle", title: titles[0], seats: 40, capacity: 40 });
  other = await changeTransportCatalog(T, { operation: "create-vehicle", title: titles[1], seats: 40, capacity: 40 });
  // Two services a day on each of the next six days; none today, so the time this test runs at makes no difference.
  for (let n = 1; n <= 6; n++) for (const departure of ["07:20", "16:30"])
    await changeTransportCatalog(T, { operation: "create-schedule", route, vehicle, weekday: weekday(n), departure });
});
beforeEach(async () => {
  await wipe();
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "true";
  await owner.query("DELETE FROM transport_trip_setting");
  await owner.query("DELETE FROM calendar_entry WHERE title LIKE $1", [`%${tag}`]);
  await owner.query("UPDATE worker_schedule SET last_finished_at=clock_timestamp(),last_outcome='succeeded' WHERE key='transport-trips'");
});
after(async () => {
  try {
    await wipe();
    await owner.query("DELETE FROM transport_trip_setting");
    await owner.query("DELETE FROM calendar_entry WHERE title LIKE $1", [`%${tag}`]);
    for (const code of [codes[1]!]) {
      await owner.query("DELETE FROM transport_schedule WHERE institution_id=$1 AND route_id IN (SELECT id FROM transport_route WHERE institution_id=$1 AND code=$2)", [far, code]);
      await owner.query("UPDATE transport_route SET published_revision=NULL WHERE institution_id=$1 AND code=$2", [far, code]);
      await owner.query("DELETE FROM transport_route_revision WHERE institution_id=$1 AND route_id IN (SELECT id FROM transport_route WHERE institution_id=$1 AND code=$2)", [far, code]);
      await owner.query("DELETE FROM transport_route WHERE institution_id=$1 AND code=$2", [far, code]);
      await owner.query("DELETE FROM transport_vehicle WHERE institution_id=$1 AND label=$2", [far, titles[0]]);
    }
    await clearTransportFixture(owner, codes, titles, gate);
  } finally { await Promise.all([db.end(), owner.end(), worker.end()]); }
});

test("a night makes the week's trips without the holiday, once, and tells nobody", async () => {
  await holiday("Founders day", 3);
  await owner.query(`INSERT INTO calendar_entry(institution_id,title,kind,starts_on,ends_on,created_by) VALUES($1,$2,'event',$3,$3,$4)`, [N, `Exams ${tag}`, day(2), admin.account]);
  await changeTransportCatalog(student, { operation: "student-choice", route, stop: (await q<{ id: string }>("SELECT stop_id AS id FROM transport_route_stop WHERE route_id=$1 ORDER BY stop_order LIMIT 1", [route]))[0]!.id });
  const before = await reached();
  assert.equal(await night(), 10, "five days of two services; the holiday is left out, the exam day is not");
  const made = await trips();
  assert.deepEqual([...new Set(made.map(t => t.day))], [1, 2, 4, 5, 6].map(day));
  assert.ok(made.every(t => t.auto && t.created_by === null && t.mode === "live" && t.state === "scheduled"), "no person's name is on a trip nobody made");
  assert.equal(await night(), 0, "the same night again adds nothing");
  assert.equal(await button(), 0, "and the button finds them made");
  assert.equal(await reached(), before, "no message, phone alert or job for anyone");
  const audits = await q<{ action: string; ref: string }>("SELECT action,ref FROM audit_event WHERE entity_id=ANY($1::uuid[])", [made.map(t => t.id)]);
  assert.equal(audits.length, 10);
  assert.ok(audits.every(a => a.action === "transport.trip_made_automatically" && a.ref === "system"));
  // The riders see the day named, not a gap.
  assert.deepEqual(await noBusDays(N), [{ day: day(3), title: `Founders day ${tag}` }]);
  assert.equal(noBusToday([{ day: today, title: "Christmas" }], today), "Christmas");
  assert.equal((await upcomingRiderTrips(student)).length, 10);
});

test("the button follows the same rules under the person's own name, and the setup checklist agrees", async () => {
  await holiday("Long weekend", 2, 4);
  assert.equal((await routeSetupStatus(T))!.expectedTrips, 6);
  assert.equal(await button(), 6);
  const made = await trips();
  assert.deepEqual([...new Set(made.map(t => t.day))], [1, 5, 6].map(day));
  assert.ok(made.every(t => !t.auto && t.created_by === T.account));
  assert.equal((await q("SELECT 1 FROM audit_event WHERE action='transport.trip_scheduled' AND actor_id=$2 AND ref IS NULL AND entity_id=ANY($1::uuid[])", [made.map(t => t.id), T.account])).length, 6);
  const status = (await routeSetupStatus(T))!;
  assert.deepEqual([status.expectedTrips, status.coveredTrips], [6, 6]);
});

test("the night and the button at the same moment make each trip once", async () => {
  const counts = await Promise.all([night(), button(), night(), button(), night()]);
  assert.equal(counts.reduce((a, b) => a + b, 0), 12);
  const made = await trips();
  assert.equal(made.length, 12);
  assert.equal(new Set(made.map(t => `${t.day} ${t.departs}`)).size, 12);
});

test("each college follows its own calendar, its own switch and its own office", async () => {
  // A small route in the other college, written directly: this test needs no person there who could do it.
  const [{ r }] = await q<{ r: string }>("INSERT INTO transport_route(institution_id,code,label,direction) VALUES($1,$2,'Fictional far route','inbound') RETURNING id AS r", [far, codes[1]]);
  await q("INSERT INTO transport_route_revision(institution_id,route_id,revision,published_at) VALUES($1,$2,1,now())", [far, r]);
  await q("UPDATE transport_route SET published_revision=1 WHERE institution_id=$1 AND id=$2", [far, r]);
  const [{ v }] = await q<{ v: string }>("INSERT INTO transport_vehicle(institution_id,label,seat_capacity,permitted_capacity) VALUES($1,$2,40,40) RETURNING id AS v", [far, titles[0]]);
  for (let n = 1; n <= 6; n++) await q("INSERT INTO transport_schedule(institution_id,route_id,revision,vehicle_id,weekday,departure) VALUES($1,$2,1,$3,$4,'08:00')", [far, r, v, weekday(n)]);
  const farAdmin = (await q<{ id: string }>("SELECT account_id AS id FROM membership WHERE institution_id=$1 AND role='admin' AND ended_at IS NULL LIMIT 1", [far]))[0];
  await q("INSERT INTO calendar_entry(institution_id,title,kind,starts_on,ends_on,created_by) VALUES($1,$2,'holiday',$3,$3,$4)", [far, `Far holiday ${tag}`, day(1), admin.account]);
  const added = await night();
  assert.equal((await trips()).length, 12, "the other college's holiday changes nothing here");
  assert.deepEqual((await trips([r])).map(t => t.day), farAdmin ? [2, 3, 4, 5, 6].map(day) : []);
  assert.equal(added, farAdmin ? 17 : 12);
  assert.ok((await noBusDays(N)).length === 0);
  // The office of one college reads and changes its own only.
  await wipe();
  await changeWeekTrips(T, { operation: "automatic-trips", on: "false" });
  assert.equal(await night(), farAdmin ? 5 : 0);
  assert.equal((await trips()).length, 0);
  assert.equal(await weekPlan({ ...T, institution: far }), null);
  await assert.rejects(changeWeekTrips({ ...T, institution: far }, { operation: "automatic-trips", on: "false" }), /unavailable/);
  await q("UPDATE transport_schedule SET active=false WHERE institution_id=$1 AND route_id=$2", [far, r]);
});

test("nothing is made while live operation is off, and the switch stops the night but not the button", async () => {
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "false";
  assert.equal(await night(), 0);
  await assert.rejects(button(), /not been authorized/);
  assert.deepEqual(await noBusDays(N), []);
  assert.equal((await trips()).length, 0);
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "true";
  assert.equal((await weekPlan(T))!.automatic, true, "on for a college that never touched it");
  const offs = async () => (await q("SELECT 1 FROM audit_event WHERE action='transport.automatic_trips_off' AND entity_id=$1 AND actor_id=$2", [N, T.account])).length, earlier = await offs();
  await changeWeekTrips(T, { operation: "automatic-trips", on: "false" });
  await changeWeekTrips(T, { operation: "automatic-trips", on: "false" });
  assert.equal(await offs(), earlier + 1, "a second press records nothing new");
  assert.equal(await night(), 0);
  let plan = (await weekPlan(T))!;
  assert.equal(plan.automatic, false);
  assert.match(Object.values(weekWords(plan)).join(" "), /No trips after .*Automatic trips are off/);
  assert.equal(await button(), 12);
  await changeWeekTrips(T, { operation: "automatic-trips", on: "true" });
  plan = (await weekPlan(T))!;
  assert.deepEqual(weekWords(plan), { title: `Trips are made up to ${tripDays([day(6)])}.`, next: "Next check tonight.", attention: false });
});

test("only the transport office can use any of it, and each database role only its own way in", async () => {
  await night();
  const entry = await holiday("Refusals", 2);
  for (const s of [student, admin, { ...T, role: "faculty" as const }, { ...student, role: "transport" as const }]) {
    await assert.rejects(changeWeekTrips(s, { operation: "automatic-trips", on: "false" }));
    await assert.rejects(changeWeekTrips(s, { operation: "cancel-holiday-trips", entry }));
    await assert.rejects(changeWeekTrips(s, { operation: "tell-buses-back" }));
    assert.equal(await weekPlan(s), null);
  }
  assert.ok((await trips()).every(t => t.state === "scheduled"));
  const refused = (e: { code?: string }) => e.code === "42501";
  await assert.rejects(db.query("SELECT public.transport_make_week_trips($1,$2)", [N, student.account]), refused);
  await assert.rejects(db.query("SELECT public.transport_make_week_trips($1,NULL)", [N]), refused);
  await assert.rejects(db.query("SELECT public.transport_make_trips_nightly($1)", [N]), refused);
  await assert.rejects(worker.query("SELECT public.transport_fill_week($1,NULL,$2)", [N, T.account]), refused);
  await assert.rejects(worker.query("SELECT public.transport_make_week_trips($1,$2)", [N, T.account]), refused);
  await assert.rejects(worker.query("SELECT * FROM transport_trip"), refused);
});

test("a missed night is said on the page, and the next night fills it", async () => {
  await night();
  await owner.query("DELETE FROM transport_trip WHERE route_id=$1 AND service_on>=$2", [route, day(4)]);
  await owner.query("UPDATE worker_schedule SET last_finished_at=clock_timestamp()-interval '3 days' WHERE key='transport-trips'");
  let plan = (await weekPlan(T))!;
  assert.equal(plan.check.late, true);
  assert.deepEqual(weekCover(plan.days), { state: "short", through: day(3), missing: 6 });
  assert.match(Object.values(weekWords(plan)).join(" "), new RegExp(`No trips after ${tripDays([day(3)])}\\..*did not run.*Press the button`));
  assert.equal(await night(), 6);
  await owner.query("UPDATE worker_schedule SET last_finished_at=clock_timestamp() WHERE key='transport-trips'");
  plan = (await weekPlan(T))!;
  assert.deepEqual(weekCover(plan.days), { state: "made", through: day(6), missing: 0 });
  const d = (missing: number, trips: number): WeekDay => ({ day: today, trips, missing, holiday: null });
  assert.equal(weekCover([d(0, 2), d(0, 2), d(2, 0)]).state, "made", "after midnight the newest day waits for that night's pass");
  assert.equal(weekCover([d(0, 2), d(1, 1), d(0, 2)]).state, "gaps", "a service added today");
  assert.deepEqual([weekCover([d(2, 0), d(2, 0)]).state, weekCover([d(2, 0), d(2, 0)]).through], ["short", null]);
});

test("a holiday added later: nothing cancels itself, one press cancels untouched trips and tells each rider once, and a removed holiday brings them back", async () => {
  const stop = (await q<{ id: string }>("SELECT stop_id AS id FROM transport_route_stop WHERE route_id=$1 ORDER BY stop_order LIMIT 1", [route]))[0]!.id;
  await changeTransportCatalog(student, { operation: "student-choice", route, stop });
  await night();
  // One trip of the day was cancelled for another reason, and one of the next day is being checked by its driver.
  const plain = (await trips()).filter(t => t.day === day(2))[0]!, checked = (await trips()).filter(t => t.day === day(3))[0]!;
  await changeTransportTrip(T, { operation: "cancel-trip", trip: plain.id });
  await owner.query("INSERT INTO transport_driver_check(institution_id,trip_id,driver_id,results) VALUES($1,$2,$3,'{}')", [N, checked.id, T.account]);
  const entry = await holiday("Rain holiday", 2, 3);
  assert.equal(await night(), 0);
  assert.equal((await trips()).filter(t => t.state === "scheduled").length, 11, "the night cancels nothing by itself");
  assert.deepEqual(await noBusDays(N), [], "buses are still planned, so nobody is told there are none");
  assert.deepEqual((await weekPlan(T))!.onHoliday, [{ entry, title: `Rain holiday ${tag}`, days: [day(2), day(3)], trips: 2, busy: 1 }]);

  const before = (await q<{ id: string }>("SELECT max(event_id)::text AS id FROM notification"))[0]!.id ?? "0";
  const told = (after: string) => q<{ who: string; title: string }>("SELECT recipient_id AS who,title FROM notification WHERE kind='bus' AND event_id>$1::bigint ORDER BY event_id", [after]);
  const press = () => changeWeekTrips(T, { operation: "cancel-holiday-trips", entry });
  const both = await Promise.allSettled([press(), press()]);
  assert.deepEqual(both.map(r => r.status).sort(), ["fulfilled", "rejected"], "a double press cancels once");
  assert.equal(both.find(r => r.status === "fulfilled")!.value, 2);
  const mine = (await told(before)).filter(n => n.who === student.account);
  assert.equal(mine.length, 1, "one message for the two trips");
  assert.match(mine[0]!.title, new RegExp(`Holiday: Rain holiday ${tag}.*College bus trips on ${tripDays([day(2), day(3)])} are cancelled`));
  const state = async () => Object.fromEntries((await trips()).filter(t => t.day === day(2) || t.day === day(3)).map(t => [`${t.day} ${t.departs}`, t.state]));
  assert.deepEqual(await state(), { [`${day(2)} 07:20`]: "cancelled", [`${day(2)} 16:30`]: "cancelled", [`${day(3)} 07:20`]: "scheduled", [`${day(3)} 16:30`]: "cancelled" });
  assert.equal(await night(), 0);
  assert.deepEqual(await noBusDays(N), [{ day: day(2), title: `Rain holiday ${tag}` }]);

  await withdrawCalendarEntry(admin, entry);
  await assert.rejects(press(), /changed/);
  assert.equal(await night(), 2, "the two trips cancelled for the holiday run again");
  assert.deepEqual(await state(), { [`${day(2)} 07:20`]: "cancelled", [`${day(2)} 16:30`]: "scheduled", [`${day(3)} 07:20`]: "scheduled", [`${day(3)} 16:30`]: "scheduled" },
    "a trip cancelled for another reason stays cancelled");
  assert.equal((await told(before)).filter(n => n.who === student.account).length, 1, "a trip that comes back sends nothing by itself");
  assert.deepEqual((await weekPlan(T))!.back, { days: [day(2), day(3)], trips: 2 });
  assert.equal(await changeWeekTrips(T, { operation: "tell-buses-back" }), 2);
  assert.match((await told(before)).filter(n => n.who === student.account).at(-1)!.title, /College buses run again/);
  await assert.rejects(changeWeekTrips(T, { operation: "tell-buses-back" }), /already told/);
  assert.deepEqual((await weekPlan(T))!.back, { days: [], trips: 0 });
});

test("a holiday trip whose service got a new time comes back at the new time, once", async () => {
  await night();
  const entry = await holiday("Moved service", 2);
  assert.equal(await changeWeekTrips(T, { operation: "cancel-holiday-trips", entry }), 2);
  const [old] = await q<{ id: string }>("SELECT id FROM transport_schedule WHERE route_id=$1 AND weekday=$2 AND departure='07:20' AND active", [route, weekday(2)]);
  await retireService(T, { schedule: old!.id });
  const next = await changeTransportCatalog(T, { operation: "create-schedule", route, vehicle, weekday: weekday(2), departure: "07:40" });
  await withdrawCalendarEntry(admin, entry);
  assert.equal(await button(), 2);
  assert.deepEqual((await trips()).filter(t => t.day === day(2)).map(t => [t.departs, t.state]), [["07:40", "scheduled"], ["16:30", "scheduled"]]);
  assert.equal(await night(), 0);
  await wipe();
  await retireService(T, { schedule: next });
  await changeTransportCatalog(T, { operation: "create-schedule", route, vehicle, weekday: weekday(2), departure: "07:20" });
});

test("retiring a service can cancel its coming trips and tell the riders; adding it back brings them back at the new time", async () => {
  await night();
  const before = (await q<{ id: string }>("SELECT max(event_id)::text AS id FROM notification"))[0]!.id ?? "0";
  const told = () => q<{ who: string; title: string }>("SELECT recipient_id AS who,title FROM notification WHERE kind='bus' AND event_id>$1::bigint ORDER BY event_id", [before]);
  const at = async (departure: string) => (await q<{ id: string }>("SELECT id FROM transport_schedule WHERE route_id=$1 AND weekday=$2 AND departure=$3 AND active", [route, weekday(3), departure]))[0]!.id;
  const service = await at("07:20"), planned = async () => (await trips()).filter(t => t.day === day(3)).map(t => [t.departs, t.state]);
  const listed = async () => (await transportCatalog(T))!.routes.find(r => r.id === route)!.schedules.find(x => x.id === service);
  assert.deepEqual((await listed())?.trips, [day(3)], "the page offers the trips already made");
  for (const who of [admin, student, { ...T, institution: far }]) await assert.rejects(retireService(who, { schedule: service, trips: "cancel" }), /unavailable/);
  assert.deepEqual(await planned(), [["07:20", "scheduled"], ["16:30", "scheduled"]]);
  assert.deepEqual(await retireService(T, { schedule: service, trips: "cancel" }), { cancelled: 1, told: true, left: 0 });
  assert.deepEqual(await planned(), [["07:20", "cancelled"], ["16:30", "scheduled"]]);
  await assert.rejects(retireService(T, { schedule: service, trips: "cancel" }), /unavailable/, "a second press");
  const notes = (await told()).filter(n => n.who === student.account);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!.title, /Bus trips cancelled/);
  assert.equal(await night(), 0, "the night makes no trip for a retired service");
  // Added back 20 minutes later in the day: the cancelled trip runs again at the new time, once, and the riders are told.
  const next = await changeTransportCatalog(T, { operation: "create-schedule", route, vehicle, weekday: weekday(3), departure: "07:40" });
  assert.deepEqual(await planned(), [["07:40", "scheduled"], ["16:30", "scheduled"]]);
  assert.match((await told()).filter(n => n.who === student.account).at(-1)!.title, /runs after all/);
  assert.equal(await night(), 0);
  // A trip somebody acted on is never cancelled in passing, and "keep" leaves every trip as it was.
  const [trip] = (await trips()).filter(t => t.day === day(3) && t.departs === "07:40");
  await owner.query("INSERT INTO transport_driver_check(institution_id,trip_id,driver_id,results) VALUES($1,$2,$3,'{}')", [N, trip!.id, T.account]);
  assert.deepEqual(await retireService(T, { schedule: next, trips: "cancel" }), { cancelled: 0, told: false, left: 1 });
  const evening = await at("16:30");
  assert.deepEqual(await retireService(T, { schedule: evening }), { cancelled: 0, told: false, left: 1 });
  assert.deepEqual(await planned(), [["07:40", "scheduled"], ["16:30", "scheduled"]]);
  await wipe();
  for (const departure of ["07:20", "16:30"]) await changeTransportCatalog(T, { operation: "create-schedule", route, vehicle, weekday: weekday(3), departure });
});

test("a service added back brings no trip back onto a day that became a holiday; the trip is made when the holiday is taken back", async () => {
  await night();
  const service = (await q<{ id: string }>("SELECT id FROM transport_schedule WHERE route_id=$1 AND weekday=$2 AND departure='07:20' AND active", [route, weekday(3)]))[0]!.id;
  const planned = async () => (await trips()).filter(t => t.day === day(3) && t.state === "scheduled").map(t => t.departs);
  await retireService(T, { schedule: service, trips: "cancel" });
  const entry = await holiday("Late holiday", 3);
  await changeWeekTrips(T, { operation: "cancel-holiday-trips", entry });
  const before = (await q<{ n: number }>("SELECT count(*)::int AS n FROM notification WHERE title LIKE '%runs after all%'"))[0]!.n;
  await changeTransportCatalog(T, { operation: "create-schedule", route, vehicle, weekday: weekday(3), departure: "07:20" });
  assert.deepEqual(await planned(), [], "no bus on a holiday");
  assert.equal((await q<{ n: number }>("SELECT count(*)::int AS n FROM notification WHERE title LIKE '%runs after all%'"))[0]!.n, before, "and nobody is told that it runs");
  await withdrawCalendarEntry(admin, entry);
  await night();
  assert.deepEqual(await planned(), ["07:20", "16:30"]);
  await wipe();
});

test("a retired bus or route makes no trips, a waiting draft changes nothing, and a changed service gets no second trip", async () => {
  await owner.query("UPDATE transport_vehicle SET active=false WHERE id=$1", [vehicle]);
  assert.equal(await night(), 0);
  assert.equal((await weekPlan(T))!.days.reduce((n, d) => n + d.missing, 0), 0, "and none is called missing");
  await owner.query("UPDATE transport_vehicle SET active=true WHERE id=$1", [vehicle]);
  await owner.query("UPDATE transport_route SET active=false WHERE id=$1", [route]);
  assert.equal(await night(), 0);
  await owner.query("UPDATE transport_route SET active=true WHERE id=$1", [route]);
  await owner.query("INSERT INTO transport_route_revision(institution_id,route_id,revision) VALUES($1,$2,16384)", [N, route]);
  assert.equal(await night(), 12);
  await owner.query("DELETE FROM transport_route_revision WHERE route_id=$1 AND revision=16384", [route]);
  assert.ok((await q<{ revision: number }>("SELECT DISTINCT revision FROM transport_trip WHERE route_id=$1", [route])).every(x => x.revision === 1));
  // The office moves one service to another bus and time after its trip exists: the day keeps one trip for it.
  const [old] = await q<{ id: string }>("SELECT id FROM transport_schedule WHERE route_id=$1 AND weekday=$2 AND departure='16:30' AND active", [route, weekday(5)]);
  await retireService(T, { schedule: old!.id });
  const next = await changeTransportCatalog(T, { operation: "create-schedule", route, vehicle: other, weekday: weekday(5), departure: "16:30" });
  assert.equal(await night(), 0);
  assert.equal((await trips()).filter(t => t.day === day(5)).length, 2);
  assert.equal((await weekPlan(T))!.days.reduce((n, d) => n + d.missing, 0), 0);
  await wipe();
  await retireService(T, { schedule: next });
  await changeTransportCatalog(T, { operation: "create-schedule", route, vehicle, weekday: weekday(5), departure: "16:30" });
});

test("a new trip gets the bus's current driver, and nobody when that person left", async () => {
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING", [N, T.account]);
  const [bus] = await q<{ id: string }>("INSERT INTO transport_bus(institution_id,code,area,sort,route_id,driver_id) VALUES($1,$2,'Fictional area',999,$3,$4) RETURNING id", [N, codes[0], route, T.account]);
  try {
    await night();
    assert.deepEqual(await q("SELECT DISTINCT driver_id FROM transport_trip WHERE route_id=$1", [route]), [{ driver_id: T.account }]);
    await wipe();
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'", [N, T.account]);
    await night();
    assert.deepEqual(await q("SELECT DISTINCT driver_id FROM transport_trip WHERE route_id=$1", [route]), [{ driver_id: null }]);
  } finally {
    await owner.query("DELETE FROM transport_bus WHERE id=$1", [bus!.id]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'", [N, T.account]);
  }
});

test("the database reads holidays exactly as the class timetable does", async () => {
  await holiday("Outer", 1, 5);
  await holiday("Inner", 2);
  await withdrawCalendarEntry(admin, await holiday("Withdrawn", 6));
  const { rows } = await db.query<{ class: string | null; bus: string | null }>(`SELECT ${holidayOn("d.day")} AS class,(SELECT h.title FROM public.transport_holiday($1,d.day) h) AS bus
    FROM (SELECT ($2::date+n) AS day FROM generate_series(-1,8) n) d ORDER BY d.day`, [N, today]);
  assert.deepEqual(rows.map(r => r.bus), rows.map(r => r.class));
  assert.equal(rows.filter(r => r.bus === `Outer ${tag}`).length, 5);
});
