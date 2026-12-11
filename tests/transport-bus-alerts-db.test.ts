// Bus alerts against PostgreSQL: the 15/10/5/2 minute countdown from a live trip's fresh position reaches the trip's own
// student, the bus-list student and teacher on a bus linked to that route (stop matched by name), once per threshold, and
// stops for a stale position or a breakdown; a published bus notice reaches every rider once, in the app and as a queued
// phone alert (never for a rider who turned Transport phone alerts off). No phone is contacted: the fictional accounts have
// no phone subscription. Every name is invented.
import "../scripts/environment";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db, transaction } from "../lib/db";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { changeTransportTrip } from "../lib/transport/trips";
import { changeDisruption } from "../lib/transport/disruptions";
import { recordCountdownAlerts } from "../lib/transport/bus-alerts";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8), code = `ALERT-${tag}`, title = `Fictional alert bus ${tag}`, busCode = `A${tag}`;
const priorLive = process.env.NEXUS_TRANSPORT_LIVE_ENABLED;
const people: string[] = [];
let office: Awaited<ReturnType<typeof grantFakeTransportOffice>> | undefined;
let trip: string | null = null;

async function person(name: string, role: "student" | "faculty" | "driver") {
  const id = `bus-alerts-${randomUUID()}`;
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)`, [id, `${name} ${tag}`, `${id}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,$3)", [f.institution, id, role]);
  // A student counts as a rider while on a class of an active department.
  if (role === "student") await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [f.institution, f.offering, id]);
  people.push(id);
  return id;
}

