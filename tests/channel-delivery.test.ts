// covers: AD-023, OP-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { runJobs } from "../lib/automation";
import { assignCase, openCase } from "../lib/cases";
import { channelOverview, deliverChannels, deliveryBackoffSeconds, setChannels } from "../lib/channel-delivery";
import type { FetchLike } from "../lib/channel-transport";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

// The worker step runs here as the real least-privilege nexus_worker role, against real PostgreSQL, with stub provider
// transports. The real fetch is replaced by one that fails the test.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const as = new Map<string, Scope>();
const email = new Map<string, string>();
const tag = randomUUID().slice(0, 8);
const realFetch = globalThis.fetch;
const SID = `AC${"0123456789abcdef".repeat(2)}`;
const base = { DATABASE_URL: process.env.DATABASE_URL, BETTER_AUTH_URL: "http://127.0.0.1:3000" };
const resend = { ...base, NEXUS_MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_not_a_real_key", NEXUS_MAIL_FROM: "NEXUS <alerts@college.example>",
  NEXUS_SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: "token-not-real", TWILIO_FROM: "+15005550006" };
const consoleEnv = { ...base, NEXUS_MAIL_PROVIDER: "console", NEXUS_SMS_PROVIDER: "console" };
const tenantAdmin = () => ({ ...as.get("tenant")!, role: "admin" as const });
let savedSettings: Record<string, unknown>[] = [];
let savedPhones: Record<string, unknown>[] = [];
const events: string[] = [];

type Call = { url: string; init: RequestInit };
const stub = (answer: (call: Call) => Response | Promise<Response> = () => new Response(JSON.stringify({ id: `re_${randomUUID()}`, sid: `SM${randomUUID().replace(/-/g, "")}` }), { status: 200 })) => {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => { const call = { url, init }; calls.push(call); return answer(call); };
  return { calls, fetch };
};
type Row = { id: string; channel: string; purpose: string; recipient_id: string; destination: string | null; message: string | null; state: string; attempts: number;
  next_attempt_at: Date; provider: string | null; provider_message_id: string | null; error_category: string | null; wait: number };
const rows = async (entity: string) => (await owner.query<Row>(`SELECT id::text,channel,purpose,recipient_id,destination,message,state,attempts,next_attempt_at,provider,
  provider_message_id,error_category,round(extract(epoch FROM next_attempt_at-clock_timestamp()))::int AS wait FROM channel_delivery WHERE entity_id=$1 ORDER BY channel,recipient_id`, [entity])).rows;
const deliver = (env: Record<string, string | undefined>, fetch?: FetchLike) => deliverChannels({ pool: worker, env, fetch });
const rejects = (run: () => Promise<unknown>) => assert.rejects(run, (e: unknown) => e instanceof WorkflowError || (e as Error).name === "ZodError");

