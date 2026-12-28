// covers: OP-011, TR-018, TR-019, TR-021, TR-022
// Free Web Push as an alerts channel: the worker step (lib/push.ts deliverPush) runs here as the real least-privilege
// nexus_worker role against real PostgreSQL, with a stub push transport. The real fetch fails the test if called.
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { roleKinds, runJobs } from "../lib/automation";
import { assignCase, openCase } from "../lib/cases";
import { channelOverview, setChannels } from "../lib/channel-delivery";
import { saveSubscriptions } from "../lib/preferences";
import { deliverPush, MAX_PUSH_ATTEMPTS, pushBackoffSeconds, pushStatus, savePushSubscription, sendPush, vapidAuthorization, vapidNodeOneLiner, verifyVapid } from "../lib/push";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { changeTransportTrip } from "../lib/transport/trips";
import { changeDisruption } from "../lib/transport/disruptions";
import { changeOccupancy } from "../lib/transport/occupancy";
import { linkReplacement } from "../lib/transport/incident-responses";
import { saveTransportPreferences } from "../lib/transport/pickup-alerts";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";
import { generateVapidKeys } from "../scripts/generate-vapid-keys";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { clearTransportFixture, grantFakeTransportOffice, scheduledTransportTestPool } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = scheduledTransportTestPool();
const as = new Map<string, Scope>();
const tag = randomUUID().slice(0, 8);
const realFetch = globalThis.fetch;
const host = `https://fcm.googleapis.com/fcm/send/nexus-alerts-${tag}/`;
const endpoint = (n: string) => host + n;
const code = `PUSH-${tag}`, busTitle = `Example Push Bus ${tag}`;
let env: Record<string, string | undefined> = {};
let started = new Date();
let gate: Awaited<ReturnType<typeof grantFakeTransportOffice>> | null = null;
const trips: string[] = [], incidents: string[] = [];
let savedRider: Record<string, unknown>[] = [], savedPreferences: Record<string, unknown>[] = [], savedSetting: Record<string, unknown>[] = [];

type Call = { url: string; init: { method: string; headers: Record<string, string>; redirect: string; body?: unknown } };
/** A stub push service. `answer` picks the status per endpoint; a thrown error is a network failure. */
const stub = (answer: (url: string) => number | Error = () => 201) => {
  const calls: Call[] = [];
  const fetch = async (url: string, init: Call["init"]) => {
    calls.push({ url, init });
    const result = answer(url);
    if (result instanceof Error) throw result;
    return { status: result };
  };
  return { calls, fetch, mine: () => calls.filter(c => c.url.startsWith(host)) };
};
const queue = async (alias: string, title: string, extra: { kind?: string; url?: string; institution?: string } = {}) =>
  (await db.query<{ id: string }>("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,$3,'',$4,$5) RETURNING id::text",
    [extra.institution ?? f.institution, as.get(alias)!.account, `${title} ${tag}`, extra.url ?? "/transport", extra.kind ?? "transport"])).rows[0].id;
type Message = { phone_state: string; attempts: number; error_category: string | null; wait: number | null; lease_token: string | null; account_id: string };
const message = async (id: string) => (await owner.query<Message>(`SELECT phone_state,attempts,error_category,lease_token,account_id,
  round(extract(epoch FROM next_attempt_at-clock_timestamp()))::int AS wait FROM push_message WHERE id=$1`, [id])).rows[0];
const deliver = (ids: string[], fetch: ReturnType<typeof stub>["fetch"], over: Record<string, string | undefined> = {}) =>
  deliverPush({ pool: worker, env: { ...env, ...over }, fetch, ids });
const due = (ids: string[]) => owner.query("UPDATE push_message SET next_attempt_at=clock_timestamp() WHERE id=ANY($1) AND next_attempt_at IS NOT NULL", [ids]);
const subscribe = (alias: string, name: string) => savePushSubscription(as.get(alias)!, { endpoint: endpoint(name) });
const rejects = (run: () => Promise<unknown>) => assert.rejects(run, (e: unknown) => e instanceof WorkflowError || (e as Error).name === "ZodError");

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL])
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  globalThis.fetch = (() => { throw new Error("Tests must never call the real network."); }) as typeof fetch;
  started = (await owner.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0].now;
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    assert.ok(row, "Seed the fictional accounts before running integration tests.");
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" });
  env = { NEXUS_PUSH_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url"),
    NEXUS_PUSH_PRIVATE_KEY: jwk.d!, NEXUS_PUSH_SUBJECT: "mailto:pilot@nexus.example.invalid" };
  Object.assign(process.env, env);  // sendPush (the immediate bus approaching path) reads the process settings
  const students = [as.get("student")!.account, as.get("outsider")!.account];
  savedRider = (await owner.query("SELECT * FROM transport_rider_preference WHERE institution_id=$1 AND student_id=ANY($2)", [f.institution, students])).rows;
  savedPreferences = (await owner.query("SELECT institution_id,account_id,muted_push_kinds FROM account_preference WHERE institution_id=$1 AND account_id=ANY($2)",
    [f.institution, students])).rows;
  savedSetting = (await owner.query("SELECT * FROM channel_setting WHERE institution_id=$1", [f.institution])).rows;
});

