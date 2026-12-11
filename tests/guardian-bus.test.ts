// covers: Design Bible row 147 (guardian map with freshness), GU-010 limits
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import {
  acceptGuardianInvitation, checkGuardianIdentity, grantGuardianAccess, inviteGuardian, leaveGuardianLink, recordGuardianPolicyApproval,
  revokeGuardianGrant, type GuardianActor,
} from "../lib/guardian";
import { guardianBusMap, guardianBusView } from "../lib/transport/guardian-map";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { demoEmail, fixtures } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

// Fictional people, places and trips only.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const code = `GB-${tag}`, bus = `Guardian map bus ${tag}`;
const decisions: string[] = [];
const people: string[] = [];
const state = { trip: "", route: "", vehicle: "", stops: [] as { id: string }[] };
let office: { account: string; granted: boolean };
let admin: Scope;
let asha: Scope, bina: Scope, chitra: Scope;
const notShared = (run: () => Promise<unknown>) =>
  assert.rejects(async () => run(), (e: unknown) => e instanceof WorkflowError && /not available/.test((e as Error).message));
const previousFlag = process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED;

async function newPerson(name: string, student: boolean): Promise<{ id: string; email: string; name: string }> {
  const id = `gbus-${tag}-${people.length}`;
  const email = `${id}@nexus.example.invalid`;
  await owner.query('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())', [id, name, email]);
  if (student) {
    // A current student: a membership and a place on the seeded course (an active department), removed after the run.
    await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, id]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, fixtures.offering, id]);
  }
  people.push(id);
  return { id, email, name };
}
async function activeLink(student: Scope, guardian: { id: string; email: string; name: string }) {
  const link = await inviteGuardian(student, { email: guardian.email, relationship: "parent" });
  await acceptGuardianInvitation(guardian, { link, name: guardian.name });
  await checkGuardianIdentity(admin, { link, evidence: "government_photo_id", outcome: "verified" });
  return link;
}
async function guardianWith(student: Scope, types: ("transport" | "attendance")[]) {
  const person = await newPerson("", false);
  const link = await activeLink(student, { ...person, name: "Fictional Parent" });
  const grant = await grantGuardianAccess(student, { link, types, purpose: "Pickup planning", days: 30 });
  return { actor: { id: person.id, email: person.email } as GuardianActor, link, grant };
}
/** Puts the trip in a state the driver and office would: started with its riders, or ended with riders released. */
async function setTrip(phase: "scheduled" | "active" | "completed" | "cancelled") {
  if (phase === "scheduled") {
    await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2", [i, state.trip]);
    await owner.query("UPDATE transport_trip SET state='scheduled',started_at=NULL,ended_at=NULL WHERE institution_id=$1 AND id=$2", [i, state.trip]);
  } else if (phase === "active") {
    await owner.query("UPDATE transport_trip SET state='active',started_at=now()-interval '10 minutes',ended_at=NULL WHERE institution_id=$1 AND id=$2", [i, state.trip]);
    await owner.query(`INSERT INTO transport_trip_rider (institution_id,trip_id,student_id,route_id,revision,stop_id)
      SELECT institution_id,$2,student_id,route_id,1,stop_id FROM transport_choice WHERE institution_id=$1 AND route_id=$3
      ON CONFLICT (institution_id,trip_id,student_id) DO UPDATE SET released_at=NULL`, [i, state.trip, state.route]);
  } else {
    await owner.query("UPDATE transport_trip SET state=$3,ended_at=now() WHERE institution_id=$1 AND id=$2", [i, state.trip, phase]);
    await owner.query("UPDATE transport_trip_rider SET released_at=now() WHERE institution_id=$1 AND trip_id=$2 AND released_at IS NULL", [i, state.trip]);
  }
}
/** A simulated bus fix, as the simulator would record it, `seconds` old, between the first and second stop. */
async function busAt(seconds: number) {
  await owner.query("DELETE FROM transport_latest_position WHERE institution_id=$1 AND trip_id=$2", [i, state.trip]);
  const { rows: [fix] } = await owner.query(`INSERT INTO transport_position (institution_id,trip_id,vehicle_id,source,observed_at,received_at,latitude,longitude)
    VALUES ($1,$2,$3,'simulated',now()-make_interval(secs=>$4),now()-make_interval(secs=>$4),12.305,76.605) RETURNING id`, [i, state.trip, state.vehicle, seconds]);
  await owner.query("INSERT INTO transport_latest_position (institution_id,trip_id,position_id) VALUES ($1,$2,$3)", [i, state.trip, fix.id]);
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED = "true";
  const { rows: [a] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]);
  admin = { institution: i, account: a.id, role: "admin" };
  decisions.push(await recordGuardianPolicyApproval(admin, { approvedBy: "Fictional Principal",
    approvedOn: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date()), version: "NEXUS-GU-PROPOSAL-1",
    reference: `Fictional governing body minute ${tag}` }));
  const scope = async (name: string): Promise<Scope> => ({ institution: i, account: (await newPerson(name, true)).id, role: "student" });
  [asha, bina, chitra] = [await scope(`Map rider A ${tag}`), await scope(`Map rider B ${tag}`), await scope(`Map student C ${tag}`)];
  office = await grantFakeTransportOffice(owner);
  const transport: Scope = { institution: i, account: office.account, role: "transport" };
  state.route = await changeTransportCatalog(transport, { operation: "create-route", code, title: `Map line ${tag}`, direction: "inbound" });
  await changeTransportCatalog(transport, { operation: "publish-stops", route: state.route, expected: 0, stops: [
    { label: `First stop ${tag}`, offset: 0, lat: 12.3, lon: 76.6 }, { label: `Rider B stop ${tag}`, offset: 10, lat: 12.31, lon: 76.61 },
    { label: `College gate ${tag}`, offset: 25, lat: 12.32, lon: 76.62 }] });
  state.vehicle = await changeTransportCatalog(transport, { operation: "create-vehicle", title: bus, seats: 30, capacity: 35 });
  const schedule = await changeTransportCatalog(transport, { operation: "create-schedule", route: state.route, vehicle: state.vehicle, weekday: 3, departure: "07:00" });
  state.stops = (await transportCatalog(transport))!.routes.find(r => r.id === state.route)!.stops;
  // A picks up at the first stop, B at the second. C chose no bus.
  await owner.query("INSERT INTO transport_choice (institution_id,student_id,route_id,stop_id) VALUES ($1,$2,$3,$4),($1,$5,$3,$6)",
    [i, asha.account, state.route, state.stops[0].id, bina.account, state.stops[1].id]);
  const { rows: [trip] } = await owner.query(`INSERT INTO transport_trip (institution_id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,state,created_by)
    VALUES ($1,$2,$3,1,$4,(now() AT TIME ZONE 'Asia/Kolkata')::date,now()-interval '10 minutes','simulated','scheduled',$5) RETURNING id`,
  [i, schedule, state.route, state.vehicle, office.account]);
  state.trip = trip.id;
});

