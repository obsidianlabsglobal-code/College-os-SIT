// covers: TR-004, TR-006, TR-026, TO-009
import "../scripts/environment";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { fixtures as f, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { changeTransportTrip } from "../lib/transport/trips";
import { issueBoardCredential, boardDisplay, boardBus, revokeBoardDevice, officeBoardingDevices } from "../lib/transport/boarding";
import { publishFictionalTransportPosition } from "../lib/transport/telemetry";
import { changeBackupConsent, submitBackupFix } from "../lib/transport/rider-backup";
import { studentTimeline } from "../lib/transport/student-timeline";
import { signalBusSos } from "../lib/transport/sos";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0,8);
const code = "REV-" + tag;
const title = "Review bus " + tag;
const institution = f.institution;
let gate: Awaited<ReturnType<typeof grantFakeTransportOffice>>;
let office: Scope, student: Scope, peer: Scope, trip: string, vehicle: string;
let stop: { id: string; lat: number | null; lon: number | null };
let sticker: string, oldQr: string;
const sample = () => publishFictionalTransportPosition(office, {
  trip, fix: { lat: stop.lat, lon: stop.lon, observedAt: new Date().toISOString() },
});

before(async () => {
  gate = await grantFakeTransportOffice(owner);
  Object.assign(process.env, {
    NEXUS_TRANSPORT_SIMULATION_ENABLED: "true", NEXUS_TRANSPORT_RIDER_BACKUP_ENABLED: "true",
    NEXUS_TRANSPORT_BOARDING_SECRET: "fictional-test-key-never-set-in-production",
  });
  office = { institution, role:"transport", account: gate.account };
  const account = async (alias:string) => (await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id;
  student = { institution, role:"student", account:await account("student") };
  peer = { ...student, account:await account("outsider") };
  const route = await changeTransportCatalog(office,{operation:"create-route",code,title,direction:"inbound"});
  await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:fictionalTransportRoutes[0].stops});
  vehicle = await changeTransportCatalog(office,{operation:"create-vehicle",title,seats:36,capacity:40});
  const schedule = await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday:3,departure:"07:20"});
  stop = (await transportCatalog(office))!.routes.find(r=>r.id===route)!.stops[1];
  for (const rider of [student,peer]) await changeTransportCatalog(rider,{operation:"student-choice",route,stop:stop.id});
  const oldScreen = await issueBoardCredential(office,{vehicle,kind:"device",label:tag});
  sticker = await issueBoardCredential(office,{vehicle,kind:"sticker"});
  trip = await changeTransportTrip(office,{operation:"create-trip",schedule,day:"2026-12-02",mode:"simulated"});
  await changeTransportTrip(office,{operation:"start-trip",trip});
  oldQr = (await boardDisplay(oldScreen))!.code!;
  const device = (await officeBoardingDevices(office)).find(d=>d.label===tag)!;
  await issueBoardCredential(office,{vehicle,kind:"device",label:"Replacement "+tag});
  await revokeBoardDevice(office,device.id);
  await sample();
  await boardBus(student,sticker);
});

after(async () => {
  try {
    if (trip) {
      const { rows } = await owner.query("DELETE FROM transport_sos WHERE institution_id=$1 AND trip_id=$2 RETURNING case_id",[institution,trip]);
      for (const row of rows) await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[institution,row.case_id]);
      await owner.query("DELETE FROM push_message WHERE institution_id=$1 AND title='Bus SOS' AND body LIKE $2",[institution,"%"+title+"%"]);
      for (const table of ["transport_backup_fix","transport_backup_consent","transport_pickup_alert","transport_boarding","transport_position","transport_trip_rider","transport_trip"]) {
        const key = table === "transport_trip" ? "id" : "trip_id";
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND ${key}=$2`,[institution,trip]);
      }
    }
    if (vehicle) for (const table of ["transport_boarding_device","transport_sticker"]) {
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND vehicle_id=$2`,[institution,vehicle]);
    }
    if (gate) await clearTransportFixture(owner,[code],[title],gate);
  } finally { await Promise.all([owner.end(),db.end()]); }
});

test("a QR from a revoked display cannot record boarding even when another display remains active", async () => {
  const result = await boardBus(peer,oldQr).then(() => "recorded", () => "denied");
  if (result === "recorded") await owner.query("DELETE FROM transport_boarding WHERE institution_id=$1 AND trip_id=$2 AND student_id=$3",[institution,trip,peer.account]);
  assert.equal(result,"denied");
});

test("the rider timeline withholds another rider's phone coordinates", async () => {
  await owner.query("UPDATE transport_position SET observed_at=observed_at-interval '2 minutes' WHERE institution_id=$1 AND trip_id=$2",[institution,trip]);
  await changeBackupConsent(student,{trip,enabled:true});
  assert.equal(await submitBackupFix(student,{trip,lat:stop.lat,lon:stop.lon,accuracy:12}),"saved");
  const timeline = await studentTimeline(peer);
  assert.ok(timeline?.usedBackup);
  assert.equal(timeline.position,null);
});

test("rapid repeated SOS updates do not write a new audit event per submission", async () => {
  const first = await signalBusSos(student,{trip,confirmed:true});
  for (let attempt=0; attempt<3; attempt++) {
    await signalBusSos(student,{trip,confirmed:true}).catch(() => undefined);
  }
  const { rows:[audit] } = await owner.query("SELECT count(*)::int AS total FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action LIKE 'transport.sos_signal_%'",[institution,first.id]);
  assert.equal(audit.total,1);
});

test("scheduled transport retention deletes expired rider phone fixes", async () => {
  await owner.query("UPDATE transport_backup_fix SET sampled_at=now()-interval '8 days' WHERE institution_id=$1 AND trip_id=$2",[institution,trip]);
  await owner.query("SELECT * FROM public.transport_scheduled_maintenance()");
  const old = await owner.query("SELECT 1 FROM transport_backup_fix WHERE institution_id=$1 AND trip_id=$2 AND sampled_at<now()-interval '7 days'",[institution,trip]);
  assert.equal(old.rowCount,0);
});