/** A stored notification exactly as a handler would insert it, inserted by the worker role. */
async function notify(alias: string, kind: string, title = `Work update ${tag}`, entity: string = randomUUID(), institution = f.institution) {
  const { rows: [event] } = await owner.query<{ id: string }>("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$3,'test.channel') RETURNING id::text",
    [institution, as.get("admin")!.account, entity]);
  events.push(event.id);
  await worker.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,$4,$5,$6)",
    [institution, as.get(alias)!.account, event.id, kind, entity, title]);
  return entity;
}
/** Open a safety report and run the real safety-escalate handler past its window. */
async function escalatedSafety(title: string) {
  const id = await openCase(as.get("student")!, { kind: "safety", title: `${title} ${tag}`, body: "Loose railing on the second floor" });
  await owner.query("UPDATE case_record SET created_at=now()-interval '3 days' WHERE institution_id=$1 AND id=$2", [f.institution, id]);
  await owner.query(`UPDATE job SET run_after=now() WHERE rule_key='safety-escalate' AND status='queued'
    AND event_id IN (SELECT id FROM audit_event WHERE entity_id=$1)`, [id]);
  const alerted = async () => (await owner.query("SELECT count(*)::int AS n FROM notification WHERE institution_id=$1 AND entity_id=$2 AND kind='case'", [f.institution, id])).rows[0].n;
  for (let n = 0; n < 50 && (await alerted()) < 2; n++) await runJobs({ worker: "channel-test" });
  assert.equal(await alerted(), 2, "the office and the principal got the in-app alert");
  return id;
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL])
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  globalThis.fetch = (() => { throw new Error("Tests must never call the real network."); }) as typeof fetch;
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id,email FROM "user" WHERE email=$1', [demoEmail(alias)]);
    assert.ok(row, "Seed the fictional accounts before running integration tests.");
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
    email.set(alias, row.email);
  }
  savedSettings = (await owner.query("SELECT * FROM channel_setting")).rows;
  savedPhones = (await owner.query("SELECT institution_id,account_id,phone FROM person_detail WHERE account_id = ANY($1)",
    [["admin", "principal"].map(a => as.get(a)!.account)])).rows;
  // A temporary office post at the other college, for tenant isolation.
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin') ON CONFLICT DO NOTHING", [f.otherInstitution, as.get("tenant")!.account]);
  // Run leftover due jobs from earlier files while every channel is off, so they cannot queue deliveries here.
  await owner.query("DELETE FROM channel_setting");
  for (let n = 0; n < 50 && Object.values(await runJobs({ worker: "channel-test" })).some(Boolean); n++);
});
beforeEach(async () => {
  await owner.query("DELETE FROM channel_setting");
  // The Resend env here is capped at the free plan's 100 a day (db/820); start each test from an unused allowance so
  // repeated runs on one day never reach it. tests/mail-cap.test.ts covers the cap itself.
  await owner.query("DELETE FROM mail_quota");
  // Earlier tests' deliveries are finished so each test sees only its own rows being claimed.
  await owner.query(`UPDATE channel_delivery SET state='skipped',error_category='switched_off',destination=NULL,message=NULL,lease_until=NULL,lease_token=NULL,
    finished_at=now() WHERE state IN ('queued','sending','failed')`);
});
after(async () => {
  globalThis.fetch = realFetch;
  try {
    const caseIds = (await owner.query("SELECT id FROM case_record WHERE institution_id=$1 AND title LIKE $2", [f.institution, `% ${tag}`])).rows.map(r => r.id);
    await owner.query("DELETE FROM notification WHERE event_id = ANY($1::bigint[]) OR entity_id = ANY($2::uuid[])", [events, caseIds]);
    await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, caseIds]);
    await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id=ANY($2)", [f.institution, caseIds]);
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [f.institution, caseIds]);
    await owner.query("DELETE FROM audit_event WHERE id = ANY($1::bigint[])", [events]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [f.otherInstitution, as.get("tenant")!.account]);
    await owner.query("DELETE FROM channel_setting");
    for (const s of savedSettings) await owner.query("INSERT INTO channel_setting (institution_id,staff_email,safety_sms,changed_by,changed_at) VALUES ($1,$2,$3,$4,$5)",
      [s.institution_id, s.staff_email, s.safety_sms, s.changed_by, s.changed_at]);
    await owner.query("DELETE FROM person_detail WHERE account_id = ANY($1)", [["admin", "principal"].map(a => as.get(a)!.account)]);
    for (const p of savedPhones) await owner.query("INSERT INTO person_detail (institution_id,account_id,phone) VALUES ($1,$2,$3)", [p.institution_id, p.account_id, p.phone]);
    await owner.query("DELETE FROM dev_mailbox WHERE subject LIKE $1", [`%${tag}%`]);
    await owner.query("DELETE FROM dev_sms WHERE body LIKE $1", [`%${tag}%`]);
  } finally {
    await Promise.all([db.end(), owner.end(), worker.end()]);
  }
});

