// covers: AD-002, AD-023
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { auth } from "../lib/auth";
import { notifications } from "../lib/automation";
import { channelOverview, deliverChannels, setChannels } from "../lib/channel-delivery";
import { ChannelError, type FetchLike } from "../lib/channel-transport";
import { DEFAULT_DAILY_CAP, DEFAULT_MONTHLY_CAP, DEFAULT_SIGNIN_RESERVE, mailCaps, mailRoom, mailUsage, noticeOffice, notTaken, returnMail,
  signInLimitMessage, takeMail, withSignInAllowance } from "../lib/email/quota";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

// The email allowance (db/820, lib/email/quota.ts) against real PostgreSQL: the web app's role for sign-in codes, the
// least-privilege worker role for staff email, and stub or console transports only. No real provider is ever called.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const worker2 = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const as = new Map<string, Scope>();
const tag = randomUUID().slice(0, 8);
const realFetch = globalThis.fetch;
const base = { DATABASE_URL: process.env.DATABASE_URL, BETTER_AUTH_URL: "http://127.0.0.1:3000" };
const resend = { ...base, NEXUS_MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_not_a_real_key", NEXUS_MAIL_FROM: "NEXUS <alerts@college.example>" };
const local = { ...base, NEXUS_MAIL_PROVIDER: "console", NEXUS_SMS_PROVIDER: "console" };
const capped = (daily: number, reserve: number, monthly = 3000) =>
  ({ ...local, NEXUS_MAIL_DAILY_CAP: String(daily), NEXUS_MAIL_SIGNIN_RESERVE: String(reserve), NEXUS_MAIL_MONTHLY_CAP: String(monthly) });
const events: string[] = [];
let savedQuota: Record<string, unknown>[] = [], savedNotices: Record<string, unknown>[] = [], savedSettings: Record<string, unknown>[] = [];
const savedEnv = { daily: process.env.NEXUS_MAIL_DAILY_CAP, monthly: process.env.NEXUS_MAIL_MONTHLY_CAP, reserve: process.env.NEXUS_MAIL_SIGNIN_RESERVE };

const counts = async () => (await owner.query<{ period: string; sign_in: number; staff: number }>(
  "SELECT period,sign_in,staff FROM mail_quota ORDER BY period,starts")).rows.map(r => [r.period, r.sign_in, r.staff]);
/** Put today's and this month's counters at given values (UTC), as the real counter would hold them. */
async function setCounts(day: [number, number], month: [number, number] = day) {
  await owner.query("DELETE FROM mail_quota");
  await owner.query(`INSERT INTO mail_quota (period,starts,sign_in,staff) VALUES
    ('day',(clock_timestamp() AT TIME ZONE 'UTC')::date,$1,$2),('month',date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date,$3,$4)`, [...day, ...month]);
}
const take = (kind: "sign_in" | "staff", env: Record<string, string | undefined>, store: Pick<Pool, "query"> = db) => takeMail(kind, { env, store });
const rowsOf = async (entities: string[]) => (await owner.query<{ entity_id: string; state: string; attempts: number; error_category: string | null; destination: string | null }>(
  "SELECT entity_id,state,attempts,error_category,destination FROM channel_delivery WHERE entity_id = ANY($1::uuid[]) ORDER BY id", [entities])).rows;
const mailed = async (prefix = "") => (await owner.query<{ subject: string }>("SELECT subject FROM dev_mailbox WHERE subject LIKE $1 AND subject LIKE $2 ORDER BY id",
  [`%${tag}%`, `${prefix}%`])).rows.map(r => r.subject);
let since = new Date(0);
/** The office notices made during the current test. */
const notices = async () => (await owner.query<{ institution_id: string; recipient_id: string; title: string }>(
  "SELECT institution_id,recipient_id,title FROM notification WHERE kind='mail_limit' AND created_at>=$1 ORDER BY institution_id,recipient_id", [since])).rows;

/** A stored staff notification as a handler inserts it (the db/665 trigger queues the email). */
async function notify(alias: string, title: string) {
  const entity = randomUUID();
  const { rows: [event] } = await owner.query<{ id: string }>("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$3,'test.mailcap') RETURNING id::text",
    [f.institution, as.get("admin")!.account, entity]);
  events.push(event.id);
  await worker.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,'request',$4,$5)",
    [f.institution, as.get(alias)!.account, event.id, entity, `${title} ${tag}`]);
  return entity;
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL])
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  globalThis.fetch = (() => { throw new Error("Tests must never call the real network."); }) as typeof fetch;
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    assert.ok(row, "Seed the fictional accounts before running integration tests.");
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
  savedQuota = (await owner.query("SELECT * FROM mail_quota")).rows;
  savedNotices = (await owner.query("SELECT * FROM mail_limit_notice")).rows;
  savedSettings = (await owner.query("SELECT * FROM channel_setting")).rows;
  // A temporary office post at the other college: it shares the server's email account, so it gets its own notice.
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin') ON CONFLICT DO NOTHING", [f.otherInstitution, as.get("tenant")!.account]);
});
beforeEach(async () => {
  for (const key of ["NEXUS_MAIL_DAILY_CAP", "NEXUS_MAIL_MONTHLY_CAP", "NEXUS_MAIL_SIGNIN_RESERVE"]) delete process.env[key];
  await owner.query("DELETE FROM mail_quota");
  await owner.query("DELETE FROM mail_limit_notice");
  await owner.query("DELETE FROM channel_setting");
  since = (await owner.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0].now;
  await owner.query(`UPDATE channel_delivery SET state='skipped',error_category='switched_off',destination=NULL,message=NULL,lease_until=NULL,lease_token=NULL,
    finished_at=now() WHERE state IN ('queued','sending','failed')`);
});
after(async () => {
  globalThis.fetch = realFetch;
  for (const [key, value] of [["NEXUS_MAIL_DAILY_CAP", savedEnv.daily], ["NEXUS_MAIL_MONTHLY_CAP", savedEnv.monthly], ["NEXUS_MAIL_SIGNIN_RESERVE", savedEnv.reserve]] as const)
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  try {
    const limitEvents = (await owner.query("SELECT id FROM audit_event WHERE action='email.limit_reached'")).rows.map(r => r.id);
    await owner.query("DELETE FROM notification WHERE event_id = ANY($1::bigint[])", [[...events, ...limitEvents]]);
    await owner.query("DELETE FROM audit_event WHERE id = ANY($1::bigint[])", [[...events, ...limitEvents]]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [f.otherInstitution, as.get("tenant")!.account]);
    await owner.query("DELETE FROM mail_quota");
    for (const q of savedQuota) await owner.query("INSERT INTO mail_quota (period,starts,sign_in,staff) VALUES ($1,$2,$3,$4)", [q.period, q.starts, q.sign_in, q.staff]);
    await owner.query("DELETE FROM mail_limit_notice");
    for (const n of savedNotices) await owner.query("INSERT INTO mail_limit_notice (institution_id,day,reason,created_at) VALUES ($1,$2,$3,$4)",
      [n.institution_id, n.day, n.reason, n.created_at]);
    await owner.query("DELETE FROM channel_setting");
    for (const s of savedSettings) await owner.query("INSERT INTO channel_setting (institution_id,staff_email,safety_sms,changed_by,changed_at) VALUES ($1,$2,$3,$4,$5)",
      [s.institution_id, s.staff_email, s.safety_sms, s.changed_by, s.changed_at]);
    await owner.query("DELETE FROM dev_mailbox WHERE subject LIKE $1 OR to_email LIKE $1", [`%${tag}%`]);
  } finally {
    await Promise.all([db.end(), owner.end(), worker.end(), worker2.end()]);
  }
});

