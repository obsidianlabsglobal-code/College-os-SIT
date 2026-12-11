// covers: AGCP-001, AGCP-002, AGCP-003, AGCP-004, AGCP-005, AGCP-006
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { maintenanceDesk } from "../lib/transport/maintenance";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, cancel, confirm, owner, previewText, run, withMembership } from "./aura-agents-support";
import { clearTransportFixture } from "./transport-fixture";

// Fictional transport office, riders, routes, buses, trips, positions, disruptions and maintenance records only.
// A dedicated fictional office account keeps this file's agent runs and membership separate from other transport tests.

const tag = randomUUID().slice(0, 8);
const institution = fixtures.institution;
const codes = { plan: `AP-${tag}`, status: `AS-${tag}` };
const titles = { plan: `Aura plan line ${tag}`, status: `Aura status line ${tag}` };
const buses = { plan: `Aura plan bus ${tag}`, status: `Aura status bus ${tag}`, spare: `Aura spare bus ${tag}` };
const officeId = "aura-transport-office-fixture";
const riderIds = [1, 2, 3, 4, 5].map(n => `aura-transport-rider-${n}`);
const plain = /AG[A-Z]{2}-\d|[0-9a-f]{8}-[0-9a-f]{4}-|_id\b|aura\.|\b(heavy_traffic|puncture|wait_at_stop|await_staff|in_progress|all_clear)\b/;

let office: Scope, faculty: Scope;
const cleanups: (() => Promise<unknown>)[] = [];
const ids = {
  routeP: "", routeS: "", vehicleP: "", vehicleS: "", vehicleM: "",
  stops: {} as Record<string, string>, trips: [] as string[], cases: [] as string[],
  tB: "", disruptionOpen: "", disruptionClosed: "", etaTrip: "",
};
const base = new Date();
const minutes = (n: number) => new Date(base.getTime() + n * 60_000);
const istDay = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(value);
const daysAgo = (n: number) => istDay(new Date(base.getTime() - n * 86_400_000));
const today = istDay(base);
// The 12-hour time the agent shows ("1:40 PM", India time).
const hhmm = (value: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).format(value).replace(/\u202f/g, " ");

async function ageRuns() {
  await owner.query("UPDATE aura_agent_run SET created_at=created_at-interval '2 hours' WHERE institution_id=$1 AND actor_id=$2 AND created_at>clock_timestamp()-interval '1 hour'",
    [institution, officeId]);
}
async function insertTrip(t: { schedule: string; route: string; vehicle: string; day: string; departure: Date; state: string; started?: Date; ended?: Date; seats?: number }) {
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO transport_trip (institution_id,schedule_id,route_id,revision,vehicle_id,service_on,
      scheduled_departure_at,mode,state,created_by,started_at,ended_at,seats_at_start) VALUES ($1,$2,$3,1,$4,$5,$6,'simulated',$7,$8,$9,$10,$11) RETURNING id`,
    [institution, t.schedule, t.route, t.vehicle, t.day, t.departure, t.state, officeId, t.started ?? null, t.ended ?? null, t.seats ?? null]);
  ids.trips.push(row.id);
  return row.id;
}
async function ride(trip: string, route: string, rider: string, stop: string, boarded = true) {
  await owner.query("INSERT INTO transport_trip_rider (institution_id,trip_id,student_id,route_id,revision,stop_id,released_at) VALUES ($1,$2,$3,$4,1,$5,clock_timestamp())",
    [institution, trip, rider, route, ids.stops[stop]]);
  if (boarded) await owner.query("INSERT INTO transport_boarding (institution_id,trip_id,student_id,method) VALUES ($1,$2,$3,'sticker')", [institution, trip, rider]);
}
async function position(trip: string, vehicle: string, stop: { lat: number; lon: number }, at: Date) {
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO transport_position (institution_id,trip_id,vehicle_id,source,observed_at,received_at,latitude,longitude)
    VALUES ($1,$2,$3,'simulated',$4,$4,$5,$6) RETURNING id`, [institution, trip, vehicle, at, stop.lat, stop.lon]);
  return row.id;
}
async function disruption(trip: string, route: string, stop: string, kind: string, createdAt: Date, resolved: boolean) {
  const { rows: [entry] } = await owner.query<{ id: string }>(`INSERT INTO case_record (institution_id,kind,subject_id,opened_by,title,body)
    VALUES ($1,'transport_incident',$2,$2,$3,'Fictional disruption for an AURA test.') RETURNING id`, [institution, officeId, `Fictional ${tag}`]);
  ids.cases.push(entry.id);
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO transport_disruption (institution_id,trip_id,route_id,revision,stop_id,case_id,kind,created_by,created_at,state,resolution_at)
    VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [institution, trip, route, ids.stops[stop], entry.id, kind, officeId, createdAt, resolved ? "resolved" : "open", resolved ? new Date() : null]);
  return row.id;
}