test("only an office member changes the channels; each change is audited and stays in its own college", async () => {
  for (const alias of ["faculty", "hod", "principal", "student"]) await rejects(() => setChannels(as.get(alias)!, { staffEmail: true, safetySms: true }));
  await rejects(() => setChannels({ ...as.get("faculty")!, role: "admin" }, { staffEmail: true, safetySms: true }));  // no office post
  await rejects(() => setChannels({ ...tenantAdmin(), institution: f.institution }, { staffEmail: true, safetySms: true }));
  await rejects(() => setChannels(as.get("admin")!, { staffEmail: "yes", safetySms: true }));
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM channel_setting")).rows[0].n, 0, "refused changes stored nothing");
  for (const alias of ["faculty", "principal", "student"]) assert.equal(await channelOverview(as.get(alias)!), null, alias);

  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const { rows: [audit] } = await owner.query("SELECT actor_id,ref FROM audit_event WHERE institution_id=$1 AND action='channels.changed' ORDER BY id DESC LIMIT 1", [f.institution]);
  assert.deepEqual(audit, { actor_id: as.get("admin")!.account, ref: "staff_email=on;safety_sms=off" });
  const ours = (await channelOverview(as.get("admin")!, resend))!;
  assert.deepEqual([ours.setting.staff_email, ours.setting.safety_sms, ours.setting.changed_by], [true, false, "Mira Bose"]);
  const theirs = (await channelOverview(tenantAdmin(), resend))!;
  assert.deepEqual([theirs.setting.staff_email, theirs.setting.safety_sms, theirs.setting.changed_at], [false, false, null], "the other college is untouched");
});

test("only staff work kinds to current staff are queued, only where the college switched email on", async () => {
  const off = await notify("admin", "request");
  assert.deepEqual(await rows(off), [], "nothing is queued while both channels are off");
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });

  const request = await notify("admin", "request", `New service request awaiting review ${tag}`);
  const [queued] = await rows(request);
  assert.deepEqual([queued.channel, queued.purpose, queued.destination, queued.message, queued.state, queued.attempts],
    ["email", "staff_update", email.get("admin"), `New service request awaiting review ${tag}`, "queued", 0]);
  for (const kind of ["followup", "case"]) assert.equal((await rows(await notify("admin", kind))).length, 1, kind);
  assert.equal((await rows(await notify("principal", "escalation"))).length, 1);
  assert.equal((await rows(await notify("faculty", "case"))).length, 1);
  assert.equal((await rows(await notify("hod", "case"))).length, 1);
  for (const [alias, kind] of [["student", "case"], ["student", "assignment"], ["faculty", "meeting"], ["faculty", "attendance"], ["admin", "partnership"], ["admin", "meeting"]])
    assert.deepEqual(await rows(await notify(alias, kind)), [], `${alias} ${kind}`);

  // A member who muted a kind in the app is not emailed it either.
  await owner.query(`INSERT INTO account_preference (institution_id,account_id,muted_kinds) VALUES ($1,$2,'{case}')
    ON CONFLICT (institution_id,account_id) DO UPDATE SET muted_kinds='{case}'`, [f.institution, as.get("hod")!.account]);
  try { assert.deepEqual(await rows(await notify("hod", "case")), []); }
  finally { await owner.query("UPDATE account_preference SET muted_kinds='{}' WHERE institution_id=$1 AND account_id=$2", [f.institution, as.get("hod")!.account]); }

  // The other college never switched it on: its office gets nothing by email.
  assert.deepEqual(await rows(await notify("tenant", "request", `Other college ${tag}`, randomUUID(), f.otherInstitution)), []);
});