after(async () => {
  try {
    if (previousFlag === undefined) delete process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED; else process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED = previousFlag;
    const links = "SELECT id FROM guardian_link WHERE student_id=ANY($1)";
    await owner.query(`DELETE FROM guardian_grant WHERE link_id IN (${links})`, [people]);
    await owner.query("DELETE FROM guardian_link WHERE student_id=ANY($1)", [people]);
    await owner.query("DELETE FROM guardian_policy_decision WHERE id=ANY($1)", [decisions]);
    await owner.query("DELETE FROM transport_latest_position WHERE institution_id=$1 AND trip_id=$2", [i, state.trip || null]);
    await owner.query("DELETE FROM transport_position WHERE institution_id=$1 AND trip_id=$2", [i, state.trip || null]);
    await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2", [i, state.trip || null]);
    await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2", [i, state.trip || null]);
    if (office) await clearTransportFixture(owner, [code], [bus], office);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=ANY($2)", [i, people]);
    await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [people]);
  } finally {
    await Promise.all([db.end(), owner.end()]);
  }
});

test("row 147: a guardian with the transport grant sees the bus only while the student's trip is running", async () => {
  const g = await guardianWith(asha, ["transport"]);
  await setTrip("scheduled");
  await busAt(5);
  assert.equal(await guardianBusMap(g.actor, g.link), null, "before departure: no position, only the status card");

  await setTrip("active");
  await busAt(10);
  const view = await guardianBusMap(g.actor, g.link);
  assert.ok(view, "during the trip the map is shown");
  assert.equal(view.route, `Map line ${tag}`);
  assert.deepEqual(view.position, { lat: 12.305, lon: 76.605 }, "the bus's last accepted position");
  assert.equal(view.signal, "fresh");
  assert.equal(view.mode, "simulated");
  assert.deepEqual(view.stops.map(s => s.mine), [true, false, false], "only the student's own stop is marked");
  const json = JSON.stringify(view);
  for (const hidden of [bina.account, asha.account, `Map rider B ${tag}`, bus, office.account])
    assert.ok(!json.includes(hidden), `the view never carries ${hidden}`);
  assert.ok(!("driver" in view) && !("vehicle" in view) && !("trail" in view), "no driver, vehicle or history trail");
  const audited = await owner.query("SELECT 1 FROM audit_event WHERE entity_id=$1 AND action='guardian.used.transport.map' AND subject_id=$2", [g.grant, asha.account]);
  assert.ok(audited.rowCount, "each map read is audited like the existing guardian transport read");

  await busAt(60);
  const stale = await guardianBusMap(g.actor, g.link);
  assert.equal(stale?.signal, "recent", "30 to 90 seconds old reads as recently updated, as on My Bus");
  await busAt(200);
  const silent = await guardianBusMap(g.actor, g.link);
  assert.equal(silent?.signal, "no-signal");
  assert.equal(silent?.position, null, "an old fix is not drawn, as on My Bus");
  assert.equal(silent?.eta, null);

  await setTrip("completed");
  assert.equal(await guardianBusMap(g.actor, g.link), null, "after arrival: no position");
  await setTrip("active");
  await busAt(5);
  assert.ok((await guardianBusMap(g.actor, g.link))?.position);
  await setTrip("cancelled");
  assert.equal(await guardianBusMap(g.actor, g.link), null, "after a cancel: no position");
});