const planStops = [["Cedar Depot", 0], ["Fern Square", 5], ["Amber Park", 10], ["Maple Court", 15], ["Plan Campus", 20]] as const;
const statusStops = [
  { label: "North Gate", lat: 12.25, lon: 76.62, offset: 0 }, { label: "Lake View", lat: 12.254, lon: 76.615, offset: 5 },
  { label: "Hill Road", lat: 12.258, lon: 76.61, offset: 10 }, { label: "Campus Main", lat: 12.262, lon: 76.605, offset: 15 },
];

before(async () => {
  assertLocal();
  faculty = await actor("faculty");
  for (const id of [officeId, ...riderIds])
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,$2,$3,true) ON CONFLICT DO NOTHING',
      [id, id === officeId ? "Fictional transport officer" : "Fictional rider", `${id}@nexus.example.invalid`]);
  office = { institution, account: officeId, role: "transport" };
  cleanups.push(await withMembership(office));
  for (const rider of riderIds.slice(0, 3)) cleanups.push(await withMembership({ institution, account: rider, role: "student" }));
  await ageRuns();

  // Catalog through the transport office's own services.
  ids.routeP = await changeTransportCatalog(office, { operation: "create-route", code: codes.plan, title: titles.plan, direction: "inbound" });
  await changeTransportCatalog(office, { operation: "publish-stops", route: ids.routeP, expected: 0,
    stops: planStops.map(([label, offset], j) => ({ label, offset, lat: 12.3 + 0.004 * j, lon: 76.7 })) });
  ids.routeS = await changeTransportCatalog(office, { operation: "create-route", code: codes.status, title: titles.status, direction: "inbound" });
  await changeTransportCatalog(office, { operation: "publish-stops", route: ids.routeS, expected: 0, stops: statusStops });
  ids.vehicleP = await changeTransportCatalog(office, { operation: "create-vehicle", title: buses.plan, seats: 4, capacity: 5 });
  ids.vehicleS = await changeTransportCatalog(office, { operation: "create-vehicle", title: buses.status, seats: 30, capacity: 35 });
  ids.vehicleM = await changeTransportCatalog(office, { operation: "create-vehicle", title: buses.spare, seats: 20, capacity: 25 });
  const schedule = (route: string, vehicle: string, weekday: number, departure: string) =>
    changeTransportCatalog(office, { operation: "create-schedule", route, vehicle, weekday, departure });
  const [p7, p8] = [await schedule(ids.routeP, ids.vehicleP, 1, "07:00"), await schedule(ids.routeP, ids.vehicleP, 1, "08:00")];
  const s = [];
  for (const time of ["05:00", "06:00", "07:00", "08:00", "09:00"]) s.push(await schedule(ids.routeS, ids.vehicleS, 2, time));
  for (const route of (await transportCatalog(office))!.routes.filter(r => r.id === ids.routeP || r.id === ids.routeS))
    for (const stop of route.stops) ids.stops[stop.label] = stop.id;

  // Route P: five completed trips with recorded boardings. Riders 1, 2 chose Fern Square; rider 3 chose Amber Park.
  for (const [rider, stop] of [[riderIds[0], "Fern Square"], [riderIds[1], "Fern Square"], [riderIds[2], "Amber Park"]])
    await owner.query("INSERT INTO transport_choice (institution_id,student_id,route_id,stop_id) VALUES ($1,$2,$3,$4)", [institution, rider, ids.routeP, ids.stops[stop]]);
  const planTrip = async (sched: string, day: string, time: string) => {
    const departure = new Date(`${day}T${time}:00+05:30`);
    return insertTrip({ schedule: sched, route: ids.routeP, vehicle: ids.vehicleP, day, departure, state: "completed",
      started: departure, ended: new Date(departure.getTime() + 40 * 60_000), seats: 4 });
  };
  const [r1, r2, r3, r4, r5] = riderIds;
  const d1 = await planTrip(p7, daysAgo(1), "07:00"), d2 = await planTrip(p7, daysAgo(2), "07:00"), d3 = await planTrip(p7, daysAgo(3), "07:00");
  for (const rider of [r1, r2, r4, r5]) { await ride(d1, ids.routeP, rider, "Fern Square"); await ride(d2, ids.routeP, rider, "Fern Square"); await ride(d3, ids.routeP, rider, "Fern Square"); }
  await ride(d1, ids.routeP, r3, "Amber Park");
  await ride(d3, ids.routeP, r3, "Fern Square");
  await ride(await planTrip(p8, daysAgo(1), "08:00"), ids.routeP, r1, "Fern Square");
  await ride(await planTrip(p8, daysAgo(2), "08:00"), ids.routeP, r2, "Fern Square");

  // Route S today: completed, running (fresh position at Lake View), late and future scheduled, and cancelled trips.
  const tA = await insertTrip({ schedule: s[0], route: ids.routeS, vehicle: ids.vehicleS, day: today, departure: minutes(-120), state: "completed",
    started: minutes(-119), ended: minutes(-80), seats: 30 });
  ids.tB = await insertTrip({ schedule: s[1], route: ids.routeS, vehicle: ids.vehicleS, day: today, departure: minutes(-20), state: "active", started: minutes(-18), seats: 30 });
  await insertTrip({ schedule: s[2], route: ids.routeS, vehicle: ids.vehicleS, day: today, departure: minutes(-30), state: "scheduled" });
  await insertTrip({ schedule: s[3], route: ids.routeS, vehicle: ids.vehicleS, day: today, departure: minutes(60), state: "scheduled" });
  await insertTrip({ schedule: s[4], route: ids.routeS, vehicle: ids.vehicleS, day: today, departure: minutes(-60), state: "cancelled", ended: minutes(-70) });
  const latest = await position(ids.tB, ids.vehicleS, statusStops[1], new Date(base.getTime() - 5_000));
  await owner.query("INSERT INTO transport_latest_position (institution_id,trip_id,position_id) VALUES ($1,$2,$3)", [institution, ids.tB, latest]);
  ids.disruptionOpen = await disruption(ids.tB, ids.routeS, "Lake View", "heavy_traffic", minutes(-10), false);
  ids.disruptionClosed = await disruption(tA, ids.routeS, "North Gate", "puncture", minutes(-100), true);
  await owner.query(`INSERT INTO transport_disruption_notice (institution_id,disruption_id,sequence,stage,body_en,body_kn,aboard_en,aboard_kn,published_by,published_at)
    VALUES ($1,$2,1,'initial','Fictional notice','Fictional notice','Fictional notice','Fictional notice',$3,$4)`, [institution, ids.disruptionOpen, officeId, minutes(-9)]);
  await owner.query(`INSERT INTO transport_disruption_receipt (institution_id,disruption_id,notice_sequence,student_id,locale,audience,read_at)
    VALUES ($1,$2,1,$3,'en','waiting',clock_timestamp()),($1,$2,1,$4,'en','waiting',NULL)`, [institution, ids.disruptionOpen, r1, r2]);
  await owner.query("UPDATE transport_disruption SET latest_sequence=1 WHERE institution_id=$1 AND id=$2", [institution, ids.disruptionOpen]);

  // Route S yesterday: one completed trip with four accepted positions, arriving 3 to 4 minutes behind the timetable.
  const d0 = new Date(base.getTime() - 86_400_000);
  ids.etaTrip = await insertTrip({ schedule: s[0], route: ids.routeS, vehicle: ids.vehicleS, day: daysAgo(1), departure: d0, state: "completed",
    started: d0, ended: new Date(d0.getTime() + 30 * 60_000), seats: 30 });
  for (const [index, offset] of [1, 8, 14, 19].entries()) await position(ids.etaTrip, ids.vehicleS, statusStops[index], new Date(d0.getTime() + offset * 60_000));
  await ride(ids.etaTrip, ids.routeS, r1, "North Gate", false);
  await owner.query("INSERT INTO transport_eta_feedback (institution_id,trip_id,student_id,accurate) VALUES ($1,$2,$3,false)", [institution, ids.etaTrip, r1]);

  // Maintenance: the plan bus has an open fault, the spare bus was serviced ten days ago, the status bus has nothing recorded.
  await owner.query("INSERT INTO transport_maintenance (institution_id,vehicle_id,opened_by,summary,recorded_at) VALUES ($1,$2,$3,'Brake noise on the left side',clock_timestamp()-interval '10 days')",
    [institution, ids.vehicleP, officeId]);
  await owner.query(`INSERT INTO transport_maintenance (institution_id,vehicle_id,opened_by,summary,recorded_at,service_on,cleared_by,cleared_at,clearance_note)
    VALUES ($1,$2,$3,'Oil change due',clock_timestamp()-interval '11 days',$4::date,$3,clock_timestamp()-interval '10 days','Oil and filter changed')`,
    [institution, ids.vehicleM, officeId, daysAgo(10)]);
});