test("the worker sends through Resend once, records the provider id, clears the destination and never re-sends", async () => {
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const entity = await notify("admin", "request", `Enrollment-letter request waiting ${tag}`);
  const [row] = await rows(entity);
  const resendStub = stub(() => new Response(JSON.stringify({ id: "re_0001" }), { status: 200 }));
  const summary = await deliver(resend, resendStub.fetch);
  assert.deepEqual(summary, { sent: 1, retried: 0, dead: 0, skipped: 0, fenced: 0 });
  assert.equal(resendStub.calls.length, 1);
  const [{ url, init }] = resendStub.calls;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal((init.headers as Record<string, string>)["Idempotency-Key"], `nexus-delivery-${f.institution}-${row.id}`);
  const body = JSON.parse(String(init.body));
  assert.deepEqual([body.from, body.to, body.subject], ["NEXUS <alerts@college.example>", [email.get("admin")], `Enrollment-letter request waiting ${tag}`]);
  assert.match(body.text, /Open NEXUS to see it and mark it read: http:\/\/127\.0\.0\.1:3000\/notifications/);
  const [sent] = await rows(entity);
  assert.deepEqual([sent.state, sent.provider, sent.provider_message_id, sent.destination, sent.message, sent.error_category, sent.attempts],
    ["sent", "resend", "re_0001", null, null, null, 1]);
  // Re-running the worker, or the same notification arriving again, sends nothing more.
  assert.deepEqual(await deliver(resend, resendStub.fetch), { sent: 0, retried: 0, dead: 0, skipped: 0, fenced: 0 });
  await assert.rejects(worker.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,'request',$4,'x')",
    [f.institution, as.get("admin")!.account, events.at(-1), entity]), (e: { code?: string }) => e.code === "23505");
  assert.equal(resendStub.calls.length, 1);
  assert.equal((await rows(entity)).length, 1);
});

test("a failed send is retried with growing backoff and is dead after five tries, its destination cleared", async () => {
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const entity = await notify("principal", "escalation");
  const failing = stub(() => new Response("{}", { status: 503 }));
  for (let attempt = 1; attempt <= 4; attempt++) {
    assert.equal((await deliver(resend, failing.fetch)).retried, 1, `attempt ${attempt}`);
    const [row] = await rows(entity);
    assert.deepEqual([row.state, row.attempts, row.error_category, row.destination], ["failed", attempt, "provider_unavailable", email.get("principal")]);
    assert.ok(Math.abs(row.wait - deliveryBackoffSeconds(attempt)) <= 2, `waits ${deliveryBackoffSeconds(attempt)} s`);
    assert.equal((await deliver(resend, failing.fetch)).retried, 0, "not due yet");
    await owner.query("UPDATE channel_delivery SET next_attempt_at=now() WHERE entity_id=$1", [entity]);
  }
  assert.deepEqual([30, 60, 120, 240].map((_, n) => deliveryBackoffSeconds(n + 1)), [30, 60, 120, 240]);
  assert.equal((await deliver(resend, failing.fetch)).dead, 1);
  const [dead] = await rows(entity);
  assert.deepEqual([dead.state, dead.attempts, dead.error_category, dead.destination, dead.message], ["dead", 5, "provider_unavailable", null, null]);
  assert.equal(failing.calls.length, 5);
  assert.equal((await deliver(resend, failing.fetch)).dead, 0);
  assert.equal(failing.calls.length, 5, "a dead delivery is never tried again");

  // A refusal that a later try cannot fix (bad key, refused message) is dead at once; a timeout is retried.
  for (const [answer, category, state] of [
    [() => new Response("{}", { status: 401 }), "auth", "dead"], [() => new Response("{}", { status: 422 }), "rejected", "dead"],
    [() => { throw new DOMException("timed out", "TimeoutError"); }, "timeout", "failed"]] as const) {
    const id = await notify("admin", "followup");
    await deliver(resend, stub(answer).fetch);
    const [row] = await rows(id);
    assert.deepEqual([row.state, row.error_category, row.destination === null], [state, category, state === "dead"], category);
  }
});