before(() => { process.env.NEXUS_TRANSPORT_LIVE_ENABLED = "true"; });
after(async () => {
  if (priorLive === undefined) delete process.env.NEXUS_TRANSPORT_LIVE_ENABLED; else process.env.NEXUS_TRANSPORT_LIVE_ENABLED = priorLive;
  try {
    if (people.length) {
      await owner.query("DELETE FROM push_message WHERE institution_id=$1 AND account_id=ANY($2::text[])", [f.institution, people]);
      await owner.query("DELETE FROM notification WHERE institution_id=$1 AND recipient_id=ANY($2::text[])", [f.institution, people]);
    }
    if (trip) {
      const incidents = (await owner.query<{ id: string; case_id: string }>("SELECT id,case_id FROM transport_disruption WHERE institution_id=$1 AND trip_id=$2", [f.institution, trip])).rows;
      for (const d of incidents) {
        for (const table of ["transport_disruption_receipt", "transport_disruption_notice", "transport_update_warning"])
          await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id=$2`, [f.institution, d.id]);
        await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2", [f.institution, d.id]);
        await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2", [f.institution, d.case_id]);
      }
      await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2", [f.institution, trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2", [f.institution, trip]);
    }
    const bus = "SELECT id FROM transport_bus WHERE institution_id=$1 AND code=$2";
    await owner.query(`DELETE FROM transport_bus_rider WHERE institution_id=$1 AND bus_id IN (${bus})`, [f.institution, busCode]);
    await owner.query(`DELETE FROM transport_bus_stop WHERE institution_id=$1 AND bus_id IN (${bus})`, [f.institution, busCode]);
    await owner.query("DELETE FROM transport_bus WHERE institution_id=$1 AND code=$2", [f.institution, busCode]);
    if (people.length) {
      await owner.query("DELETE FROM transport_rider_preference WHERE institution_id=$1 AND student_id=ANY($2::text[])", [f.institution, people]);
      await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=ANY($2::text[])", [f.institution, people]);
      await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2::text[])", [f.institution, people]);
    }
    if (office) await clearTransportFixture(owner, [code], [title], office);
  } finally { await Promise.all([db.end(), owner.end()]); }
});

test("countdown and notices reach the trip's riders and the bus list's riders, once each", async () => {
  office = await grantFakeTransportOffice(owner);
  const transport: Scope = { institution: f.institution, account: office.account, role: "transport" };
  const stops = fictionalTransportRoutes[0].stops;
  const route = await changeTransportCatalog(transport, { operation: "create-route", code, title, direction: "inbound" });
  await changeTransportCatalog(transport, { operation: "publish-stops", route, expected: 0, stops });
  const vehicle = await changeTransportCatalog(transport, { operation: "create-vehicle", title, seats: 30, capacity: 34 });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
  const schedule = await changeTransportCatalog(transport, { operation: "create-schedule", route, vehicle, weekday, departure: "07:20" });
  const driver = await person("Sam Driver", "driver");
  trip = await changeTransportTrip(transport, { operation: "create-trip", schedule, day: today, mode: "live", driver });
  await changeTransportTrip(transport, { operation: "start-trip", trip });
  const routeStops = (await owner.query<{ stop_id: string; label: string; revision: number }>(
    "SELECT stop_id,label,revision FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 ORDER BY stop_order", [f.institution, route])).rows;

  // Riders: Tara on the trip itself (stop 3), and on the bus list of a bus linked to this route: Kiran (student, stop 4,
  // written differently), Prof. Vela (teacher, stop 2), and Ishan (stop 2) who turned arrival reminders and phone alerts off.
  const tara = await person("Tara Wynn", "student"), kiran = await person("Kiran Holt", "student");
  const vela = await person("Prof. Vela Marr", "faculty"), ishan = await person("Ishan Rook", "student");
  await owner.query("INSERT INTO transport_trip_rider(institution_id,trip_id,student_id,route_id,revision,stop_id) VALUES($1,$2,$3,$4,$5,$6)",
    [f.institution, trip, tara, route, routeStops[2].revision, routeStops[2].stop_id]);
  await owner.query("INSERT INTO transport_rider_preference(institution_id,student_id,phone_alerts,notice_language,arrival_reminders) VALUES($1,$2,false,'en',false)",
    [f.institution, ishan]);
  const { rows: [bus] } = await owner.query<{ id: string }>("INSERT INTO transport_bus(institution_id,code,area,route_id) VALUES($1,$2,'North side',$3) RETURNING id",
    [f.institution, busCode, route]);
  const stopOf = async (order: number, label: string) => (await owner.query<{ id: string }>(
    "INSERT INTO transport_bus_stop(institution_id,bus_id,stop_order,label) VALUES($1,$2,$3,$4) RETURNING id", [f.institution, bus.id, order, label])).rows[0].id;
  const second = await stopOf(1, routeStops[1].label.toUpperCase()), fourth = await stopOf(2, ` ${routeStops[3].label.toLowerCase()} `);
  for (const [account, kind, stop] of [[kiran, "student", fourth], [vela, "faculty", second], [ishan, "student", second]])
    await owner.query("INSERT INTO transport_bus_rider(institution_id,bus_id,stop_id,name,kind,account_id,source) VALUES($1,$2,$3,'Listed rider',$4,$5,'sheet')",
      [f.institution, bus.id, stop, kind, account]);

  const at = (stop: number, ageSeconds = 0) => {
    const now = new Date();
    return { now, fix: { lat: stops[stop].lat, lon: stops[stop].lon, observedAt: new Date(now.getTime() - ageSeconds * 1000).toISOString() } };
  };
  const countdown = async (stop: number, ageSeconds = 0) => {
    const { now, fix } = at(stop, ageSeconds);
    return transaction(c => recordCountdownAlerts(c, f.institution, trip!, fix, now));
  };
  const sent = async () => (await owner.query<{ account_id: string; threshold: number }>(
    "SELECT account_id,threshold FROM transport_bus_countdown WHERE institution_id=$1 AND trip_id=$2", [f.institution, trip])).rows
    .map(r => `${r.account_id === tara ? "tara" : r.account_id === kiran ? "kiran" : r.account_id === vela ? "vela" : "ishan"}:${r.threshold}`).sort();
  const inbox = async (account: string) => (await owner.query<{ title: string }>(
    "SELECT title FROM notification WHERE institution_id=$1 AND recipient_id=$2 AND kind='bus_eta' ORDER BY created_at", [f.institution, account])).rows.map(r => r.title);

  // A position older than 30 seconds is not fresh: no countdown, nothing guessed.
  assert.deepEqual(await countdown(0, 45), []);
  assert.deepEqual(await sent(), []);

  // The bus at the first stop (stops are 5 minutes apart): Vela 5, Tara 10, Kiran 15; Ishan turned reminders off.
  const first = await countdown(0);
  assert.equal(first.length, 3, "one phone alert each, queued for the wake-up after commit");
  assert.deepEqual(await sent(), ["kiran:15", "tara:10", "vela:5"].sort());
  assert.match((await inbox(tara))[0], new RegExp(`^${title}: about 10 min to ${routeStops[2].label} · Expected at`));
  assert.match((await inbox(kiran))[0], new RegExp(`^${busCode}: about 15 min to  ?${routeStops[3].label.toLowerCase()}`, "i"));
  assert.deepEqual(await inbox(ishan), []);
  const phones = (await owner.query<{ account_id: string; url: string; kind: string; phone_state: string }>(
    "SELECT account_id,url,kind,phone_state FROM push_message WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, first])).rows;
  assert.ok(phones.every(p => p.kind === "bus" && p.phone_state === "waiting"));
  assert.equal(phones.find(p => p.account_id === vela)?.url, `/transport?institution=${f.institution}&role=faculty#bus-alerts`);

  // The same place again: every threshold already sent.
  assert.deepEqual(await countdown(0), []);
  // At the second stop: Vela's bus is there (2), Tara 5, Kiran 10.
  await countdown(1);
  assert.deepEqual(await sent(), ["kiran:15", "kiran:10", "tara:10", "tara:5", "vela:5", "vela:2"].sort());
  assert.match((await inbox(vela)).at(-1)!, /is arriving at .* now/);

  // A breakdown stops the countdown; the notice itself reaches every rider once, in the app.
  const incident = await changeDisruption(transport, { operation: "open-disruption", trip, kind: "breakdown", stop: routeStops[1].stop_id, clock: "update",
    when: new Date(Date.now() + 120_000).toISOString(), action: "wait_at_stop" });
  const told = (await owner.query<{ recipient_id: string; title: string }>(
    "SELECT recipient_id,title FROM notification WHERE institution_id=$1 AND kind='bus' AND entity_id=$2 ORDER BY recipient_id", [f.institution, incident])).rows;
  assert.deepEqual(told.map(r => r.recipient_id).sort(), [tara, kiran, vela, ishan].sort(), "the trip's rider and every bus-list rider, once each");
  assert.ok(told.every(r => r.title.startsWith("Bus update: Breakdown")));
  const noticePhones = (await owner.query<{ account_id: string }>(
    "SELECT DISTINCT account_id FROM push_message WHERE institution_id=$1 AND kind='bus' AND title LIKE 'Bus update:%' AND account_id=ANY($2::text[])",
    [f.institution, people])).rows.map(r => r.account_id).sort();
  assert.deepEqual(noticePhones, [tara, kiran, vela].sort(), "a phone alert each, except the rider who turned Transport phone alerts off");
  assert.deepEqual(await countdown(2), [], "no countdown while the bus is broken down");
});