after(async () => {
  try {
    await ageRuns();
    const trips = ids.trips;
    await owner.query("DELETE FROM transport_eta_feedback WHERE institution_id=$1 AND trip_id=ANY($2)", [institution, trips]);
    const disruptions = "SELECT id FROM transport_disruption WHERE institution_id=$1 AND trip_id=ANY($2)";
    await owner.query(`DELETE FROM transport_disruption_receipt WHERE institution_id=$1 AND disruption_id IN (${disruptions})`, [institution, trips]);
    await owner.query(`DELETE FROM transport_disruption_notice WHERE institution_id=$1 AND disruption_id IN (${disruptions})`, [institution, trips]);
    for (const table of ["transport_disruption", "transport_latest_position", "transport_position", "transport_boarding", "transport_trip_rider"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=ANY($2)`, [institution, trips]);
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [institution, ids.cases]);
    await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=ANY($2)", [institution, trips]);
    await owner.query("DELETE FROM transport_maintenance WHERE institution_id=$1 AND vehicle_id=ANY($2)", [institution, [ids.vehicleP, ids.vehicleS, ids.vehicleM].filter(Boolean)]);
    await clearTransportFixture(owner, [codes.plan, codes.status], Object.values(buses), { account: officeId, granted: false });
    for (const cleanup of cleanups) await cleanup();
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

async function refusals(agent: string, input: Record<string, unknown>) {
  await assert.rejects(run(faculty, agent, input), /unavailable/);
  await assert.rejects(run({ ...office, role: "student" }, agent, input), /unavailable/);
  await assert.rejects(run({ ...office, institution: fixtures.otherInstitution }, agent, input), /unavailable/);
  await assert.rejects(run(office, agent, { ...input, approved: true }), /Unrecognized/);
}
/** What the preview shows, without the workspace links (their query carries the workspace's own id by design). */
const shown = (preview: Parameters<typeof previewText>[0]) => previewText(JSON.parse(JSON.stringify(preview, (key, value) => (key === "href" ? undefined : value))));
const texts = (section: { items: { title: string; detail: string }[] }) => section.items.map(item => `${item.title} | ${item.detail}`);

test("AGCP-001 proposes removing an unused stop, merging a quiet one and adding a trip at the overloaded departure", async () => {
  const answer = await run(office, "aura.campus.route-planning", { route: ids.routeP });
  assert.equal(answer.state, "answered");
  assert.equal(answer.mode, "deterministic");
  assert.deepEqual(answer.tools, ["read_route_catalog", "read_stop_demand", "read_trip_loads", "read_route_screening"]);
  const { preview } = answer;
  assert.equal(preview.summary, `${codes.plan} ${titles.plan}: 3 proposed changes from 5 completed trips in the last 30 days. Nothing has been changed.`);
  assert.deepEqual(preview.sections[0].items.map(item => item.title),
    ["Merge the stop Amber Park into Fern Square", "Remove the stop Maple Court", "Add a trip near 7:00 AM or use a larger bus"]);
  assert.equal(preview.sections[0].items[0].detail,
    "1 boarding on 5 completed trips (0.2 a trip) and 1 current rider. Fern Square had 15 boardings and is 5 minutes away by the timetable.");
  assert.match(preview.sections[0].items[2].detail, /^2 of 3 trips at 7:00 AM carried more riders than seats and 3 were at least 90% full \(highest 5 riders for 4 seats\)/);
  assert.deepEqual(texts(preview.sections[1]), [
    "1. Cedar Depot | 0 current riders chose this stop · 0 boardings on completed trips",
    "2. Fern Square | 2 current riders chose this stop · 15 boardings on completed trips",
    "3. Amber Park | 1 current rider chose this stop · 1 boarding on completed trips",
    "4. Maple Court | 0 current riders chose this stop · 0 boardings on completed trips",
    "5. Plan Campus | 0 current riders chose this stop · 0 boardings on completed trips",
  ]);
  assert.deepEqual(texts(preview.sections[2]), ["7:00 AM departure | 3 trips · 14 riders in 12 seats (117%) · highest 5", "8:00 AM departure | 2 trips · 2 riders in 8 seats (25%) · highest 1"]);
  assert.ok(preview.sections[0].items.every(item => item.href === `/transport?institution=${institution}&role=transport`));
  assert.ok(preview.sources.includes("Rider stop choices") && preview.assumptions?.length);
  assert.doesNotMatch(shown(preview), plain);
  assert.doesNotMatch(previewText(preview), /Fictional rider/);
  await refusals("aura.campus.route-planning", { route: ids.routeP });
  await assert.rejects(run(office, "aura.campus.route-planning", { route: randomUUID() }), /unavailable/);
  await assert.rejects(run(office, "aura.campus.route-planning", { route: ids.routeP, days: 3 }));
});

test("AGCP-002 reports each trip's recorded state, position age and open disruptions, and leaves unknowns unknown", async () => {
  const answer = await run(office, "aura.campus.transport-status", { route: ids.routeS });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_trip_status"]);
  const { preview } = answer;
  assert.match(preview.summary, /: 5 trips, 1 running, 2 not started \(1 past departure\), 2 finished; 1 open disruption\.$/);
  const trip = `${codes.status} ${titles.status} · ${buses.status} (fictional simulation)`;
  assert.deepEqual(texts(preview.sections[0]), [`${trip} | Delayed: heavy traffic reported · departure ${hhmm(minutes(-20))} · started on time · last position less than a minute ago · about 15 minutes behind the timetable by that position`]);
  assert.deepEqual(texts(preview.sections[1]), [
    `${trip} | Not started · departure ${hhmm(minutes(-30))}, 30 minutes ago · no start recorded`, `${trip} | Not started yet · departure ${hhmm(minutes(60))}`]);
  assert.deepEqual(texts(preview.sections[2]), [
    `${trip} | Completed · departure ${hhmm(minutes(-120))} · started on time · ended ${hhmm(minutes(-80))}`, `${trip} | Cancelled · departure ${hhmm(minutes(-60))}`]);
  assert.deepEqual(texts(preview.sections[3]), [`${buses.status}: flat tyre | Closed · reported ${hhmm(minutes(-100))}`, `${buses.status}: heavy traffic | Open · reported ${hhmm(minutes(-10))}`]);
  assert.equal(preview.sections[0].items[0].tone, "attention");
  assert.doesNotMatch(shown(preview), plain);
  const other = await run(office, "aura.campus.transport-status", { route: ids.routeS, day: "2026-01-07" });
  assert.match(other.preview.summary, /: 0 trips, 0 running, 0 not started, 0 finished; 0 open disruptions\.$/);
  assert.equal(other.preview.sections[0].empty, "No trip is running.");
  await refusals("aura.campus.transport-status", {});
  await assert.rejects(run(office, "aura.campus.transport-status", { day: "tomorrow" }), /Use a date/);
});

test("AGCP-003 drafts rider update wording for an open recorded disruption, shows counts only and sends nothing", async () => {
  const notices = async () => Number((await owner.query("SELECT count(*) FROM transport_disruption_notice WHERE institution_id=$1 AND disruption_id=$2",
    [institution, ids.disruptionOpen])).rows[0].count);
  const answer = await run(office, "aura.campus.delay-communication", { incident: ids.disruptionOpen, update_in: 20, waiting: "wait_at_stop" });
  assert.equal(answer.state, "answered");
  assert.equal(answer.action, null);
  assert.deepEqual(answer.tools, ["read_disruptions"]);
  const { preview } = answer;
  const promised = preview.assumptions![0].match(/by (\d{1,2}:\d{2} [AP]M) IST/)![1];
  assert.equal(preview.summary, `Draft update for riders of ${buses.status} near Lake View (heavy traffic), promising the next update by ${promised} IST. Nothing has been sent.`);
  const body = preview.draft!.body;
  assert.equal(preview.draft!.title, `Rider update: ${buses.status} near Lake View`);
  assert.ok(body.includes(`Riders waiting at stops (English): Sorry for the disruption. Near Lake View, ${buses.status} is delayed by heavy traffic. This may change your pickup. We'll update you by ${promised} IST. Please wait at your stop.`));
  assert.ok(body.includes(`Riders on the bus (English): Sorry for the disruption. Near Lake View, ${buses.status} is delayed by heavy traffic. This may delay the rest of your ride. We'll update you by ${promised} IST. Please follow transport staff directions.`));
  assert.match(body, /Riders waiting at stops \(Kannada\): ಅಡಚಣೆಗೆ ಕ್ಷಮಿಸಿ\./);
  assert.deepEqual(texts(preview.sections[1]).map(line => line.replace(/Published .* ·/, "Published ·")), ["Notice 1: first notice | Published · read by 1 of 2 riders"]);
  assert.doesNotMatch(previewText(preview), /Fictional rider/);
  assert.doesNotMatch(shown(preview), plain);
  assert.equal(await notices(), 1, "nothing was published");
  const staff = await run(office, "aura.campus.delay-communication", { incident: ids.disruptionOpen });
  assert.match(staff.preview.draft!.body, /Riders waiting at stops \(English\): .*Please follow transport staff directions\./);
  await assert.rejects(run(office, "aura.campus.delay-communication", { incident: ids.disruptionClosed }), /closed/);
  await assert.rejects(run(office, "aura.campus.delay-communication", { incident: randomUUID() }), /unavailable/);
  await refusals("aura.campus.delay-communication", { incident: ids.disruptionOpen });
});

test("AGCP-004 replays arrival estimates from recorded positions and measures error by route and stop", async () => {
  const answer = await run(office, "aura.campus.eta-analysis", { route: ids.routeS });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_trip_tracks", "read_timing_feedback"]);
  const { preview } = answer;
  assert.equal(preview.summary, "6 replayed estimates over 1 trip: off by 1.7 min on average, 67% within 2 minutes and 100% within 5 minutes.");
  const route = `${codes.status} ${titles.status}`;
  assert.deepEqual(texts(preview.sections[0]), [`${route} | 6 estimates · off by 1.7 min on average · buses arrived 1.7 min later than estimated on average · 67% within 2 min · 100% within 5 min · the timetable alone was off by 3.7 min`]);
  assert.deepEqual(texts(preview.sections[1]), [
    `${route} · Hill Road | Off by 2.0 min on average over 2 estimates · buses arrived 2.0 min later than estimated on average`,
    `${route} · Lake View | Off by 2.0 min on average over 1 estimate · buses arrived 2.0 min later than estimated on average`,
    `${route} · Campus Main | Off by 1.3 min on average over 3 estimates · buses arrived 1.3 min later than estimated on average`,
  ]);
  assert.deepEqual(texts(preview.sections[2]), [`${titles.status} | 0 of 1 rider said the estimate was accurate`]);
  assert.doesNotMatch(shown(preview), plain);
  const planned = await run(office, "aura.campus.eta-analysis", { route: ids.routeP, days: 3 });
  assert.equal(planned.preview.summary, "No trip in this period has enough position records to measure arrival estimates.");
  await assert.rejects(run(office, "aura.campus.eta-analysis", { days: 8 }));
  await refusals("aura.campus.eta-analysis", {});
});

test("AGCP-005 summarizes trip occupancy against seats and permitted capacity from counts only", async () => {
  const answer = await run(office, "aura.campus.capacity-monitoring", { route: ids.routeP });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_trip_loads"]);
  const { preview } = answer;
  assert.equal(preview.summary, "5 started trips in the last 14 days: 3 at or above 90% of seats, 2 with more riders than seats, none above permitted capacity.");
  assert.deepEqual(preview.sections[0].items.map(item => item.detail), [
    `5 riders boarded for 4 seats (125%), permitted capacity 5 · ${buses.plan}`, `5 riders boarded for 4 seats (125%), permitted capacity 5 · ${buses.plan}`,
    `4 riders boarded for 4 seats (100%), permitted capacity 5 · ${buses.plan}`]);
  assert.match(preview.sections[0].items[0].title, new RegExp(`^${codes.plan} ${titles.plan} · .* 7:00 AM$`));
  assert.deepEqual(texts(preview.sections[1]), [`${codes.plan} ${titles.plan} | 5 trips · 16 boardings in 20 seats (80%) · highest 5`]);
  assert.deepEqual(texts(preview.sections[2]), ["7:00 AM to 7:59 AM | 3 trips · 14 boardings in 12 seats (117%)", "8:00 AM to 8:59 AM | 2 trips · 2 boardings in 8 seats (25%)"]);
  assert.doesNotMatch(previewText(preview), /Fictional rider|aura-transport-rider/);
  assert.doesNotMatch(shown(preview), plain);
  const strict = await run(office, "aura.campus.capacity-monitoring", { route: ids.routeP, threshold: 110 });
  assert.match(strict.preview.summary, /: 2 at or above 110% of seats, 2 with more riders than seats/);
  await refusals("aura.campus.capacity-monitoring", {});
});

test("AGCP-006 lists open and unrecorded faults and buses due, and saves one open maintenance record only after confirmation", async () => {
  const records = async (vehicle: string) => (await owner.query<{ id: string; summary: string }>(
    "SELECT id,summary FROM transport_maintenance WHERE institution_id=$1 AND vehicle_id=$2 AND cleared_at IS NULL", [institution, vehicle])).rows;
  const agent = "aura.campus.maintenance-coordination";

  // The status bus has a flat tyre reported today and nothing recorded since.
  const first = await run(office, agent, { vehicle: ids.vehicleS });
  assert.equal(first.state, "awaiting_approval");
  assert.equal(first.action, "maintenance_request");
  assert.deepEqual(first.tools, ["read_maintenance"]);
  const { preview } = first;
  const mine = (section: number) => texts(preview.sections[section]).filter(line => line.includes(tag));
  assert.deepEqual(mine(0), [`${buses.plan}: Brake noise on the left side | Open 10 days`]);
  assert.deepEqual(mine(1).map(line => line.replace(/Reported .* ·/, "Reported ·")),
    [`${buses.status}: flat tyre near North Gate | Reported · no maintenance record opened for this bus since`]);
  assert.deepEqual(mine(2), [`${buses.plan} | No service on record`, `${buses.status} | No service on record`]);
  const proposal = `Check after a flat tyre reported near North Gate on ${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(minutes(-100))}.`;
  assert.deepEqual(preview.draft, { title: `Maintenance record for ${buses.status}`, body: proposal });
  assert.match(preview.summary, new RegExp(`Prepared a maintenance record for ${buses.status}\\.$`));
  assert.doesNotMatch(shown(preview), plain);
  assert.equal((await records(ids.vehicleS)).length, 0, "nothing is saved before confirmation");
  const ref = await confirm(office, first.id);
  const saved = await records(ids.vehicleS);
  assert.equal(saved.length, 1);
  assert.equal(ref, saved[0].id);
  assert.equal(saved[0].summary, proposal);
  assert.ok((await maintenanceDesk(office)).items.some(item => item.id === ref && item.vehicle === buses.status && item.summary === proposal && item.service === null));
  assert.equal(await confirm(office, first.id), ref, "a repeated confirmation returns the same record");
  assert.equal((await records(ids.vehicleS)).length, 1);

  // A bus that already has an open record gets no new one.
  const open = await run(office, agent, { vehicle: ids.vehicleP });
  assert.equal(open.preview.draft, undefined);
  assert.match(open.preview.sections[3].items[0].detail, /already has an open maintenance record/);
  await assert.rejects(confirm(office, open.id), /no maintenance record to save/);
  assert.equal(await cancel(office, open.id), null);
  assert.equal((await records(ids.vehicleP)).length, 1);

  // A typed fault for the spare bus, cancelled: nothing is saved.
  const typed = await run(office, agent, { vehicle: ids.vehicleM, summary: "Replace the wiper blades" });
  assert.equal(typed.preview.draft?.body, "Replace the wiper blades");
  assert.ok(!texts(typed.preview.sections[2]).some(line => line.startsWith(buses.spare)), "serviced ten days ago, not due");
  assert.equal(await cancel(office, typed.id), null);
  assert.equal((await records(ids.vehicleM)).length, 0);
  await assert.rejects(confirm(office, typed.id), /unavailable|no longer waiting/);

  await assert.rejects(run(office, agent, { vehicle: randomUUID() }), /unavailable/);
  await refusals(agent, { vehicle: ids.vehicleS });
});