after(async () => {
  globalThis.fetch = realFetch;
  try {
    const caseIds = (await owner.query("SELECT id FROM case_record WHERE institution_id=$1 AND title LIKE $2", [f.institution, `% ${tag}`])).rows.map(r => r.id);
    await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, caseIds]);
    await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, caseIds]);
    await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id=ANY($2)", [f.institution, caseIds]);
    await owner.query("DELETE FROM push_message WHERE title LIKE $1 OR case_id=ANY($2) OR (created_at>=$3 AND title LIKE 'SIMULATED.%' AND kind='bus')",
      [`% ${tag}`, caseIds, started]);
    for (const incident of incidents) {
      const { rows: [r] } = await owner.query<{ case_id: string }>("SELECT case_id FROM transport_disruption WHERE institution_id=$1 AND id=$2", [f.institution, incident]);
      for (const table of ["transport_replacement", "transport_update_warning"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id=$2`, [f.institution, incident]);
      await owner.query("DELETE FROM transport_disruption_receipt WHERE institution_id=$1 AND disruption_id=$2", [f.institution, incident]);
      await owner.query("DELETE FROM transport_disruption_notice WHERE institution_id=$1 AND disruption_id=$2", [f.institution, incident]);
      await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2", [f.institution, incident]);
      if (r) caseIds.push(r.case_id);
    }
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [f.institution, caseIds]);
    for (const trip of trips) {
      await owner.query("DELETE FROM transport_occupancy WHERE institution_id=$1 AND trip_id=$2", [f.institution, trip]);
      await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2", [f.institution, trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2", [f.institution, trip]);
    }
    if (gate) await clearTransportFixture(owner, [code, `${code}-B`], [busTitle, `${busTitle} Relief`], gate);
    const students = [as.get("student")!.account, as.get("outsider")!.account];
    await owner.query("DELETE FROM transport_rider_preference WHERE institution_id=$1 AND student_id=ANY($2)", [f.institution, students]);
    for (const r of savedRider) await owner.query(`INSERT INTO transport_rider_preference(institution_id,student_id,phone_alerts,notice_language,arrival_reminders)
      VALUES($1,$2,$3,$4,$5)`, [r.institution_id, r.student_id, r.phone_alerts, r.notice_language, r.arrival_reminders]);
    await owner.query("UPDATE account_preference SET muted_push_kinds='{}' WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, students]);
    for (const p of savedPreferences) await owner.query("UPDATE account_preference SET muted_push_kinds=$3 WHERE institution_id=$1 AND account_id=$2",
      [p.institution_id, p.account_id, p.muted_push_kinds]);
    await owner.query("DELETE FROM channel_setting WHERE institution_id=$1", [f.institution]);
    for (const s of savedSetting) await owner.query("INSERT INTO channel_setting (institution_id,staff_email,safety_sms,web_push,changed_by,changed_at) VALUES ($1,$2,$3,$4,$5,$6)",
      [s.institution_id, s.staff_email, s.safety_sms, s.web_push, s.changed_by, s.changed_at]);
    await owner.query("DELETE FROM push_subscription WHERE endpoint LIKE $1", [`${host}%`]);
  } finally {
    await Promise.all([db.end(), owner.end(), worker.end()]);
  }
});

test("the worker wakes each subscribed member once, with an empty VAPID-signed request to an allowed push host and no transaction open", async () => {
  await subscribe("student", "asha");
  await subscribe("student", "asha-tablet");
  // A subscription stored before the host allowlist existed is never contacted.
  await owner.query("INSERT INTO push_subscription (institution_id,account_id,endpoint) VALUES ($1,$2,$3)", [f.institution, as.get("faculty")!.account, `https://push.example.invalid/${tag}`]);
  const ids = [await queue("student", "Driver report"), await queue("student", "Promised bus update overdue"), await queue("faculty", "Bus SOS"), await queue("hod", "Bus SOS")];
  const service = stub();
  const seen: { open: number; leased: boolean }[] = [];
  const fetch = async (url: string, init: Call["init"]) => {
    // While the push service is called, the claim is already committed and no worker transaction is open.
    seen.push({ open: Number((await owner.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND usename='nexus_worker' AND state LIKE 'idle in transaction%'")).rows[0].n),
      leased: (await message(ids[0])).lease_token !== null });
    return service.fetch(url, init);
  };
  const summary = await deliverPush({ pool: worker, env, fetch, ids });
  assert.deepEqual(service.calls.map(c => c.url).sort(), [endpoint("asha"), endpoint("asha-tablet")], "only allowed hosts; two messages share one wake-up per phone");
  for (const call of service.calls) {
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.redirect, "manual");
    assert.equal(call.init.body, undefined, "no content goes to the push service");
    assert.equal(call.init.headers["Content-Length"], "0");
    assert.ok(verifyVapid(call.init.headers.Authorization, env.NEXUS_PUSH_PUBLIC_KEY!));
    const claims = JSON.parse(Buffer.from(call.init.headers.Authorization.split(" t=")[1].split(".")[1], "base64url").toString());
    assert.equal(claims.aud, "https://fcm.googleapis.com");
  }
  assert.deepEqual(seen, [{ open: 0, leased: true }, { open: 0, leased: true }]);
  assert.equal((await message(ids[0])).phone_state, "sent");
  assert.equal((await message(ids[1])).phone_state, "sent");
  assert.equal((await message(ids[2])).phone_state, "no_phone", "a refused host counts as no phone");
  assert.equal((await message(ids[3])).phone_state, "no_phone");
  assert.equal((await message(ids[0])).lease_token, null);
  assert.equal(summary.woken, 2);
  assert.equal(summary.sent, 2);
  assert.equal((await deliver(ids, service.fetch)).woken, 0, "a sent message is not sent again");
  assert.equal(service.calls.length, 2);
  await owner.query("DELETE FROM push_subscription WHERE endpoint=$1", [`https://push.example.invalid/${tag}`]);
  await owner.query("DELETE FROM push_subscription WHERE endpoint=$1", [endpoint("asha-tablet")]);
});

test("failures retry with backoff and stop after five tries; a gone phone is removed; a refusal is not retried; a live lease is left alone", async () => {
  await subscribe("principal", "leela-busy");
  const busy = await queue("principal", "Bus SOS retry", { url: `/transport?institution=${f.institution}&role=principal` });
  const service = stub(url => url.endsWith("busy") ? 503 : 201);
  for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
    const outcome = await deliver([busy], service.fetch);
    const row = await message(busy);
    assert.equal(row.attempts, attempt);
    assert.equal(row.phone_state, "failed");
    assert.equal(row.error_category, "provider_unavailable");
    if (attempt < MAX_PUSH_ATTEMPTS) {
      assert.equal(outcome.retried, 1);
      assert.ok(Math.abs(row.wait! - pushBackoffSeconds(attempt)) <= 2, `try ${attempt} waits ${pushBackoffSeconds(attempt)} s`);
      assert.equal((await deliver([busy], service.fetch)).woken + service.mine().length, attempt, "not due again before the backoff ends");
      await due([busy]);
    } else {
      assert.equal(outcome.failed, 1);
      assert.equal(row.wait, null, "given up after five tries");
    }
  }
  assert.deepEqual([pushBackoffSeconds(1), pushBackoffSeconds(2), pushBackoffSeconds(3), pushBackoffSeconds(4)], [30, 60, 120, 240]);
  assert.equal(service.mine().length, MAX_PUSH_ATTEMPTS);
  await due([busy]);
  assert.equal(service.mine().length, MAX_PUSH_ATTEMPTS, "never retried after giving up");

  // Network failures and timeouts are retried; a 400 is a refusal and is not.
  await owner.query("DELETE FROM push_subscription WHERE endpoint=$1", [endpoint("leela-busy")]);
  await subscribe("principal", "leela");
  const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
  for (const [answer, state, category] of [[new Error("reset"), "failed", "network"], [timeout, "failed", "timeout"], [400, "failed", "rejected"]] as const) {
    const id = await queue("principal", `Answer ${category}`, { url: `/transport?institution=${f.institution}&role=principal` });
    await deliver([id], stub(() => answer).fetch);
    const row = await message(id);
    assert.deepEqual([row.phone_state, row.error_category, row.wait !== null], [state, category, category !== "rejected"]);
  }
  // 410: the subscription is gone and removed; with no phone left the message is recorded as no phone.
  const gone = await queue("principal", "Gone phone", { url: `/transport?institution=${f.institution}&role=principal` });
  const answer410 = stub(() => 410);
  const summary = await deliver([gone], answer410.fetch);
  assert.equal(summary.gone, 1);
  assert.equal((await message(gone)).phone_state, "no_phone");
  assert.equal((await owner.query("SELECT 1 FROM push_subscription WHERE endpoint LIKE $1 AND account_id=$2", [`${host}%`, as.get("principal")!.account])).rowCount, 0);

  // A message leased by another worker is not claimed; once that lease runs out, it is.
  await subscribe("principal", "leela");
  const leased = await queue("principal", "Leased", { url: `/transport?institution=${f.institution}&role=principal` });
  await owner.query("UPDATE push_message SET lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '1 minute' WHERE id=$1", [leased]);
  const other = stub();
  await deliver([leased], other.fetch);
  assert.equal(other.calls.length, 0);
  await owner.query("UPDATE push_message SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [leased]);
  await deliver([leased], other.fetch);
  assert.equal(other.calls.length, 1);
  assert.equal((await message(leased)).phone_state, "sent");
});

test("mutes, the office switch, missing keys, old messages and former members stop a wake-up", async () => {
  const student = as.get("student")!;
  await subscribe("student", "asha");
  const service = stub();
  // Muted after it was queued: recorded as muted at send time, never woken.
  const queuedFirst = await queue("student", "Bus approaching mute", { kind: "bus" });
  await saveSubscriptions(student, roleKinds.student, { in_app: [...roleKinds.student], phone: [] });
  assert.equal((await deliver([queuedFirst], service.fetch)).muted, 1);
  assert.equal((await message(queuedFirst)).phone_state, "muted");
  assert.equal((await message(await queue("student", "Bus approaching while muted", { kind: "bus" }))).phone_state, "muted", "queued while muted");
  await saveSubscriptions(student, roleKinds.student, { in_app: [...roleKinds.student], phone: ["bus"] });
  // The safety page is policy: it cannot be muted.
  await assert.rejects(owner.query(`INSERT INTO account_preference (institution_id,account_id,muted_push_kinds) VALUES ($1,$2,'{safety}')
    ON CONFLICT (institution_id,account_id) DO UPDATE SET muted_push_kinds=EXCLUDED.muted_push_kinds`, [f.institution, as.get("admin")!.account]), /check constraint/);

  // Only the office switches phone alerts; switching off closes what has not gone yet and stops new wake-ups.
  const waiting = await queue("student", "Before switch off", { kind: "bus" });
  for (const scope of [as.get("faculty")!, { ...as.get("tenant")!, role: "admin" as const }, { ...student, role: "admin" as const }])
    await rejects(() => setChannels(scope, { staffEmail: false, safetySms: false, webPush: false }));
  await setChannels(as.get("admin")!, { staffEmail: false, safetySms: false, webPush: false });
  assert.deepEqual([(await message(waiting)).phone_state, (await message(waiting)).error_category], ["skipped", "switched_off"]);
  const off = await queue("student", "While switched off", { kind: "bus" });
  assert.equal((await deliver([off], service.fetch)).skipped, 1);
  assert.equal((await message(off)).error_category, "switched_off");
  const { rows: [audit] } = await owner.query("SELECT ref FROM audit_event WHERE institution_id=$1 AND action='channels.changed' ORDER BY id DESC LIMIT 1", [f.institution]);
  assert.equal(audit.ref, "staff_email=off;safety_sms=off;web_push=off");
  // Saving only email and SMS keeps the phone switch as it is.
  await setChannels(as.get("admin")!, { staffEmail: false, safetySms: false });
  assert.equal((await owner.query("SELECT web_push FROM channel_setting WHERE institution_id=$1", [f.institution])).rows[0].web_push, false);
  await setChannels(as.get("admin")!, { staffEmail: false, safetySms: false, webPush: true });

  // No keys on this server: skipped, never sent.
  const unkeyed = await queue("student", "No keys", { kind: "bus" });
  await deliver([unkeyed], service.fetch, { NEXUS_PUSH_PUBLIC_KEY: undefined, NEXUS_PUSH_PRIVATE_KEY: undefined });
  assert.deepEqual([(await message(unkeyed)).phone_state, (await message(unkeyed)).error_category], ["skipped", "not_configured"]);
  // Older than an hour: a late bus alert would mislead, so it is not sent.
  const old = await queue("student", "Old", { kind: "bus" });
  await owner.query("UPDATE push_message SET created_at=clock_timestamp()-interval '2 hours' WHERE id=$1", [old]);
  await deliver([old], service.fetch);
  assert.equal((await message(old)).error_category, "expired");
  // Addressed to a role the member does not hold (or no longer holds): not sent.
  const forged = await queue("student", "Bus SOS forged role", { url: `/transport?institution=${f.institution}&role=transport` });
  await deliver([forged], service.fetch);
  assert.deepEqual([(await message(forged)).phone_state, (await message(forged)).error_category], ["skipped", "not_member"]);
  assert.equal(service.mine().length, 0, "none of these woke a phone");
  // A message stored before the outbox existed has no due time and is never woken.
  const legacy = await queue("student", "Legacy", { kind: "bus" });
  await owner.query("UPDATE push_message SET next_attempt_at=NULL WHERE id=$1", [legacy]);
  await deliver([legacy], service.fetch);
  assert.equal((await message(legacy)).phone_state, "waiting");
  assert.equal(service.mine().length, 0);
});

test("other colleges are never woken, and the immediate bus approaching path uses the same outbox", async () => {
  await subscribe("tenant", "ira");
  await subscribe("student", "asha");
  const theirs = await queue("tenant", "Other college bus", { kind: "bus", institution: f.otherInstitution });
  const service = stub();
  const mine = await queue("student", "This college bus", { kind: "bus" });
  await deliver([mine], service.fetch);
  assert.deepEqual(service.mine().map(c => c.url), [endpoint("asha")], "a pass for this college's message never wakes the other college's member");
  assert.equal((await message(theirs)).phone_state, "waiting");
  await owner.query("DELETE FROM push_message WHERE id=$1", [theirs]);

  // The nightly pass leaves transport-office and safety alerts alone; an ordinary pass still sends them.
  const office = await queue("student", "Office alert");
  const left = await deliverPush({ pool: worker, env, fetch: service.fetch, ids: [office], leave: ["safety", "transport"] });
  assert.deepEqual([left.sent, (await message(office)).phone_state, (await message(office)).attempts], [0, "waiting", 0]);
  await deliver([office], service.fetch);
  assert.equal((await message(office)).phone_state, "sent");

  // sendPush stores, claims and wakes at once; a failure stays queued for the worker's retry.
  const fast = stub(url => url.endsWith("asha") ? 503 : 201);
  assert.equal(await sendPush(f.institution, [as.get("student")!.account], { title: `Your college bus is approaching ${tag}`, body: "", url: "/transport", kind: "bus" }, fast.fetch), 0);
  const { rows: [row] } = await owner.query<{ id: string }>("SELECT id::text FROM push_message WHERE title=$1", [`Your college bus is approaching ${tag}`]);
  assert.deepEqual([(await message(row.id)).phone_state, (await message(row.id)).attempts], ["failed", 1]);
  await due([row.id]);
  await deliver([row.id], service.fetch);
  assert.equal((await message(row.id)).phone_state, "sent", "the worker's retry delivered it");
});

test("bus delay, replacement, all-clear and cancellation alerts reach only the affected riders who asked for phone alerts", async () => {
  gate = await grantFakeTransportOffice(owner);
  const office: Scope = { account: gate.account, role: "transport", institution: f.institution };
  const en = as.get("student")!, kn = as.get("outsider")!;
  const route = await changeTransportCatalog(office, { operation: "create-route", code, title: busTitle, direction: "inbound" });
  await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0, stops: fictionalTransportRoutes[0].stops });
  const vehicle = await changeTransportCatalog(office, { operation: "create-vehicle", title: busTitle, seats: 36, capacity: 40 });
  const schedule = await changeTransportCatalog(office, { operation: "create-schedule", route, vehicle, weekday: 3, departure: "07:20" });
  const stop = (await transportCatalog(en))!.routes.find(r => r.id === route)!.stops[1].id;
  for (const r of [en, kn]) await changeTransportCatalog(r, { operation: "student-choice", route, stop });
  await saveTransportPreferences(en, { locale: "en", phoneAlerts: true });
  await saveTransportPreferences(kn, { locale: "kn", phoneAlerts: false });
  await subscribe("student", "asha");
  await subscribe("outsider", "neel");
  const trip = await changeTransportTrip(office, { operation: "create-trip", schedule, day: "2026-12-02", mode: "simulated" });
  trips.push(trip);
  await changeTransportTrip(office, { operation: "start-trip", trip });
  const alerts = async (incident: string) => (await owner.query<{ id: string; account_id: string; title: string; body: string; kind: string; url: string; phone_state: string }>(
    `SELECT p.id::text,p.account_id,p.title,p.body,p.kind,p.url,p.phone_state FROM push_message p WHERE p.institution_id=$1 AND p.kind='bus'
       AND p.created_at>=(SELECT created_at FROM transport_disruption WHERE institution_id=$1 AND id=$2) AND (p.title LIKE 'SIMULATED. Bus update%' OR p.title LIKE 'SIMULATED. ಬಸ್ ಮಾಹಿತಿ%')
     ORDER BY p.created_at,p.account_id`, [f.institution, incident])).rows;

  // Delay (a flat tyre with a promised update): the English rider with phone alerts on; the Kannada rider turned them off.
  const incident = await changeDisruption(office, { operation: "open-disruption", trip, kind: "puncture", stop, clock: "update",
    when: new Date(Date.now() + 120_000).toISOString(), action: "wait_at_stop" });
  incidents.push(incident);
  const delay = await alerts(incident);
  assert.deepEqual(delay.map(a => [a.account_id, a.title, a.kind, a.url]),
    [[en.account, "SIMULATED. Bus update: Flat tyre", "bus", `/transport?institution=${f.institution}&role=student`]]);
  assert.match(delay[0].body, /flat tyre/);

  // Replacement bus: both riders now (the Kannada rider turned phone alerts on), each in their notice language.
  await saveTransportPreferences(kn, { locale: "kn", phoneAlerts: true });
  const backupRoute = await changeTransportCatalog(office, { operation: "create-route", code: `${code}-B`, title: "Relief Route", direction: "inbound" });
  await changeTransportCatalog(office, { operation: "publish-stops", route: backupRoute, expected: 0, stops: fictionalTransportRoutes[0].stops });
  const backupVehicle = await changeTransportCatalog(office, { operation: "create-vehicle", title: `${busTitle} Relief`, seats: 2, capacity: 4 });
  const backupSchedule = await changeTransportCatalog(office, { operation: "create-schedule", route: backupRoute, vehicle: backupVehicle, weekday: 3, departure: "07:30" });
  const backupTrip = await changeTransportTrip(office, { operation: "create-trip", schedule: backupSchedule, day: "2026-12-02", mode: "simulated" });
  trips.push(backupTrip);
  await changeTransportTrip(office, { operation: "start-trip", trip: backupTrip });
  await changeOccupancy(office, { operation: "record-count", trip: backupTrip, count: 0 });
  const pickup = (await transportCatalog(office))!.routes.find(r => r.id === backupRoute)!.stops[0].id;
  await linkReplacement(office, { incident, trip: backupTrip, stop: pickup, officeConfirmed: true });
  await changeDisruption(office, { operation: "publish-disruption", incident, expected: 1, stage: "update", clock: "update",
    when: new Date(Date.now() + 60_000).toISOString(), action: "replacement" });
  const replacement = (await alerts(incident)).slice(1);
  assert.deepEqual(replacement.map(a => [a.account_id, a.title]).sort(),
    [[en.account, "SIMULATED. Bus update: Replacement bus"], [kn.account, "SIMULATED. ಬಸ್ ಮಾಹಿತಿ: ಬದಲಿ ಬಸ್"]].sort());

  // The worker wakes each rider once for both waiting alerts; nobody else.
  const service = stub();
  await deliver([...delay, ...replacement].map(a => a.id), service.fetch);
  assert.deepEqual(service.mine().map(c => c.url).sort(), [endpoint("asha"), endpoint("neel")]);
  assert.ok((await alerts(incident)).every(a => a.phone_state === "sent"));

  // All-clear after the English rider muted bus alerts on the phone: recorded as muted for them, sent to the other rider.
  await saveSubscriptions(en, roleKinds.student, { in_app: [...roleKinds.student], phone: [] });
  await changeDisruption(office, { operation: "publish-disruption", incident, expected: 2, stage: "all_clear", clock: "actual",
    when: new Date(Date.now() - 1000).toISOString(), action: "resume" });
  const clear = (await alerts(incident)).slice(3);
  assert.deepEqual(clear.map(a => [a.account_id, a.title, a.phone_state]).sort(),
    [[en.account, "SIMULATED. Bus update: All-clear", "muted"], [kn.account, "SIMULATED. ಬಸ್ ಮಾಹಿತಿ: ಸಮಸ್ಯೆ ಪರಿಹಾರವಾಗಿದೆ", "waiting"]].sort());
  const quiet = stub();
  await deliver(clear.map(a => a.id), quiet.fetch);
  assert.deepEqual(quiet.mine().map(c => c.url), [endpoint("neel")]);

  // Cancellation of a scheduled trip reaches the riders who chose the route.
  const later = await changeTransportTrip(office, { operation: "create-trip", schedule, day: "2026-12-09", mode: "simulated" });
  trips.push(later);
  const cancelled = await changeDisruption(office, { operation: "open-disruption", trip: later, kind: "trip_cancelled", stop, clock: "update",
    when: new Date(Date.now() + 600_000).toISOString(), action: "await_staff" });
  incidents.push(cancelled);
  const cancel = (await owner.query<{ account_id: string; title: string; phone_state: string }>(`SELECT account_id,title,phone_state FROM push_message
    WHERE institution_id=$1 AND kind='bus' AND created_at>=(SELECT created_at FROM transport_disruption WHERE institution_id=$1 AND id=$2) ORDER BY account_id`,
    [f.institution, cancelled])).rows;
  assert.deepEqual(cancel.map(a => [a.account_id, a.title, a.phone_state]).sort(),
    [[en.account, "SIMULATED. Bus update: Trip cancelled", "muted"], [kn.account, "SIMULATED. ಬಸ್ ಮಾಹಿತಿ: ಪ್ರಯಾಣ ರದ್ದು", "waiting"]].sort());

  // Only riders of these trips: no other student, no staff, and no other college got a bus alert from these incidents.
  const reached = (await owner.query<{ institution_id: string; account_id: string }>(`SELECT DISTINCT institution_id,account_id FROM push_message
    WHERE created_at>=(SELECT created_at FROM transport_disruption WHERE institution_id=$1 AND id=$2) AND title LIKE 'SIMULATED.%'`, [f.institution, incident])).rows;
  assert.deepEqual(reached.map(r => r.account_id).sort(), [en.account, kn.account].sort());
  assert.ok(reached.every(r => r.institution_id === f.institution));
  await saveSubscriptions(en, roleKinds.student, { in_app: [...roleKinds.student], phone: ["bus"] });
});