test("caps come from env: Resend's free plan by default, invalid values never lift a cap, and local mail is unaffected unless a cap is set", () => {
  assert.deepEqual(mailCaps(resend), { daily: DEFAULT_DAILY_CAP, monthly: DEFAULT_MONTHLY_CAP, reserve: DEFAULT_SIGNIN_RESERVE });
  assert.deepEqual([DEFAULT_DAILY_CAP, DEFAULT_MONTHLY_CAP, DEFAULT_SIGNIN_RESERVE], [100, 3000, 30]);
  assert.equal(mailCaps(local), null, "the console adapter is not capped by default");
  assert.equal(mailCaps({ ...local, NEXUS_MAIL_DAILY_CAP: " " }), null);
  assert.deepEqual(mailCaps({ ...local, NEXUS_MAIL_DAILY_CAP: "40" }), { daily: 40, monthly: 3000, reserve: 30 });
  assert.deepEqual(mailCaps({ ...resend, NEXUS_MAIL_DAILY_CAP: "0", NEXUS_MAIL_MONTHLY_CAP: "-5", NEXUS_MAIL_SIGNIN_RESERVE: "lots" }),
    { daily: 100, monthly: 3000, reserve: 30 }, "a typo keeps the default rather than removing the limit");
  assert.deepEqual(mailCaps({ ...resend, NEXUS_MAIL_DAILY_CAP: "20", NEXUS_MAIL_SIGNIN_RESERVE: "50" }), { daily: 20, monthly: 3000, reserve: 20 }, "reserve never exceeds a cap");
  assert.deepEqual(mailCaps({ ...resend, NEXUS_MAIL_SIGNIN_RESERVE: "0" }), { daily: 100, monthly: 3000, reserve: 0 });
  // Only a certain refusal gives an email back; a timeout or a network error may have been sent.
  assert.deepEqual(["auth", "rejected", "rate_limited", "provider_unavailable", "invalid_destination", "not_configured", "timeout", "network"]
    .map(c => notTaken(new ChannelError(c as never, "email"))), [true, true, true, true, true, true, false, false]);
  assert.equal(notTaken(new Error("x")), false);
});

