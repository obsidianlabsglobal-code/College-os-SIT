// covers: ID-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { driverPhoneTourDue, saveDriverPhoneWalkthrough, saveWalkthrough, walkthroughDue } from "../lib/guide";
import { driverPhoneTour, help } from "../lib/guide-content";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { changeTransportTrip } from "../lib/transport/trips";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";
import { configureDriverPhone, enrollDriverPhone, unlockDriverPhone } from "../lib/transport/driver-phone";
import { applyDriverCommand, checklist, driverToday } from "../lib/transport/driver-workspace";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

// ID-017: the NEXUS Driver bus-phone tour. It is saved per driver and institution through the bound, unlocked phone,
// apart from the driver's NEXUS web tour, and the phone app is told to show it only while no trip runs.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const [main, backup] = ["main", "backup"].map(n => `phone-tour-${n}-${tag}`);
const code = "PTR" + tag, title = "Fictional tour bus " + tag;
let gate: Awaited<ReturnType<typeof grantFakeTransportOffice>> | undefined;
let vehicle = "", trip = "";
const driver = (account: string, institution = f.institution): Scope => ({ institution, account, role: "driver" });
const rejects = (run: () => Promise<unknown>) =>
  assert.rejects(async () => run(), (e: unknown) => e instanceof WorkflowError || (e as Error).name === "ZodError");
const row = async (account: string) => (await owner.query("SELECT institution_id,outcome FROM guide_phone_walkthrough WHERE account_id=$1", [account])).rows;
const audits = async (account: string) => (await owner.query("SELECT entity_id,action,subject_id,revision FROM audit_event WHERE actor_id=$1 AND action LIKE 'guide.phone_%' ORDER BY id", [account])).rows;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED = "true";
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT a,'Fictional driver '||a,a||'@nexus.example.invalid',false FROM unnest($1::text[]) a`, [[main, backup]]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'driver'),($1,$3,'driver')", [f.institution, main, backup]);
  gate = await grantFakeTransportOffice(owner);
});
after(async () => {
  try {
    const ids = [main, backup];
    if (trip) {
      for (const table of ["transport_driver_command", "transport_driver_check", "transport_driver_message", "transport_position", "transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=$2`, [f.institution, trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2", [f.institution, trip]);
    }
    if (vehicle) await owner.query("DELETE FROM transport_driver_phone WHERE institution_id=$1 AND vehicle_id=$2", [f.institution, vehicle]);
    if (gate) await clearTransportFixture(owner, [code], [title], gate);
    await owner.query("DELETE FROM audit_event WHERE actor_id=ANY($1)", [ids]);
    await owner.query("DELETE FROM guide_phone_walkthrough WHERE account_id=ANY($1)", [ids]);
    await owner.query("DELETE FROM guide_walkthrough WHERE account_id=ANY($1)", [ids]);
    await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [ids]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [ids]);
  } finally { await Promise.all([db.end(), owner.end()]); }
});