test("a crashed lease never sends twice: Resend retries with the same key, other providers stop, live leases are left alone", async () => {
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const crash = async (entity: string, lease: string) => owner.query(
    `UPDATE channel_delivery SET state='sending',attempts=1,lease_token=gen_random_uuid(),lease_until=now()+$2::interval WHERE entity_id=$1`, [entity, lease]);

  const held = await notify("admin", "request");
  await crash(held, "1 minute");
  const s = stub();
  await deliver(resend, s.fetch);
  assert.equal(s.calls.length, 0, "another worker's live lease is not stolen");
  assert.equal((await rows(held))[0].state, "sending");

  const resent = await notify("admin", "request");
  await crash(resent, "-1 second");
  await deliver(resend, s.fetch);
  const [row] = await rows(resent);
  assert.equal(s.calls.length, 1);
  assert.equal((s.calls[0].init.headers as Record<string, string>)["Idempotency-Key"], `nexus-delivery-${f.institution}-${row.id}`,
    "the same key the first try used, so Resend drops a duplicate");
  assert.deepEqual([row.state, row.attempts], ["sent", 2]);

  const consoleCrash = await notify("admin", "request", `Crashed console ${tag}`);
  await crash(consoleCrash, "-1 second");
  assert.equal((await deliver(consoleEnv)).dead, 1);
  assert.deepEqual((await rows(consoleCrash)).map(r => [r.state, r.error_category, r.destination]), [["dead", "outcome_unknown", null]]);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM dev_mailbox WHERE subject=$1", [`Crashed console ${tag}`])).rows[0].n, 0,
    "nothing reached the mailbox for the crashed row");
});

test("switched off or unconfigured: waiting deliveries are skipped, their destination cleared, nothing sent", async () => {
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const first = await notify("admin", "request");
  await setChannels(as.get("admin")!, { staffEmail: false, safetySms: false });
  assert.deepEqual((await rows(first)).map(r => [r.state, r.error_category, r.destination, r.message]), [["skipped", "switched_off", null, null]]);

  // Switched off directly between enqueue and send: the worker re-checks before claiming.
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const second = await notify("admin", "request");
  await owner.query("UPDATE channel_setting SET staff_email=false WHERE institution_id=$1", [f.institution]);
  const s = stub();
  assert.equal((await deliver(resend, s.fetch)).skipped, 1);
  assert.deepEqual((await rows(second)).map(r => [r.state, r.error_category, r.destination]), [["skipped", "switched_off", null]]);

  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const third = await notify("admin", "request");
  await deliver({ ...resend, RESEND_API_KEY: "" }, s.fetch);
  assert.deepEqual((await rows(third)).map(r => [r.state, r.error_category, r.destination]), [["skipped", "not_configured", null]]);
  assert.equal(s.calls.length, 0);

  // Someone who left the staff after the alert was queued is not emailed.
  const fourth = await notify("replacement", "case");
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", [f.institution, as.get("replacement")!.account]);
  try {
    await deliver(resend, s.fetch);
    assert.deepEqual((await rows(fourth)).map(r => [r.state, r.error_category]), [["skipped", "not_staff"]]);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [f.institution, as.get("replacement")!.account]);
  }
  assert.equal(s.calls.length, 0);
});