test("an unowned safety report pages the office and the principal by phone, and is skipped once it has an owner", async () => {
  await subscribe("admin", "mira");
  await subscribe("principal", "leela");
  const escalated = async (title: string) => {
    const id = await openCase(as.get("student")!, { kind: "safety", title: `${title} ${tag}`, body: "Loose railing on the second floor" });
    await owner.query("UPDATE case_record SET created_at=now()-interval '3 days' WHERE institution_id=$1 AND id=$2", [f.institution, id]);
    await owner.query(`UPDATE job SET run_after=now() WHERE rule_key='safety-escalate' AND status='queued'
      AND event_id IN (SELECT id FROM audit_event WHERE entity_id=$1)`, [id]);
    const alerted = async () => (await owner.query("SELECT count(*)::int AS n FROM notification WHERE institution_id=$1 AND entity_id=$2 AND kind='case'", [f.institution, id])).rows[0].n;
    for (let n = 0; n < 50 && (await alerted()) < 2; n++) await runJobs({ worker: "push-test" });
    assert.equal(await alerted(), 2);
    return id;
  };
  const pages = async (id: string) => (await owner.query<{ id: string; account_id: string; title: string; body: string; url: string; kind: string }>(
    "SELECT id::text,account_id,title,body,url,kind FROM push_message WHERE case_id=$1 ORDER BY account_id", [id])).rows;

  const open = await escalated("Unowned report");
  const paged = await pages(open);
  assert.deepEqual(paged.map(p => p.account_id).sort(), [as.get("admin")!.account, as.get("principal")!.account].sort(), "the office and the principal only");
  assert.ok(paged.every(p => p.kind === "safety" && p.title === "Safety report has no owner" && !p.body.includes("railing")), "nothing from the report is copied");
  assert.deepEqual(paged.map(p => new URL(p.url, "https://x.invalid").searchParams.get("role")).sort(), ["admin", "principal"]);
  const service = stub();
  await deliver(paged.map(p => p.id), service.fetch);
  assert.deepEqual(service.mine().map(c => c.url).sort(), [endpoint("leela"), endpoint("mira")]);
  for (const p of paged) assert.equal((await message(p.id)).phone_state, "sent");

  // Assigned before the worker got to it: not paged.
  const handled = await escalated("Handled report");
  await assignCase(as.get("admin")!, { case: handled, assignee: as.get("admin")!.account });
  const late = stub();
  await deliver((await pages(handled)).map(p => p.id), late.fetch);
  assert.equal(late.calls.length, 0);
  for (const p of await pages(handled)) assert.deepEqual([(await message(p.id)).phone_state, (await message(p.id)).error_category], ["skipped", "handled"]);

  // The same title on a report that is not a safety report pages nobody.
  const letter = await openCase(as.get("student")!, { kind: "letter", title: `Not safety ${tag}`, body: "Fictional" });
  const { rows: [event] } = await owner.query("SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id LIMIT 1", [f.institution, letter]);
  await owner.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,'case',$4,$5)",
    [f.institution, as.get("admin")!.account, event.id, letter, "A safety report has no owner past the response window"]);
  assert.equal((await pages(letter)).length, 0);
});