test("exact cap: the 99th and 100th email of the day go, the 101st is refused, and the office is told once", async () => {
  const env = { ...resend };
  await setCounts([98, 0]);
  assert.deepEqual(await take("sign_in", env), { ok: true, day: new Date().toISOString().slice(0, 10) });  // 99th
  assert.equal((await take("sign_in", env, worker)).ok, true);                                              // 100th
  assert.deepEqual(await take("sign_in", env), { ok: false, reason: "day" });                               // 101st
  assert.deepEqual(await take("sign_in", env, worker), { ok: false, reason: "day" });
  assert.deepEqual(await counts(), [["day", 100, 0], ["month", 100, 0]], "a refusal counts nothing");
  const told = await notices();
  assert.deepEqual(told.filter(n => n.institution_id === f.institution).map(n => n.recipient_id), [as.get("admin")!.account], "each office account, once");
  assert.deepEqual(told.filter(n => n.institution_id === f.otherInstitution).map(n => n.recipient_id), [as.get("tenant")!.account], "the other college shares the account");
  assert.match(told[0].title, /^Email reached today's limit/);
  await noticeOffice("day");
  assert.equal((await notices()).length, 2, "still once per day");

  // From zero: exactly 100 go.
  await owner.query("DELETE FROM mail_quota");
  const results: boolean[] = [];
  for (let n = 0; n < 101; n++) results.push((await take("sign_in", env)).ok);
  assert.deepEqual([results.filter(Boolean).length, results[99], results[100]], [100, true, false]);
  // A refused or unsent email given back is counted no more; giving back with no cap does nothing.
  await returnMail("sign_in", new Date().toISOString().slice(0, 10));
  assert.deepEqual(await counts(), [["day", 99, 0], ["month", 99, 0]]);
  await returnMail("sign_in", null);
  assert.deepEqual(await counts(), [["day", 99, 0], ["month", 99, 0]]);
});

test("the sign-in reserve: staff email stops at the cap minus the reserve, sign-in codes still use the rest", async () => {
  const env = { ...resend };
  const staff: boolean[] = [];
  for (let n = 0; n < 75; n++) staff.push((await take("staff", env, worker)).ok);
  assert.equal(staff.filter(Boolean).length, 70, "100 a day minus 30 kept for sign-in codes");
  assert.deepEqual(await counts(), [["day", 0, 70], ["month", 0, 70]]);
  assert.deepEqual(await mailRoom("staff", { env }), { room: 0, limit: "day" });
  assert.deepEqual(await mailRoom("sign_in", { env }), { room: 30, limit: null });
  const signIn: boolean[] = [];
  for (let n = 0; n < 31; n++) signIn.push((await take("sign_in", env)).ok);
  assert.equal(signIn.filter(Boolean).length, 30, "every reserved code still goes");
  assert.deepEqual(await counts(), [["day", 30, 70], ["month", 30, 70]]);

  // Sign-in codes used first do not raise staff's share: staff stops at 70 emails in total.
  await setCounts([69, 0]);
  assert.deepEqual([(await take("staff", env, worker)).ok, (await take("staff", env, worker)).ok], [true, false]);
});

test("the monthly cap binds too (UTC calendar month), with the same reserve", async () => {
  const env = { ...resend, NEXUS_MAIL_MONTHLY_CAP: "3000" };
  await setCounts([0, 0], [2969, 0]);
  assert.deepEqual(await take("staff", env, worker), { ok: true, day: new Date().toISOString().slice(0, 10) });
  assert.deepEqual(await take("staff", env, worker), { ok: false, reason: "month" }, "staff stops at 2,970 for the month");
  assert.deepEqual(await mailRoom("staff", { env }), { room: 0, limit: "month" });
  for (let n = 0; n < 30; n++) assert.equal((await take("sign_in", env)).ok, true);
  assert.deepEqual(await take("sign_in", env), { ok: false, reason: "month" });
  assert.deepEqual((await mailUsage()).month, { signIn: 2999, staff: 1, total: 3000 });
  assert.match((await notices())[0].title, /^Email reached this month's limit/);
});

test("two workers taking at once never pass the cap", async () => {
  const env = capped(10, 0);
  const all = await Promise.all(Array.from({ length: 40 }, (_, n) => take(n % 3 ? "staff" : "sign_in", env, [db, worker, worker2][n % 3])));
  assert.equal(all.filter(r => r.ok).length, 10);
  const [[, signIn, staffCount]] = await counts();
  assert.equal(Number(signIn) + Number(staffCount), 10);

  // The worker step itself, run twice in parallel on separate connections: exactly the allowance is sent.
  await owner.query("DELETE FROM mail_quota");
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const entities: string[] = [];
  for (let n = 0; n < 8; n++) entities.push(await notify("admin", `Parallel ${n}`));
  const envFive = capped(5, 0);
  await Promise.all([deliverChannels({ pool: worker, env: envFive, limit: 8 }), deliverChannels({ pool: worker2, env: envFive, limit: 8 })]);
  const rows = await rowsOf(entities);
  assert.equal(rows.filter(r => r.state === "sent").length, 5);
  assert.deepEqual(rows.filter(r => r.state !== "sent").map(r => [r.state, r.attempts, r.error_category]), Array(3).fill(["queued", 0, null]),
    "the rest wait untouched: no attempt counted, no failure");
  assert.deepEqual(await counts(), [["day", 0, 5], ["month", 0, 5]]);
  assert.equal((await mailed("Parallel")).length, 5);
});

test("staff email past the cap waits in order and goes out oldest first after the UTC day changes; nothing is dropped or failed", async () => {
  const env = capped(3, 1);  // two staff emails a day, one kept for sign-in codes
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const entities: string[] = [];
  for (const name of ["A", "B", "C", "D", "E"]) entities.push(await notify("admin", `Spill ${name}`));
  const s1 = await deliverChannels({ pool: worker, env });
  assert.deepEqual(s1, { sent: 2, retried: 0, dead: 0, skipped: 0, fenced: 0 });
  assert.deepEqual(await mailed("Spill"), [`Spill A ${tag}`, `Spill B ${tag}`]);
  assert.deepEqual((await rowsOf(entities)).slice(2).map(r => [r.state, r.attempts, r.error_category, r.destination !== null]),
    Array(3).fill(["queued", 0, null, true]));
  // Running again the same day sends nothing and changes nothing.
  assert.deepEqual(await deliverChannels({ pool: worker, env }), { sent: 0, retried: 0, dead: 0, skipped: 0, fenced: 0 });
  assert.deepEqual((await rowsOf(entities)).slice(2).map(r => [r.state, r.attempts]), Array(3).fill(["queued", 0]));
  assert.equal((await notices()).filter(n => n.institution_id === f.institution).length, 1, "the office was told the cap was hit");

  const office = (await channelOverview(as.get("admin")!, env))!.allowance!;
  assert.deepEqual([office.level, office.limit, office.waitingForReset, office.today.staff], ["staff_paused", "day", 3, 2]);
  const overview = (await channelOverview(as.get("admin")!, env))!;
  assert.equal(overview.email.counts.failed, 0, "held emails are not failures");
  assert.ok(!(await rowsOf(entities)).some(r => ["failed", "dead", "skipped"].includes(r.state)), "and not skipped either");

  // The UTC day changes: yesterday's count stays with yesterday.
  await owner.query("UPDATE mail_quota SET starts=starts-1 WHERE period='day'");
  assert.deepEqual(await deliverChannels({ pool: worker, env }), { sent: 2, retried: 0, dead: 0, skipped: 0, fenced: 0 });
  assert.deepEqual(await mailed("Spill"), ["A", "B", "C", "D"].map(n => `Spill ${n} ${tag}`), "oldest first");
  assert.deepEqual((await rowsOf(entities)).map(r => r.state), ["sent", "sent", "sent", "sent", "queued"]);
  await owner.query("DELETE FROM mail_quota WHERE period='day' AND starts=(clock_timestamp() AT TIME ZONE 'UTC')::date");  // another new day
  await deliverChannels({ pool: worker, env });
  assert.deepEqual((await rowsOf(entities)).map(r => [r.state, r.attempts, r.destination]), Array(5).fill(["sent", 1, null]));
  assert.deepEqual(await mailed("Spill"), ["A", "B", "C", "D", "E"].map(n => `Spill ${n} ${tag}`));
});

test("a provider refusal gives the email back; a timeout keeps its count; retries and backoff are unchanged", async () => {
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const refused = await notify("admin", "Refused");
  const stub = (answer: () => Response): FetchLike => async () => answer();
  await deliverChannels({ pool: worker, env: resend, fetch: stub(() => new Response("{}", { status: 503 })) });
  assert.deepEqual((await rowsOf([refused])).map(r => [r.state, r.attempts, r.error_category]), [["failed", 1, "provider_unavailable"]]);
  assert.deepEqual(await counts(), [["day", 0, 0], ["month", 0, 0]], "Resend did not take it, so it does not count");
  const slow = await notify("admin", "Slow");
  await deliverChannels({ pool: worker, env: resend, fetch: async () => { throw new DOMException("timed out", "TimeoutError"); } });
  assert.deepEqual((await rowsOf([slow])).map(r => [r.state, r.error_category]), [["failed", "timeout"]]);
  assert.deepEqual(await counts(), [["day", 0, 1], ["month", 0, 1]], "it may have been sent, so it counts");
  await owner.query("UPDATE channel_delivery SET next_attempt_at=now() WHERE entity_id = ANY($1::uuid[])", [[refused, slow]]);
  await deliverChannels({ pool: worker, env: resend, fetch: stub(() => new Response(JSON.stringify({ id: "re_ok" }), { status: 200 })) });
  assert.deepEqual((await rowsOf([refused, slow])).map(r => [r.state, r.attempts]), [["sent", 2], ["sent", 2]]);
  assert.deepEqual(await counts(), [["day", 0, 3], ["month", 0, 3]]);
});

test("the office sees today's and this month's counts, a warning at 80% and at the cap, and only its own waiting emails", async () => {
  const env = { ...resend, NEXUS_MAIL_SIGNIN_RESERVE: "10" };
  const level = async () => (await channelOverview(as.get("admin")!, env))!.allowance!;
  await setCounts([40, 39], [500, 279]);
  const at79 = await level();
  assert.deepEqual([at79.level, at79.today, at79.month, at79.caps], ["ok", { signIn: 40, staff: 39, total: 79 }, { signIn: 500, staff: 279, total: 779 },
    { daily: 100, monthly: 3000, reserve: 10 }]);
  assert.equal(at79.resetsAt.toISOString(), new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1)).toISOString());
  await setCounts([40, 40], [500, 280]);
  assert.equal((await level()).level, "warning", "80% of the day");
  await setCounts([10, 10], [1200, 1200]);
  assert.equal((await level()).level, "warning", "80% of the month");
  await setCounts([40, 50]);
  assert.deepEqual([(await level()).level, (await level()).limit], ["staff_paused", "day"]);
  await setCounts([50, 50]);
  assert.deepEqual([(await level()).level, (await level()).limit], ["reached", "day"]);

  // Waiting emails are this college's only; other roles and colleges see nothing of it.
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  await notify("admin", "Waiting");
  assert.equal((await level()).waitingForReset, 1);
  const other = (await channelOverview({ ...as.get("tenant")!, role: "admin" }, env))!.allowance!;
  assert.deepEqual([other.waitingForReset, other.today.total], [0, 100], "the shared count, but not the other college's queue");
  for (const alias of ["faculty", "hod", "principal", "student"]) assert.equal(await channelOverview(as.get(alias)!, env), null, alias);
  assert.equal((await channelOverview(as.get("admin")!, local))!.allowance, null, "no limit in local test mode");

  // The notice reaches the office inbox with a link to the channel page; nobody else sees it.
  await noticeOffice("day");
  const inbox = await notifications(as.get("admin")!);
  assert.ok(inbox.some(n => n.kind === "mail_limit" && n.entity_id === f.institution && /today's limit/.test(n.title)));
  assert.ok(!(await notifications(as.get("principal")!)).some(n => n.kind === "mail_limit"));
  assert.ok(!(await notifications({ ...as.get("admin")!, role: "faculty" })).some(n => n.kind === "mail_limit"));
  const { rows: [audit] } = await owner.query("SELECT ref FROM audit_event WHERE institution_id=$1 AND action='email.limit_reached' ORDER BY id DESC LIMIT 1", [f.institution]);
  assert.equal(audit.ref, "system;limit=day");
  // The notice is never emailed: the delivery trigger ignores its kind.
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM channel_delivery d JOIN notification n ON n.institution_id=d.institution_id AND n.id=d.notification_id WHERE n.kind='mail_limit'")).rows[0].n, 0);
});

test("local console mail is unaffected unless a cap is set", async () => {
  await setChannels(as.get("admin")!, { staffEmail: true, safetySms: false });
  const entities: string[] = [];
  for (let n = 0; n < 4; n++) entities.push(await notify("admin", `Local ${n}`));
  assert.equal((await deliverChannels({ pool: worker, env: local })).sent, 4);
  assert.deepEqual(await counts(), [], "nothing counted");
  assert.deepEqual(await take("sign_in", local), { ok: true, day: null });
  assert.deepEqual(await mailRoom("staff", { env: local }), { room: Infinity, limit: null });
  // With a cap set, the console adapter is capped the same way.
  const more = [await notify("admin", "Local capped 1"), await notify("admin", "Local capped 2")];
  assert.equal((await deliverChannels({ pool: worker, env: capped(2, 1) })).sent, 1);
  assert.deepEqual((await rowsOf(more)).map(r => r.state), ["sent", "queued"]);
});

test("sign-in codes: the page reserves first and says plainly when email is at its limit; a code is never silently lost", async () => {
  process.env.NEXUS_MAIL_DAILY_CAP = "100";
  const [a, b] = [Math.floor(Math.random() * 250) + 1, Math.floor(Math.random() * 250) + 1];
  let ip = 0;
  const post = (email: string) => auth.handler(new Request(new URL("/api/auth/email-otp/send-verification-otp", process.env.BETTER_AUTH_URL), {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.19.${a}.${(b + ip++) % 250 + 1}` },
    body: JSON.stringify({ email, type: "sign-in" }) }));
  const inbox = async (email: string) => (await owner.query("SELECT count(*)::int AS n FROM dev_mailbox WHERE to_email=$1", [email])).rows[0].n as number;

  // At the cap: the page is told, nothing is sent, nothing counted, and the auth library is never asked.
  await setCounts([100, 0]);
  const blocked = `blocked-${tag}@nexus.example.invalid`;
  let asked = false;
  assert.deepEqual(await withSignInAllowance(async () => { asked = true; return post(blocked); }), { refused: "day" });
  assert.equal(asked, false);
  assert.equal(await inbox(blocked), 0);
  assert.equal(signInLimitMessage("day"),
    "Email is at today's limit, so no code was sent. Sign in with your password, try again after 5:30 AM India time, or ask the college office.");
  assert.match(signInLimitMessage("month"), /^Email is at this month's limit, so no code was sent\./);

  // Staff email cannot use the sign-in reserve, so a sign-in code still goes when staff email is paused.
  await setCounts([0, 70]);
  const person = `person-${tag}@nexus.example.invalid`;
  const sent = await withSignInAllowance(() => post(person));
  assert.equal(sent.refused, null);
  assert.equal(sent.refused === null && sent.value.status, 200);
  assert.equal(await inbox(person), 1);
  assert.deepEqual(await counts(), [["day", 1, 70], ["month", 1, 70]], "the reservation was used, not counted twice");

  // The per-email limit (5 an hour) sends no sixth code, and that reservation is given back.
  for (let n = 0; n < 5; n++) await withSignInAllowance(() => post(person));
  assert.equal(await inbox(person), 5);
  assert.deepEqual(await counts(), [["day", 5, 70], ["month", 5, 70]]);

  // A request that never reaches the code sender (another type) gives its reservation back.
  await withSignInAllowance(() => auth.handler(new Request(new URL("/api/auth/email-otp/send-verification-otp", process.env.BETTER_AUTH_URL), {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.19.${a}.${(b + ip++) % 250 + 1}` },
    body: JSON.stringify({ email: person, type: "email-verification" }) })));
  assert.deepEqual(await counts(), [["day", 5, 70], ["month", 5, 70]]);

  // Called from anywhere else at the cap, the code sender takes its own slot, sends nothing, and the office is told.
  await setCounts([100, 0]);
  const direct = `direct-${tag}@nexus.example.invalid`;
  assert.equal((await post(direct)).status, 200, "the auth library answers the same either way");
  assert.equal(await inbox(direct), 0);
  assert.ok((await notices()).some(n => n.institution_id === f.institution));
});