test("the safety page texts the office and principal who have a phone, only for an unowned safety report", async () => {
  await owner.query(`INSERT INTO person_detail (institution_id,account_id,phone) VALUES ($1,$2,'+91 98450 12345')
    ON CONFLICT (institution_id,account_id) DO UPDATE SET phone=EXCLUDED.phone`, [f.institution, as.get("admin")!.account]);
  await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, as.get("principal")!.account]);
  await setChannels(as.get("admin")!, { staffEmail: false, safetySms: true });

  const id = await escalatedSafety("Loose railing");
  const queued = await rows(id);
  const admin = as.get("admin")!.account;
  assert.deepEqual(queued.map(r => [r.channel, r.purpose, r.recipient_id === admin ? "admin" : "principal", r.destination, r.state, r.error_category]).sort(),
    [["sms", "safety_page", "admin", "+919845012345", "queued", null], ["sms", "safety_page", "principal", null, "skipped", "no_phone"]]);
  // Other case alerts are not texted, even to someone with a phone.
  assert.deepEqual(await rows(await notify("admin", "case", "Student support case assigned to you")), []);
  assert.deepEqual(await rows(await notify("admin", "case", "A safety report has no owner past the response window")), [], "same title, but not a safety report");

  const twilio = stub(() => new Response(JSON.stringify({ sid: "SM00000000000000000000000000000001" }), { status: 201 }));
  assert.equal((await deliver(resend, twilio.fetch)).sent, 1);
  assert.equal(twilio.calls.length, 1);
  const [call] = twilio.calls;
  assert.equal(call.url, `https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(call.init.body))), { To: "+919845012345", From: "+15005550006",
    Body: "NEXUS safety alert: A safety report has no owner past the response window. Open NEXUS to assign an owner." });
  const sent = (await rows(id)).find(r => r.recipient_id === admin)!;
  assert.deepEqual([sent.state, sent.provider, sent.provider_message_id, sent.destination, sent.message], ["sent", "twilio", "SM00000000000000000000000000000001", null, null]);

  // A report that gets an owner before the text goes out is not paged.
  const handled = await escalatedSafety("Blocked fire exit");
  await assignCase(as.get("admin")!, { case: handled, assignee: as.get("admin")!.account });
  assert.equal((await deliver(resend, twilio.fetch)).skipped, 1);
  assert.deepEqual((await rows(handled)).filter(r => r.recipient_id === admin).map(r => [r.state, r.error_category, r.destination]), [["skipped", "handled", null]]);
  assert.equal(twilio.calls.length, 1);

  // With the console adapters, the worker stores the text and the email locally, and the office sees the counts.
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: true });
  const local = await escalatedSafety("Exposed wiring");
  assert.equal((await rows(local)).length, 4, "email and text for both people");
  await deliver(consoleEnv);
  assert.deepEqual((await rows(local)).map(r => [r.channel, r.recipient_id === admin ? "admin" : "principal", r.state, r.provider]).sort(),
    [["email", "admin", "sent", "console"], ["email", "principal", "sent", "console"], ["sms", "admin", "sent", "console"], ["sms", "principal", "skipped", null]]);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM dev_sms WHERE to_phone='+919845012345' AND created_at>now()-interval '1 minute'")).rows[0].n >= 1, true);
  const overview = (await channelOverview(as.get("admin")!, consoleEnv))!;
  assert.equal(overview.sms.status.state, "test");
  assert.ok(overview.sms.counts.sent >= 2 && overview.sms.counts.skipped >= 3);
  assert.deepEqual(overview.paging, { people: 2, withPhone: 1 });
  assert.ok(overview.problems.some(p => p.channel === "sms" && p.error_category === "no_phone"));
  const other = (await channelOverview(tenantAdmin(), consoleEnv))!;
  assert.deepEqual([other.sms.counts.sent, other.email.counts.sent, other.problems.length], [0, 0, 0], "the other college sees none of it");
});

test("the worker role sends without reading accounts or phones, and cannot create or delete deliveries", async () => {
  for (const sql of ['SELECT email FROM "user" LIMIT 1', "SELECT phone FROM person_detail LIMIT 1", "SELECT title FROM notification LIMIT 1",
    "DELETE FROM channel_delivery", "UPDATE channel_setting SET staff_email=true"])
    await assert.rejects(worker.query(sql), (e: { code?: string }) => e.code === "42501", sql);
  await assert.rejects(worker.query(`INSERT INTO channel_delivery (institution_id,notification_id,recipient_id,entity_id,channel,purpose,destination,message)
    VALUES ($1,$2,$3,$2,'email','staff_update','x@example.invalid','x')`, [f.institution, randomUUID(), as.get("admin")!.account]), (e: { code?: string }) => e.code === "42501");
  // The web app sees counts and categories, never the destination or the message.
  await assert.rejects(db.query("SELECT destination FROM channel_delivery LIMIT 1"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(db.query("SELECT message FROM channel_delivery LIMIT 1"), (e: { code?: string }) => e.code === "42501");
});