test("row 147: no grant, another student's link, revoked, ended or another college's link get no position", async () => {
  await setTrip("active");
  await busAt(5);
  const noGrant = await guardianWith(asha, ["attendance"]);
  await notShared(() => guardianBusMap(noGrant.actor, noGrant.link));

  const ofB = await guardianWith(bina, ["transport"]);
  const viewB = await guardianBusMap(ofB.actor, ofB.link);
  assert.deepEqual(viewB?.stops.map(s => s.mine), [false, true, false], "B's guardian sees B's stop, not A's");
  const ofA = await guardianWith(asha, ["transport"]);
  await notShared(() => guardianBusMap(ofA.actor, ofB.link));
  await notShared(() => guardianBusMap(ofB.actor, ofA.link));

  const ofC = await guardianWith(chitra, ["transport"]);
  assert.equal(await guardianBusMap(ofC.actor, ofC.link), null, "a student who is not on this trip shows no bus");

  await revokeGuardianGrant(asha, ofA.grant);
  await notShared(() => guardianBusMap(ofA.actor, ofA.link));
  await leaveGuardianLink(ofB.actor, ofB.link);
  await notShared(() => guardianBusMap(ofB.actor, ofB.link));

  // A link and grant recorded at another college for the same student: that college's switch and membership checks refuse it.
  const outsider = await newPerson("", false);
  const { rows: [link] } = await owner.query(`INSERT INTO guardian_link (institution_id,student_id,guardian_email,relationship,initiated_by,created_by,
      student_confirmed_at,guardian_id,guardian_name,guardian_accepted_at,evidence_type,identity_outcome,identity_checked_by,identity_checked_at)
    VALUES ($1,$2,$3,'parent','student',$2,now(),$4,'Fictional Parent',now(),'government_photo_id','verified',$5,now()) RETURNING id`,
  [fixtures.otherInstitution, asha.account, outsider.email, outsider.id, admin.account]);
  await owner.query(`INSERT INTO guardian_grant (institution_id,link_id,record_types,purpose,granted_by,expires_at)
    VALUES ($1,$2,'{transport}','Pickup planning',$3,now()+interval '1 day')`, [fixtures.otherInstitution, link.id, asha.account]);
  await notShared(() => guardianBusMap({ id: outsider.id, email: outsider.email }, link.id));
  await notShared(() => guardianBusMap(noGrant.actor, "not-a-link"));
});

test("row 147: switched off unless NEXUS_GUARDIAN_BUS_MAP_ENABLED is true", async () => {
  await setTrip("active");
  await busAt(5);
  // A student may hold three open links; close the earlier tests' links first.
  await owner.query(`UPDATE guardian_link SET ended_at=now(),ended_by=student_id,end_reason='student_ended'
    WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL`, [i, asha.account]);
  const g = await guardianWith(asha, ["transport"]);
  assert.ok(await guardianBusMap(g.actor, g.link));
  process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED = "false";
  try {
    assert.equal(await guardianBusMap(g.actor, g.link), null);
  } finally {
    process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED = "true";
  }
});

test("row 147: the ETA range matches My Bus: low from the bus's pace, high allowing for time since the fix", () => {
  const now = new Date("2026-12-11T02:30:00Z");
  const row = { route: "Line", direction: "inbound" as const, mode: "simulated" as const, status: "active" as const,
    departure: new Date("2026-12-11T02:10:00Z"), stop: "c",
    stops: [{ id: "a", label: "A", lat: 12.3, lon: 76.6, offset: 0 }, { id: "b", label: "B", lat: 12.31, lon: 76.61, offset: 10 },
      { id: "c", label: "C", lat: 12.32, lon: 76.62, offset: 25 }].map(s => ({ ...s, arrival: null, departure: null })),
    fix: { lat: 12.305, lon: 76.605, observedAt: "2026-12-11T02:28:40Z", receivedAt: "2026-12-11T02:28:40Z" } };
  const view = guardianBusView(row, now);
  assert.equal(view.signal, "recent");
  assert.ok(view.eta && view.eta.high >= view.eta.low, "a range, never a single exact promise");
  assert.equal(view.eta?.low, 19);
  assert.equal(view.eta?.high, 20);
  assert.equal(guardianBusView({ ...row, status: "paused" }, now).eta, null, "stopped for safety: no estimate");
  assert.equal(guardianBusView({ ...row, fix: null }, now).position, null);
});
