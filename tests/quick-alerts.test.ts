// covers: AI-013, AD-023, SL-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createAssignment, publishAssignment } from "../lib/assignments";
import { alertsRightAway, automationOverview, notifications, runJobs, setQuickAlerts, setRuleState } from "../lib/automation";
import { closeHostedWorkerPool, handleCronLook, hostedWorkerPass } from "../lib/cron-worker";
import { createRequest, draftNotice, publishNotice, withdrawNotice } from "../lib/connected";
import { createDatabasePool, db, routeDatabase, transaction } from "../lib/db";
import { quickSteps, runLook, runQuickPass, type QuickPass } from "../lib/quick-alerts";
import { LOOK_EVERY_MS, setQueuedWork, startQuickAlerts } from "../lib/queued-work";
import { savePushSubscription, takeAllPushMessages } from "../lib/push";
import { WorkflowError } from "../lib/workflow-error";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// The pass that runs after a web request: real PostgreSQL, the real nexus_app and nexus_worker roles, and a stand-in for the web server that
// does what Next's `after` does (the callback runs once the answer is out, inside the same request).
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), i = f.institution, tag = randomUUID().slice(0, 8), marker = `quick-${tag}`;
const account = (alias: string) => as.get(alias)!.account;
const rows = async <T extends object>(sql: string, params: unknown[] = []) => (await owner.query<T>(sql, params)).rows;
const count = async (sql: string, params: unknown[] = []) => Number((await rows<{ count: string }>(sql, params))[0].count);
const inbox = async (alias: string, title: string) => (await notifications(as.get(alias)!)).filter(n => n.title.includes(title));
let timezone = "", env: Record<string, string> = {};
const realFetch = globalThis.fetch;
const phone = `https://fcm.googleapis.com/fcm/send/quick-${tag}`;
const calls: string[] = [];
let answer: (url: string) => number | Promise<number> = () => 201;
const stub = { fetch: async (url: string) => { calls.push(url); return { status: await answer(url) }; } };
const steps = () => quickSteps({ env, ...stub });