test("the office overview shows phone alerts with subscribed members per role, last sends and failures; nobody else sees it", async () => {
  const admin = as.get("admin")!;
  const overview = (await channelOverview(admin, env))!;
  assert.equal(overview.setting.web_push, true);
  assert.equal(overview.push.status.state, "live");
  const roles = Object.fromEntries(overview.push.subscribed.map(r => [r.role, r.members]));
  for (const role of ["student", "admin", "principal"]) assert.ok(roles[role] >= 1, `${role} has a phone set up`);
  assert.ok(overview.push.counts.sent >= 4);
  assert.ok(overview.push.counts.failed >= 1, "the given-up wake-ups count as failed");
  assert.ok(overview.push.lastSent instanceof Date);
  assert.ok(overview.push.recent.length > 0 && overview.push.recent.every(r => ["bus", "transport", "safety"].includes(r.kind)));
  assert.ok(!JSON.stringify(overview.push).includes(host), "no endpoint is shown");
  assert.ok(!JSON.stringify(overview.push).includes(tag), "no title is shown");
  assert.ok(overview.problems.some(p => p.channel === "push"), "phone failures and skips are listed by category");
  assert.ok(overview.push.safetyReach >= 2);
  assert.equal((await channelOverview(admin, {}))!.push.status.state, "not_configured");
  for (const scope of [as.get("faculty")!, as.get("principal")!, { ...as.get("tenant")!, role: "admin" as const }, { ...as.get("student")!, role: "admin" as const }])
    assert.equal(await channelOverview(scope, env), null);
});