test("only the two functions change the counters: the app and the worker cannot write them or the notices", async () => {
  for (const pool of [db, worker] as const) {
    for (const sql of ["UPDATE mail_quota SET staff=0", "DELETE FROM mail_quota", "INSERT INTO mail_quota (period,starts) VALUES ('day','2020-01-01')",
      "DELETE FROM mail_limit_notice", `INSERT INTO mail_limit_notice (institution_id,day,reason) VALUES ('${f.institution}','2020-01-01','day')`])
      await assert.rejects(pool.query(sql), (e: { code?: string }) => e.code === "42501", sql);
    for (const args of [["bulk", 10, 10, 0], ["staff", 0, 10, 0], ["staff", 10, 10, -1]])
      await assert.rejects(pool.query("SELECT * FROM mail_quota_take($1,$2,$3,$4)", args), (e: { code?: string }) => e.code === "22023");
    await assert.rejects(pool.query("SELECT mail_limit_notify('week')"), (e: { code?: string }) => e.code === "22023");
  }
  await setCounts([5, 5]);
  await db.query("SELECT mail_quota_give('bulk', (clock_timestamp() AT TIME ZONE 'UTC')::date)");
  assert.deepEqual(await counts(), [["day", 5, 5], ["month", 5, 5]], "an unknown kind gives nothing back");
});