/** A web server: `after` works only inside a request, and its callbacks run when the request's answer is out. */
function server(run: (pool: Pool, look: boolean) => Promise<QuickPass | null> = pool => runQuickPass({ pool, steps: steps() }), now?: () => number) {
  const requests = new AsyncLocalStorage<(() => Promise<void>)[]>();
  const passes: (QuickPass | null)[] = [];
  let background: Promise<unknown>[] = [];
  startQuickAlerts(callback => {
    const store = requests.getStore();
    if (!store) throw new Error("`after` was called outside a request scope.");
    store.push(callback);
  }, async (pool, look) => { const done = await run(pool, look); passes.push(done); return done; }, now);
  return {
    passes,
    /** Answers with the handler's value and the time it took; what `after` collected goes on in the background. */
    async request<T>(handler: () => Promise<T>) {
      const store: (() => Promise<void>)[] = [], begun = performance.now();
      const value = await requests.run(store, handler), ms = performance.now() - begun;
      background.push(requests.run(store, async () => { for (let n = 0; n < store.length; n++) await store[n](); }));
      return { value, ms, scheduled: store.length };
    },
    async settled() { const all = background; background = []; await Promise.all(all); },
  };
}
/** Sets the college's clock to this hour without touching the server's. */
async function clockTo(hour: number) {
  const o = ((hour - new Date().getUTCHours()) % 24 + 24) % 24, e = o > 12 ? o - 24 : o;
  await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, e === 0 ? "UTC" : `Etc/GMT${e > 0 ? "-" : "+"}${Math.abs(e)}`]);
}
const notice = async (title: string) => {
  const id = await draftNotice(as.get("principal")!, `${title} ${tag}`, "Fictional.");
  await publishNotice(as.get("principal")!, id);
  return id;
};
/** A cancelled class of the demo student's course, written the way every action does it: the change and its event in one transaction. */
const cancelClass = (at: number, minutesAgo = 0) => transaction(async client => {
  const id = randomUUID();
  await client.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()+interval '40 days'+make_interval(mins=>$8::int*10),now()+interval '40 days'+make_interval(mins=>$8::int*10+5),'[)'),'cancelled',$7,now())`,
  [i, id, f.offering, f.section, account("faculty"), room, account("admin"), at]);
  await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref,occurred_at) VALUES ($1,$2,$3,'class.cancelled',$4,now()-make_interval(mins=>$5))",
    [i, account("admin"), id, marker, minutesAgo]);
  return id;
});
const room = randomUUID();
const jobOf = async (entity: string, rule = "class-cancel-notify") => (await rows<{ status: string; attempt: number; reason: string | null; id: string }>(
  "SELECT j.id::text,j.status,j.attempt,j.outcome->>'reason' AS reason FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=$1 AND j.rule_key=$2", [entity, rule]))[0];
const told = (entity: string) => count("SELECT count(*) FROM notification WHERE entity_id=$1 AND recipient_id=$2", [entity, account("student")]);
const phoneState = async (title: string) => (await rows<{ phone_state: string; attempts: number; error_category: string | null }>(
  "SELECT phone_state,attempts,error_category FROM push_message WHERE title LIKE $1 AND account_id=$2", [`%${title} ${tag}`, account("student")]))[0];

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL])
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const [row] = await rows<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
  timezone = (await rows<{ timezone: string }>("SELECT timezone FROM institution WHERE id=$1", [i]))[0].timezone;
  globalThis.fetch = (() => { throw new Error("Tests must never call the real network."); }) as typeof fetch;
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  env = { NEXUS_PUSH_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url"),
    NEXUS_PUSH_PRIVATE_KEY: jwk.d!, NEXUS_PUSH_SUBJECT: "mailto:pilot@nexus.example.invalid" };
  Object.assign(process.env, env);
  await savePushSubscription(as.get("student")!, { endpoint: phone });
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, room, `Room ${marker}`]);
});
beforeEach(async () => {
  // What earlier files or tests left is out of the way, the clock is noon and the pass has never run.
  await owner.query("UPDATE job SET status='cancelled',finished_at=now() WHERE status IN ('queued','running')");
  await owner.query("UPDATE push_message SET phone_state='skipped',next_attempt_at=NULL WHERE phone_state IN ('waiting','failed')");
  await owner.query("UPDATE quick_alert_pass SET enabled=true,since=NULL,lease_token=NULL,lease_until=NULL,last_run_at=NULL,looked_at=NULL,reminders_from=now()-interval '1 hour'");
  await owner.query("DELETE FROM channel_setting WHERE institution_id=ANY($1)", [[i, f.otherInstitution]]);
  await clockTo(12);
  answer = () => 201; calls.length = 0;
});
after(async () => {
  setQueuedWork(undefined);
  globalThis.fetch = realFetch;
  try {
    await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, timezone]);
    await owner.query("DELETE FROM channel_setting WHERE institution_id=ANY($1)", [[i, f.otherInstitution]]);
    await owner.query("DELETE FROM push_subscription WHERE endpoint=$1", [phone]);
    await owner.query("DELETE FROM push_message WHERE title LIKE $1", [`%${tag}`]);
    await owner.query("DELETE FROM audit_event WHERE ref=$1", [marker]).catch(() => undefined);
    await owner.query("DELETE FROM class_session WHERE room_id=$1", [room]);
    await owner.query("DELETE FROM campus_resource WHERE id=$1", [room]);
  } finally {
    await Promise.all([owner.end(), db.end(), closeHostedWorkerPool()]);
  }
});

test("a published notice and a cancelled class reach the student within seconds of the request, which does not wait for it", async () => {
  const web = server();
  await web.request(() => db.query("SELECT 1")); await web.settled();  // the first request of a server also looks once
  web.passes.length = 0;
  const begun = performance.now();
  // Looked at inside the request, as the last thing before its answer goes out. After that the pass runs beside this test and may be quicker.
  const { value: { id, early }, ms, scheduled } = await web.request(async () => { const id = await notice("Bring a lab coat"); return { id, early: (await inbox("student", `Bring a lab coat ${tag}`)).length }; });
  assert.equal(scheduled, 1, "the request that queued work scheduled one pass");
  assert.equal(early, 0, "the answer was out before any alert was written");
  await web.settled();
  const total = performance.now() - begun;
  assert.equal((await inbox("student", `New notice: Bring a lab coat ${tag}`)).length, 1);
  assert.deepEqual([await phoneState("Bring a lab coat"), calls], [{ phone_state: "sent", attempts: 1, error_category: null }, [phone]]);
  assert.ok(total < 5_000, `${total} ms from the action to the phone`);
  console.log(`measured: answer after ${Math.round(ms)} ms, inbox and phone told ${Math.round(total)} ms after the action began`);

  const { value: session } = await web.request(() => cancelClass(1)); await web.settled();
  assert.equal(await told(session), 1);
  assert.equal(web.passes.length, 2);
  assert.ok((await jobOf(id, "notice-published-notify")).status === "succeeded");
  // Nobody pretends a worker is running all day because a request did some work.
  assert.equal(await count("SELECT count(*) FROM worker_heartbeat WHERE worker='after-request'"), 0);
});

test("a request that queued nothing schedules nothing, and a change that was rolled back sends nothing", async () => {
  const web = server();
  await web.request(() => db.query("SELECT 1")); await web.settled(); web.passes.length = 0;
  assert.equal((await web.request(() => db.query("SELECT 1"))).scheduled, 0);
  // An event no rule listens to queues no job, so it signals nothing.
  assert.equal((await web.request(() => db.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) VALUES ($1,$2,$3,'grade.draft_saved',$4)", [i, account("faculty"), randomUUID(), marker]))).scheduled, 0);
  const { scheduled } = await web.request(() => transaction(async client => {
    await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) VALUES ($1,$2,$3,'class.cancelled',$4)", [i, account("admin"), randomUUID(), marker]);
    throw new Error("undo");
  }).catch(() => undefined));
  await web.settled();
  assert.deepEqual([scheduled, web.passes], [1, [null]], "the pass found nothing and never took the claim");
  // Outside any request the signal is ignored.
  await cancelClass(2);
});

test("a write outside the request that made the connection is still credited to its own request", async () => {
  const web = server();
  await web.request(() => db.query("SELECT 1")); await web.settled();
  // The same pooled connections serve many requests; each signal must land in the request using the connection at that moment.
  const both = await Promise.all(Array.from({ length: 8 }, (_, n) => web.request(() => n % 2 ? cancelClass(10 + n) : db.query("SELECT pg_sleep(0.01)").then(() => ""))));
  assert.deepEqual(both.map(r => r.scheduled), [0, 1, 0, 1, 0, 1, 0, 1]);
  await web.settled();
});

test("60 requests at once: one pass at a time, few connections, every alert once", async () => {
  let open = 0, most = 0, connections = 0;
  const counted = async (pool: Pool) => {
    most = Math.max(most, ++open);
    const watch = setInterval(() => void count("SELECT count(*) FROM pg_stat_activity WHERE usename='nexus_worker' AND datname=current_database()").then(n => { connections = Math.max(connections, n); }, () => undefined), 5);
    try { return await runQuickPass({ pool, steps: steps() }); } finally { clearInterval(watch); open--; }
  };
  const web = server(counted);
  const alone = await web.request(() => cancelClass(100)); await web.settled();
  const burst = await Promise.all(Array.from({ length: 60 }, (_, n) => web.request(() => cancelClass(101 + n))));
  await web.settled();
  const ids = burst.map(r => r.value);
  assert.equal(await count("SELECT count(*) FROM notification WHERE recipient_id=$1 AND entity_id=ANY($2)", [account("student"), ids]), 60);
  assert.equal(await count("SELECT count(*) FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=ANY($1) AND j.status='succeeded' AND j.attempt=1", [ids]), 60);
  assert.equal(most, 1, "requests of one server share one pass");
  assert.ok(web.passes.length <= 8, `${web.passes.length} passes for 60 requests`);
  assert.ok(connections <= 2, `${connections} worker connections`);
  console.log(`measured: one request ${Math.round(alone.ms)} ms; 60 at once, slowest ${Math.round(Math.max(...burst.map(r => r.ms)))} ms; ${web.passes.length} passes, ${connections} worker connection(s)`);
});

test("two servers at once: one holds the claim, the other leaves its work to it, and nothing is lost or doubled", async () => {
  // Every request below runs on its own server, as separate serverless instances do.
  for (let round = 0; round < 5; round++) {
    const ids = await Promise.all(Array.from({ length: 6 }, async (_, n) => {
      const id = await cancelClass(200 + round * 10 + n);
      const done = await runQuickPass({ steps: steps() });
      return { id, worked: Boolean(done) };
    }));
    assert.equal(await count("SELECT count(*) FROM notification WHERE recipient_id=$1 AND entity_id=ANY($2)", [account("student"), ids.map(r => r.id)]), 6, `round ${round}`);
    assert.ok(ids.some(r => r.worked));
  }
  assert.deepEqual((await rows("SELECT lease_token,lease_until FROM quick_alert_pass"))[0], { lease_token: null, lease_until: null });
  // While one pass is busy, another gets no claim; the busy one sees that it was asked and does that work too.
  const first = await cancelClass(290);
  let second = "", other: QuickPass | null | undefined, asked = false;
  const busy = quickSteps({ env, ...stub });
  const done = await runQuickPass({ steps: [busy[0], { name: "wait", run: async () => {
    if (asked) return {};
    asked = true;
    second = await routeDatabase(app, () => cancelClass(291));  // written by a web request, not by the worker role
    other = await routeDatabase(app, () => runQuickPass({ steps: steps() }));
    return {};
  } }] });
  assert.equal(other, null);
  assert.deepEqual([await told(first), await told(second), done?.rounds], [1, 1, 2]);
});
const app = createDatabasePool("runtime");
after(() => app.end());

test("the first pass after go-live leaves an old backlog alone; the nightly pass still handles it", async () => {
  const old = await Promise.all(Array.from({ length: 30 }, (_, n) => cancelClass(300 + n, 60 * 24)));
  await owner.query("UPDATE job SET run_after=now()-interval '11 minutes' WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [old]);
  await owner.query("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,$3,'','/notices','notice')", [i, account("student"), `Old phone alert ${tag}`]);
  await owner.query("UPDATE push_message SET next_attempt_at=now()-interval '11 minutes' WHERE title=$1", [`Old phone alert ${tag}`]);
  assert.equal(await runQuickPass({ steps: steps() }), null, "a backlog alone does not even start a pass");
  assert.equal((await rows<{ since: Date | null }>("SELECT since FROM quick_alert_pass"))[0].since, null);

  const fresh = await cancelClass(330);
  assert.equal((await runQuickPass({ steps: steps() }))?.counts.succeeded, 1);
  const waiting = () => count("SELECT count(*) FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=ANY($1) AND j.status='queued' AND j.attempt=0", [old]);
  assert.deepEqual([await told(fresh), await waiting(), (await phoneState("Old phone alert")).phone_state, calls.length], [1, 30, "waiting", 0]);
  const overview = (await automationOverview(as.get("admin")!))!;
  assert.deepEqual([overview.alerts.now_waiting, overview.alerts.night_waiting, overview.alerts.phones_waiting, overview.alerts.quick], [0, 30, 1, true]);

  // Later passes keep that line: the start moment is fixed at the first one.
  await cancelClass(331);
  await runQuickPass({ steps: steps() });
  assert.equal(await waiting(), 30);
  assert.equal((await hostedWorkerPass(40_000)).complete, true);
  assert.equal(await waiting(), 0);
  assert.equal(await count("SELECT count(*) FROM notification WHERE recipient_id=$1 AND entity_id=ANY($2)", [account("student"), old]), 30);
});

test("at night the app is told at once and no phone rings; the first request after 7 AM wakes the phone, once", async () => {
  await clockTo(22);
  let clock = 0;
  const web = server(undefined, () => clock);
  await web.request(() => notice("Hostel gate")); await web.settled();
  assert.equal((await inbox("student", `Hostel gate ${tag}`)).length, 1, "in the app at 22:00");
  assert.deepEqual([(await phoneState("Hostel gate")).phone_state, calls.length], ["waiting", 0]);
  for (const hour of [23, 3, 6]) {
    await clockTo(hour); clock += LOOK_EVERY_MS;
    await web.request(() => db.query("SELECT 1")); await web.settled();
    assert.equal(calls.length, 0, `${hour}:00`);
  }
  // A late bus still rings at night, and does not take the held notice along.
  await owner.query("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,$3,'','/transport','bus')", [i, account("student"), `Bus late ${tag}`]);
  await runQuickPass({ steps: steps() });
  assert.deepEqual([(await phoneState("Bus late")).phone_state, (await phoneState("Hostel gate")).phone_state, calls.length], ["sent", "waiting", 1]);
  calls.length = 0;
  // Nine hours have passed. Any request will do; nobody has to publish anything.
  await owner.query("UPDATE push_message SET created_at=created_at-interval '9 hours',next_attempt_at=next_attempt_at-interval '9 hours' WHERE title LIKE $1", [`%Hostel gate ${tag}`]);
  await owner.query("UPDATE quick_alert_pass SET since=since-interval '9 hours'");
  await clockTo(7); clock += LOOK_EVERY_MS;
  await web.request(() => db.query("SELECT 1")); await web.settled();
  assert.deepEqual([(await phoneState("Hostel gate")).phone_state, calls], ["sent", [phone]]);
  assert.equal((await web.request(() => db.query("SELECT 1"))).scheduled, 0, "one look in five minutes, not one per page");
  clock += LOOK_EVERY_MS;
  await web.request(() => db.query("SELECT 1")); await web.settled();
  assert.equal(calls.length, 1);
});

test("a reminder that falls due leaves after somebody opens a page, with nobody saving anything; two views at once send it once", async () => {
  const site = () => server((pool, look) => look ? runLook({ pool, steps: steps() }) : runQuickPass({ pool, steps: steps() }));
  // A borrowed book that is due tomorrow. The night has run, so its own schedule is an hour old by now.
  const item = randomUUID(), title = `Circuits ${tag}`;
  await owner.query("INSERT INTO library_item (institution_id,id,title,author,copies,created_by) VALUES ($1,$2,$3,'Made up',1,$4)", [i, item, title, account("admin")]);
  await owner.query("INSERT INTO custody_loan (institution_id,book_id,borrower_id,due_on,issued_by) VALUES ($1,$2,$3,current_date+1,$4)", [i, item, account("student"), account("admin")]);
  await owner.query("UPDATE worker_schedule SET next_run_at=CASE WHEN key='library-reminders' THEN now()-interval '1 minute' ELSE now()+interval '1 hour' END");
  const about = () => count("SELECT count(*) FROM notification WHERE recipient_id=$1 AND title LIKE $2", [account("student"), `%${title}%`]);
  // Two servers, two views each, at the same moment.
  const one = site(), views = [await one.request(() => db.query("SELECT 1")), await one.request(() => db.query("SELECT 1"))], two = site();
  views.push(await two.request(() => db.query("SELECT 1")));
  assert.deepEqual(views.map(v => v.scheduled), [1, 0, 1], "asked after the answer, once for each server");
  assert.equal(await about(), 0, "the page did not wait for it");
  await Promise.all([one.settled(), two.settled()]);
  assert.equal(await about(), 1);
  assert.equal(calls.length, 1, "one phone, rung once");
  // Another server a moment later finds that somebody has just looked, and does nothing.
  const before = await rows("SELECT looked_at,asked FROM quick_alert_pass"), three = site();
  await three.request(() => db.query("SELECT 1")); await three.settled();
  assert.deepEqual([three.passes, await rows("SELECT looked_at,asked FROM quick_alert_pass")], [[null], before]);
  // While a college has asked for alerts only at night, its reminders wait for the night.
  await setQuickAlerts(as.get("admin")!, false);
  await owner.query("UPDATE quick_alert_pass SET looked_at=now()-interval '10 minutes'");
  await owner.query("UPDATE worker_schedule SET next_run_at=now()-interval '1 minute' WHERE key='library-reminders'");
  await runLook({ steps: steps() });
  // So do the first reminders after an update, on the day a new version goes live.
  await owner.query("DELETE FROM channel_setting WHERE institution_id=$1", [i]);
  await owner.query("UPDATE quick_alert_pass SET looked_at=now()-interval '10 minutes'");
  await owner.query("UPDATE quick_alert_pass SET reminders_from=now()+interval '1 minute'");
  await runLook({ steps: steps() });
  await owner.query("WITH l AS (DELETE FROM loan_reminder WHERE loan_id IN (SELECT id FROM custody_loan WHERE book_id=$1)) UPDATE custody_loan SET returned_at=now(),received_by=$2 WHERE book_id=$1", [item, account("admin")]);
  assert.equal(await count("SELECT count(*) FROM worker_schedule WHERE key='library-reminders' AND next_run_at<now()"), 1);
});

test("the hourly schedule sends what fell due while nobody used the app; two runs at once send it once, and nobody else can start one", async () => {
  const secret = "fictional-cron-secret-0123456789abcdef", item = randomUUID(), title = `Machines ${tag}`;
  const call = (authorization?: string, given: string | undefined = secret, look = () => runLook({ steps: steps() })) =>
    handleCronLook(new Request("https://nexus.example.invalid/api/cron/alerts", { headers: authorization ? { authorization } : {} }), { env: { CRON_SECRET: given }, look });
  await owner.query("INSERT INTO library_item (institution_id,id,title,author,copies,created_by) VALUES ($1,$2,$3,'Made up',1,$4)", [i, item, title, account("admin")]);
  await owner.query("INSERT INTO custody_loan (institution_id,book_id,borrower_id,due_on,issued_by) VALUES ($1,$2,$3,current_date+1,$4)", [i, item, account("student"), account("admin")]);
  await owner.query("UPDATE worker_schedule SET next_run_at=CASE WHEN key='library-reminders' THEN now()-interval '1 minute' ELSE now()+interval '1 hour' END");
  await owner.query("UPDATE quick_alert_pass SET looked_at=now()-interval '10 minutes'");
  const about = () => count("SELECT count(*) FROM notification WHERE recipient_id=$1 AND title LIKE $2", [account("student"), `%${title}%`]);
  const waiting = await rows("SELECT looked_at,asked FROM quick_alert_pass"), night = () => rows("SELECT seen_at FROM worker_heartbeat WHERE worker='hosted-cron'"), last = await night();
  assert.deepEqual([(await call(`Bearer ${secret}`, "")).status, (await call(undefined)).status, (await call("Bearer wrong")).status], [404, 401, 401]);
  assert.deepEqual([await about(), await rows("SELECT looked_at,asked FROM quick_alert_pass")], [0, waiting], "a refused call looks at nothing");
  const both = await Promise.all([call(`Bearer ${secret}`), call(`Bearer ${secret}`)]);
  assert.deepEqual(both.map(r => r.status), [200, 200]);
  assert.deepEqual((await Promise.all(both.map(r => r.json() as Promise<{ status: string }>))).map(r => r.status).sort(), ["done", "nothing due"]);
  assert.deepEqual([await about(), calls.length], [1, 1], "one line in the app, one phone rung once");
  assert.deepEqual(await night(), last, "it is not the night run, and does not say that one was");
  // The database is away: an answer without a reason in it.
  const quiet = console.error; console.error = () => undefined;
  try {
    const failed = await call(`Bearer ${secret}`, secret, async () => { throw Object.assign(new Error("password of nexus_worker"), { code: "28P01" }); });
    assert.deepEqual([failed.status, await failed.json()], [503, { status: "unavailable" }]);
  } finally { console.error = quiet; }
  await owner.query("WITH l AS (DELETE FROM loan_reminder WHERE loan_id IN (SELECT id FROM custody_loan WHERE book_id=$1)) UPDATE custody_loan SET returned_at=now(),received_by=$2 WHERE book_id=$1", [item, account("admin")]);
});

test("when the look fails the page has long been answered, and the next look tries again", async () => {
  let clock = 0, broken = true;
  const web = server((pool, look) => { if (broken) throw Object.assign(new Error("no database"), { code: "08006" }); return look ? runLook({ pool, steps: steps() }) : runQuickPass({ pool, steps: steps() }); }, () => clock);
  const quiet = console.error; console.error = () => undefined;
  try {
    const { value } = await web.request(async () => (await db.query("SELECT 1 AS a")).rows[0]);
    assert.deepEqual(value, { a: 1 });
    await web.settled();
  } finally { console.error = quiet; }
  assert.equal((await web.request(() => db.query("SELECT 1"))).scheduled, 0);
  broken = false; clock += LOOK_EVERY_MS;
  await web.request(() => db.query("SELECT 1")); await web.settled();
  assert.equal(web.passes.length, 1);
  assert.equal(await count("SELECT count(*) FROM quick_alert_pass WHERE looked_at>now()-interval '1 minute'"), 1);
});

test("what the night held is dropped in the morning when it no longer helps: too old, or its notice is over", async () => {
  await clockTo(22);
  await notice("Late supper"); await notice("Forgotten");
  await runQuickPass({ steps: steps() });
  await owner.query("UPDATE notice SET published_at=now()-interval '2 days',expires_on=current_date-2 WHERE title=$1", [`Late supper ${tag}`]);
  await owner.query("UPDATE push_message SET created_at=now()-interval '19 hours' WHERE title LIKE $1", [`%Forgotten ${tag}`]);
  await clockTo(8);
  await runQuickPass({ steps: steps() });
  assert.deepEqual([await phoneState("Late supper"), await phoneState("Forgotten"), calls.length],
    [{ phone_state: "skipped", attempts: 1, error_category: "expired" }, { phone_state: "skipped", attempts: 0, error_category: "expired" }, 0]);
});

test("a notice withdrawn at night does not ring in the morning, and its words do not reach a phone another alert woke", async () => {
  await clockTo(22);
  const author = as.get("principal")!, id = await draftNotice(author, `Wrong hall ${tag}`, "Fictional.");
  await publishNotice(author, id);
  await runQuickPass({ steps: steps() });
  assert.deepEqual([(await phoneState("Wrong hall")).phone_state, calls.length], ["waiting", 0]);
  await withdrawNotice(author, id);
  assert.equal((await takeAllPushMessages(account("student"))).some(m => m.title.includes(`Wrong hall ${tag}`)), false);
  await clockTo(8);
  await runQuickPass({ steps: steps() });
  assert.deepEqual([await phoneState("Wrong hall"), calls.length], [{ phone_state: "skipped", attempts: 1, error_category: "expired" }, 0]);
});

test("safety and transport-office alerts keep their own pace: a quick pass never touches them", async () => {
  const id = randomUUID();
  await owner.query("INSERT INTO case_record (institution_id,id,subject_id,opened_by,kind,title,body,created_at) VALUES ($1,$2,$3,$3,'safety',$4,'Fictional',now()-interval '3 days')", [i, id, account("student"), `Report ${tag}`]);
  await owner.query("UPDATE case_record SET state='in_progress',assigned_to=$2,assigned_at=now()-interval '1 minute' WHERE id=$1", [id, account("admin")]);
  await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) VALUES ($1,$2,$3,'case.opened',$4),($1,$2,$3,'case.assigned',$4)", [i, account("admin"), id, marker]);
  const queued = await count("SELECT count(*) FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=$1 AND j.status='queued'", [id]);
  assert.ok(queued >= 1);
  await owner.query("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,$3,'','/transport','transport'),($1,$2,$4,'','/cases','safety')",
    [i, account("student"), `Driver report ${tag}`, `Safety page ${tag}`]);
  await cancelClass(400);
  assert.ok(await runQuickPass({ steps: steps() }));
  assert.equal(await count("SELECT count(*) FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=$1 AND j.status='queued' AND j.attempt=0", [id]), queued);
  assert.deepEqual([(await phoneState("Driver report")).phone_state, (await phoneState("Safety page")).phone_state, calls.length], ["waiting", "waiting", 0]);
  await owner.query("DELETE FROM case_record WHERE id=$1", [id]).catch(() => undefined);
});

test("a failure is tried again with the usual waits, never twice for the same person, and a crash in the middle loses nothing", async () => {
  // The phone service is down for the first try.
  answer = () => 503;
  await notice("Power cut");
  assert.equal((await runQuickPass({ steps: steps() }))?.more, true, "the server looks again soon");
  assert.deepEqual(await phoneState("Power cut"), { phone_state: "failed", attempts: 1, error_category: "provider_unavailable" });
  assert.equal(await runQuickPass({ steps: steps() }), null, "not before its wait of 30 seconds is over");
  answer = () => 201;
  await owner.query("UPDATE push_message SET next_attempt_at=now() WHERE title LIKE $1", [`%Power cut ${tag}`]);
  await runQuickPass({ steps: steps() });
  assert.deepEqual([await phoneState("Power cut"), calls.length], [{ phone_state: "sent", attempts: 2, error_category: null }, 2]);
  assert.equal((await inbox("student", `Power cut ${tag}`)).length, 1);

  // A handler that fails: the job goes back with its attempt counted and a wait.
  const broken = await cancelClass(410);
  await owner.query("REVOKE SELECT ON campus_resource FROM nexus_worker");
  try { assert.equal((await runQuickPass({ steps: steps() }))?.counts.retried, 1); }
  finally { await owner.query("GRANT SELECT ON campus_resource TO nexus_worker"); }
  assert.deepEqual([(await jobOf(broken)).status, (await jobOf(broken)).attempt], ["queued", 1]);
  await owner.query("UPDATE job SET run_after=now() WHERE id=$1", [(await jobOf(broken)).id]);
  await runQuickPass({ steps: steps() });
  assert.deepEqual([(await jobOf(broken)).status, await told(broken)], ["succeeded", 1]);

  // A server that died holding both the pass and a job: when the leases end, the next pass finishes the work.
  const dropped = await cancelClass(411);
  await owner.query("UPDATE job SET status='running',attempt=1,lease_token=gen_random_uuid(),lease_until=now()+interval '1 minute' WHERE id=$1", [(await jobOf(dropped)).id]);
  await owner.query("UPDATE quick_alert_pass SET lease_token=gen_random_uuid(),lease_until=now()+interval '20 seconds'");
  await cancelClass(412);
  assert.equal(await runQuickPass({ steps: steps() }), null);
  await owner.query("UPDATE quick_alert_pass SET lease_until=now()"); await owner.query("UPDATE job SET lease_until=now() WHERE id=$1", [(await jobOf(dropped)).id]);
  await runQuickPass({ steps: steps() });
  assert.deepEqual([(await jobOf(dropped)).status, await told(dropped)], ["succeeded", 1]);

  // The worker database refuses: the request is long answered, nothing throws, and the job waits untouched.
  const web = server(async () => { throw Object.assign(new Error("no"), { code: "28P01" }); });
  const { value } = await web.request(() => cancelClass(413));
  await web.settled();
  assert.deepEqual([(await jobOf(value)).status, (await jobOf(value)).attempt], ["queued", 0]);
});

test("a pass ends in time and hands back what it did not start", async () => {
  const ids = await Promise.all(Array.from({ length: 12 }, (_, n) => cancelClass(420 + n)));
  assert.equal((await routeDatabase(db, () => runJobs({ quick: true, limit: 10, until: Date.now() }))).held, 10);
  assert.equal(await count("SELECT count(*) FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=ANY($1) AND j.status='queued' AND j.attempt=0", [ids]), 12);
  answer = () => new Promise(resolve => setTimeout(() => resolve(201), 300));
  for (let n = 0; n < 40; n++) await owner.query("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) SELECT $1,id,$2,'','/notices','notice' FROM \"user\" ORDER BY id LIMIT 1 OFFSET $3", [i, `Slow ${n} ${tag}`, n % 5]);
  const begun = Date.now(), done = await runQuickPass({ steps: steps(), budgetMs: 1_000 });
  assert.ok(done && Date.now() - begun < 3_000, `${Date.now() - begun} ms`);
  // Messages already on their way when the time was up finish by themselves (0.3 seconds each) and then let go.
  const claimed = () => count("SELECT count(*) FROM push_message WHERE lease_token IS NOT NULL");
  for (let n = 0; n < 40 && await claimed(); n++) await new Promise(done => setTimeout(done, 50));
  assert.equal(await claimed(), 0, "nothing stays claimed");
});

test("the office can switch it off for its college and on again, at once and without announcing what waited; nobody else can", async () => {
  for (const alias of ["student", "faculty", "hod", "principal"]) await assert.rejects(() => setQuickAlerts(as.get(alias)!, false), WorkflowError);
  await assert.rejects(() => setQuickAlerts({ ...as.get("student")!, role: "admin" }, false), WorkflowError, "a forged role");
  await assert.rejects(() => setQuickAlerts({ ...as.get("admin")!, institution: f.otherInstitution }, false), WorkflowError, "another college");
  assert.equal(await count("SELECT count(*) FROM channel_setting WHERE institution_id=ANY($1)", [[i, f.otherInstitution]]), 0);

  const events = () => count("SELECT count(*) FROM audit_event WHERE institution_id=$1 AND action='channels.changed' AND ref LIKE 'quick_alerts=%'", [i]);
  const before = await events();
  await setQuickAlerts(as.get("admin")!, false); await setQuickAlerts(as.get("admin")!, false);
  assert.equal(await events() - before, 1, "pressing twice is one change");
  // The other switches keep their defaults.
  assert.deepEqual((await rows("SELECT staff_email,safety_sms,web_push,quick_alerts FROM channel_setting WHERE institution_id=$1", [i]))[0], { staff_email: false, safety_sms: false, web_push: true, quick_alerts: false });
  const whileOff = await cancelClass(440);
  assert.equal(await runQuickPass({ steps: steps() }), null);
  let overview = (await automationOverview(as.get("principal")!))!;
  assert.deepEqual([overview.alerts.college_on, overview.alerts.quick, overview.alerts.night_waiting], [false, false, 1]);

  await setQuickAlerts(as.get("admin")!, true);
  const afterwards = await cancelClass(441);
  await runQuickPass({ steps: steps() });
  assert.deepEqual([await told(whileOff), await told(afterwards)], [0, 1]);
  overview = (await automationOverview(as.get("admin")!))!;
  assert.deepEqual([overview.alerts.college_on, overview.alerts.quick, overview.alerts.night_waiting], [true, true, 1]);
  assert.ok(overview.alerts.last_sent);

  // The server's own switch, one statement in the database.
  await owner.query("UPDATE quick_alert_pass SET enabled=false");
  await cancelClass(442);
  assert.deepEqual([await runQuickPass({ steps: steps() }), await alertsRightAway(i)], [null, false]);
  // A paused rule holds its work here too.
  await owner.query("UPDATE quick_alert_pass SET enabled=true");
  await setRuleState(as.get("admin")!, "class-cancel-notify", "paused");
  const paused = await cancelClass(443);
  await runQuickPass({ steps: steps() });
  assert.equal((await jobOf(paused)).status, "queued");
  await owner.query("DELETE FROM automation_setting WHERE institution_id=$1 AND rule_key='class-cancel-notify'", [i]);
});

test("without the worker login it does nothing at all, and pages do not promise what the server does not do", async () => {
  await cancelClass(450);
  assert.equal(await runQuickPass({ env: {}, steps: steps() }), null);
  assert.deepEqual((await rows("SELECT since,lease_until,last_run_at FROM quick_alert_pass"))[0], { since: null, lease_until: null, last_run_at: null });
  assert.equal(await alertsRightAway(i), false);
  await runQuickPass({ steps: steps() });
  assert.equal(await alertsRightAway(i), true);
  const stuck = await cancelClass(451);
  await owner.query("UPDATE quick_alert_pass SET since=now()-interval '1 hour'");
  await owner.query("UPDATE job SET run_after=now()-interval '16 minutes' WHERE id=$1", [(await jobOf(stuck)).id]);
  assert.equal(await alertsRightAway(i), false, "recent work that has waited 16 minutes: do not say within a minute");
});

test("the web role cannot switch the server's own switch, and the worker role cannot take the claim", async () => {
  await assert.rejects(() => db.query("UPDATE quick_alert_pass SET enabled=false"), /permission denied/);
  const worker = createDatabasePool("worker");
  try {
    await assert.rejects(() => worker.query("UPDATE quick_alert_pass SET lease_token=NULL"), /permission denied/);
    // What the worker may read about alerts already sent: enough not to tell somebody twice, never the words or whether they were read.
    await worker.query("SELECT institution_id,recipient_id,entity_id,kind,created_at FROM notification LIMIT 1");
    for (const column of ["title", "read_at"]) await assert.rejects(() => worker.query(`SELECT ${column} FROM notification LIMIT 1`), /permission denied/);
  } finally { await worker.end(); }
});

test("N4: work due soon gives one alert, the new assignment with its deadline; a later deadline still gets its reminder", async () => {
  const teacher = as.get("faculty")!, titles = [`Due soon ${tag}`, `Due later ${tag}`], ids: string[] = [];
  for (const [n, hours] of [20, 72].entries()) {
    const zone = (await rows<{ timezone: string }>("SELECT timezone FROM institution WHERE id=$1", [i]))[0].timezone;
    const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: zone }).format(Date.now() + hours * 3_600_000).replace(" ", "T");
    const id = await createAssignment(teacher, { offering: f.offering, title: titles[n], description: "Fictional.", deadline, marks: 10, file: null });
    await publishAssignment(teacher, id); ids.push(id);
  }
  assert.equal((await runQuickPass({ steps: steps() }))?.counts.deferred, 1);
  const kinds = async (id: string) => (await rows<{ kind: string }>("SELECT kind FROM notification WHERE entity_id=$1 AND recipient_id=$2 ORDER BY created_at", [id, account("student")])).map(r => r.kind);
  assert.deepEqual([await kinds(ids[0]), await kinds(ids[1])], [["assignment"], ["assignment"]]);
  // Two days later the second one is due within a day.
  await owner.query("UPDATE assignment SET deadline=now()+interval '23 hours' WHERE id=$1", [ids[1]]);
  await owner.query("UPDATE notification SET created_at=created_at-interval '2 days' WHERE entity_id=$1", [ids[1]]);
  await owner.query("UPDATE job SET run_after=now() WHERE id=$1", [(await jobOf(ids[1], "assignment-deadline-reminder")).id]);
  await runQuickPass({ steps: steps() });
  assert.deepEqual(await kinds(ids[1]), ["assignment", "reminder"]);
});
test("PR-015: an alert about a request names its kind, for its owner and when it waits too long", async () => {
  const student = as.get("student")!, words = { enrollment_letter: "Bonafide certificate request", library: "Library request", other: "Request" } as const;
  for (const [category, name] of Object.entries(words)) {
    const id = await createRequest(student, `Fictional ${words[category as keyof typeof words]} ${tag}`, category as keyof typeof words);
    await owner.query("UPDATE service_request SET assigned_to=$2,assigned_at=now(),created_at=now()-interval '3 days' WHERE id=$1", [id, account("admin")]);
    await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) VALUES ($1,$2,$3,'service_request.assigned',$4)", [i, account("admin"), id, marker]);
    await runQuickPass({ steps: steps() });
    const got = (await rows<{ title: string }>("SELECT DISTINCT title FROM notification WHERE entity_id=$1 AND recipient_id=$2", [id, account("admin")])).map(r => r.title);
    assert.ok(got.includes(`${name} assigned to you`), JSON.stringify(got));
    assert.ok(got.includes(`${name} waiting more than 48 hours without review`), JSON.stringify(got));
  }
});

test("PR-027: every rule belongs to a group the Automation page names", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("app/automation/page.tsx", "utf8"), named = page.slice(page.indexOf("const workflows"), page.indexOf("const stateLabel"));
  for (const { workflow } of await rows<{ workflow: string }>("SELECT DISTINCT workflow FROM automation_rule")) assert.match(named, new RegExp(`\\b${workflow}: "`), workflow);
});