test("the key generator and the Node one-liner print a P-256 pair that signs a verifiable VAPID token", () => {
  const generated = generateVapidKeys();
  const printed = Object.fromEntries(execFileSync("sh", ["-c", vapidNodeOneLiner], { encoding: "utf8" }).trim().split("\n").map(l => l.split("=")));
  for (const keys of [generated, { publicKey: printed.NEXUS_PUSH_PUBLIC_KEY, privateKey: printed.NEXUS_PUSH_PRIVATE_KEY }]) {
    const settings = { NEXUS_PUSH_PUBLIC_KEY: keys.publicKey, NEXUS_PUSH_PRIVATE_KEY: keys.privateKey, NEXUS_PUSH_SUBJECT: "mailto:office@college.example" };
    assert.equal(pushStatus(settings).state, "live");
    const header = vapidAuthorization("https://web.push.apple.com/abc", { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: settings.NEXUS_PUSH_SUBJECT });
    assert.ok(verifyVapid(header, keys.publicKey));
  }
  assert.equal(pushStatus({}).state, "not_configured");
  assert.equal(pushStatus({ ...env, NEXUS_PUSH_PUBLIC_KEY: "short" }).state, "not_configured");
  assert.equal(pushStatus({ ...env, NEXUS_PUSH_SUBJECT: "office" }).state, "not_configured");
  assert.ok(!JSON.stringify(pushStatus(env)).includes(env.NEXUS_PUSH_PRIVATE_KEY!), "the status never shows a key");
});