test("the bus-phone tour is due per driver, saved through the unlocked phone with audit, apart from the web tour, and hidden on a trip", async () => {
  const office: Scope = { institution: f.institution, account: gate!.account, role: "transport" };
  const route = await changeTransportCatalog(office, { operation: "create-route", code, title: "Fictional tour line " + tag, direction: "inbound" });
  await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0, stops: fictionalTransportRoutes[0].stops });
  vehicle = await changeTransportCatalog(office, { operation: "create-vehicle", title, seats: 36, capacity: 40 });
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const weekday = new Date(day + "T00:00:00Z").getUTCDay() || 7;
  const schedule = await changeTransportCatalog(office, { operation: "create-schedule", route, vehicle, weekday, departure: "07:20" });
  trip = await changeTransportTrip(office, { operation: "create-trip", schedule, day, mode: "simulated", driver: main });
  const enrollment = await configureDriverPhone(office, { operation: "bind-driver-phone", vehicle, driver: main, backup, primaryPin: "4821", backupPin: "1284" });
  const phone = (await enrollDriverPhone(enrollment))!;
  const session = (await unlockDriverPhone(phone, "4821"))!;
  assert.ok(phone && session);

  const view = await driverToday(phone, session);
  assert.equal(view?.trip?.id, trip);
  assert.equal(view?.tour, true, "a driver who never saw it gets the bus-phone tour");
  assert.equal(await walkthroughDue(driver(main)), true, "the web tour is a separate choice");

  // Refused saves: a wrong session, no session, an unknown outcome or a missing one. Nothing is written.
  await rejects(() => saveDriverPhoneWalkthrough(phone, "A".repeat(43), { outcome: "finished" }));
  await rejects(() => saveDriverPhoneWalkthrough(phone, undefined, { outcome: "finished" }));
  await rejects(() => saveDriverPhoneWalkthrough("B".repeat(43), session, { outcome: "finished" }));
  await rejects(() => saveDriverPhoneWalkthrough(phone, session, { outcome: "hidden" }));
  await rejects(() => saveDriverPhoneWalkthrough(phone, session, {}));
  assert.deepEqual(await row(main), []);
  assert.deepEqual(await audits(main), []);

  await saveDriverPhoneWalkthrough(phone, session, { outcome: "skipped" });
  assert.deepEqual(await row(main), [{ institution_id: f.institution, outcome: "skipped" }]);
  assert.equal((await driverToday(phone, session))?.tour, false, "skipped: not shown again");
  assert.equal(await walkthroughDue(driver(main)), true, "the web tour is still due");
  await saveDriverPhoneWalkthrough(phone, session, { outcome: "finished" });
  assert.deepEqual(await row(main), [{ institution_id: f.institution, outcome: "finished" }], "one row per driver, updated");
  await saveDriverPhoneWalkthrough(phone, session, { outcome: "turned_off" });
  assert.deepEqual(await row(main), [{ institution_id: f.institution, outcome: "turned_off" }], "Don't show again on the phone");
  assert.equal((await driverToday(phone, session))?.tour, false);
  assert.deepEqual((await audits(main)).map(r => r.action), ["guide.phone_walkthrough_skipped", "guide.phone_walkthrough_finished", "guide.phone_walkthrough_turned_off"]);
  assert.ok((await audits(main)).every(r => r.entity_id === f.institution && r.subject_id === main && r.revision === null), "metadata only");

  // Another driver on the same phone keeps their own choice; the web "Don't show again" also turns it off.
  const second = (await unlockDriverPhone(phone, "1284"))!;
  assert.equal((await driverToday(phone, second))?.tour, true, "the backup driver still gets the tour");
  assert.deepEqual(await row(backup), []);
  await saveWalkthrough(driver(backup), { outcome: "turned_off" });
  assert.equal((await driverToday(phone, second))?.tour, false, "turned off on the web covers the bus phone");
  assert.equal(await driverPhoneTourDue(driver(backup)), false);

  // Only the member's own active driver role in this college.
  assert.equal(await driverPhoneTourDue(driver(main, f.otherInstitution)), false, "no membership in the other college");
  assert.equal(await driverPhoneTourDue({ ...driver(backup), role: "student" }), false, "another role never gets the bus-phone tour");
  await owner.query("DELETE FROM guide_walkthrough WHERE account_id=$1", [backup]);
  await owner.query("UPDATE membership SET ended_at=now() WHERE account_id=$1 AND role='driver'", [backup]);
  await rejects(() => saveDriverPhoneWalkthrough(phone, second, { outcome: "finished" }));
  assert.equal(await driverPhoneTourDue(driver(backup)), false, "an ended membership");
  assert.deepEqual(await row(backup), [], "a refused save writes nothing");
  assert.deepEqual(await audits(backup), []);

  // While a trip runs the phone is told not to show it, so SOS and the trip controls are never covered.
  await owner.query("DELETE FROM guide_phone_walkthrough WHERE account_id=$1", [main]);
  const again = (await unlockDriverPhone(phone, "4821"))!;
  assert.equal((await driverToday(phone, again))?.tour, true);
  const x = (operation: string) => ({ id: randomUUID(), trip, operation });
  await applyDriverCommand(phone, again, { ...x("check"), results: Object.fromEntries(checklist.map(i => [i, true])) });
  await applyDriverCommand(phone, again, x("start"));
  const onTrip = await driverToday(phone, again);
  assert.equal(onTrip?.trip?.state, "active");
  assert.equal(await driverPhoneTourDue(driver(main)), true, "still due for later");
  assert.equal(onTrip?.tour, false, "but never shown during a trip");
});

test("the bus-phone tour has 4 to 9 plain steps in Kannada and English, each pointing at a real part of the driver console", () => {
  const code = /\b(?:PL|CR|FC|SL|ID|DH|LE|AD|SP|OP|SA|TR|CL|TO|INV|AI)-\d{3}\b|\b[a-z]+(?:_[a-z0-9]+)+\b/;
  const consoleSource = readFileSync("app/driver/workspace.tsx", "utf8");
  assert.ok(driverPhoneTour.length >= 4 && driverPhoneTour.length <= 9);
  for (const step of driverPhoneTour) {
    for (const text of [step.kn.title, step.kn.text, step.en.title, step.en.text]) { assert.ok(text.trim()); assert.doesNotMatch(text, code); }
    assert.match(step.kn.title + step.kn.text, /[ಀ-೿]/, "the Kannada words are Kannada");
    if (!step.target) continue;
    const hook = step.target.match(/^\[data-driver-tour='([a-z]+)'\]$/)?.[1];
    if (hook) assert.ok(consoleSource.includes(`data-driver-tour="${hook}"`) || consoleSource.includes(`"${hook}")}`), `${hook} is on the console`);
    else assert.ok(consoleSource.includes(step.target.slice(1)), `${step.target} is on the console`);
  }
  assert.ok(driverPhoneTour.some(s => !s.target && /SOS/.test(s.en.text)), "SOS is described, never lit: it only exists during a trip");
  assert.ok(help.driver.some(s => s.steps.some(t => t.includes("short tour"))), "the driver guide mentions the bus-phone tour");
});
