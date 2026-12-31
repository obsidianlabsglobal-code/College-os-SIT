// covers: ID-010, AI-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer, connect, type Server, type Socket } from "node:net";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { isDroppedConnectionError, isIdempotentRead, isTransientConnectError, poolSettings, retryDelay, withRetry } from "../lib/db-connect";
import { NexusPool, db, readQuery, routeDatabase, transaction, createDatabasePool } from "../lib/db";
import { databaseConnection } from "../lib/database-target";
import { runWorkerPass } from "../lib/worker-pass";
import { closeHostedWorkerPool, cronAuthorized, cronBudgetMs, handleCronWorker } from "../lib/cron-worker";
import { storageBudget, storageLevel, storageLimitBytes, storageReport } from "../lib/storage-budget";
import { GET as cronGet, POST as cronPost } from "../app/api/cron/worker/route";

// Free hosting (Neon Free + Vercel Hobby, docs/DEPLOY_FREE.md): cold-start connection retry, the protected one-pass
// worker route and the storage budget, all against this machine's fictional database. Nothing here calls a provider.

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const secret = "fictional-cron-secret-0123456789abcdef";
let savedSchedules: Record<string, unknown>[] = [];

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL]) {
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname), "these tests only run on a local database");
  }
  savedSchedules = (await owner.query("SELECT * FROM worker_schedule")).rows;
});
after(async () => {
  try {
    for (const row of savedSchedules) await owner.query(
      "UPDATE worker_schedule SET next_run_at=$2,last_started_at=$3,last_finished_at=$4,last_outcome=$5,last_count=$6 WHERE key=$1",
      [row.key, row.next_run_at, row.last_started_at, row.last_finished_at, row.last_outcome, row.last_count]);
    await owner.query("DELETE FROM worker_heartbeat WHERE worker='hosted-cron'");
  } finally {
    delete process.env.CRON_SECRET;
    await Promise.all([owner.end(), db.end(), closeHostedWorkerPool()]);
  }
});

/**
 * A fake database socket in front of the real local PostgreSQL. It drops the first `dropConnections` connections at
 * once (a database that is still starting) and kills the first `dropQueries` queries mid-flight (a connection the
 * server ended while it sat idle), counting every connection and every query it sees.
 */
async function flakyProxy({ dropConnections = 0, dropQueries = 0 }: { dropConnections?: number; dropQueries?: number }) {
  const upstream = new URL(process.env.DATABASE_URL!);
  const seen = { connections: 0, queries: 0 };
  const sockets = new Set<Socket>();
  const server: Server = createServer(client => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => undefined);
    if (seen.connections++ < dropConnections) { client.destroy(); return; }
    const backend = connect(Number(upstream.port || 5432), upstream.hostname);
    sockets.add(backend);
    backend.on("error", () => client.destroy());
    backend.on("close", () => { sockets.delete(backend); client.destroy(); });
    let started = false;
    client.on("data", chunk => {
      // After startup, a simple query ('Q') or an extended-protocol parse ('P') starts a statement.
      if (started && (chunk[0] === 0x51 || chunk[0] === 0x50)) {
        seen.queries++;
        if (dropQueries > 0) { dropQueries--; client.destroy(); backend.destroy(); return; }
      }
      started = true;
      backend.write(chunk);
    });
    backend.on("data", chunk => client.write(chunk));
    client.on("close", () => backend.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const url = new URL(process.env.DATABASE_URL!);
  url.port = String(address.port);
  return {
    url: url.href, seen,
    close: () => new Promise<void>(resolve => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}

const quick = { ...poolSettings({}), retries: 3, retryBaseMs: 10, retryMaxMs: 40, connectionTimeoutMillis: 2_000 };

test("serverless hosts get a small pool with a short idle time, and every setting is bounded", () => {
  const local = poolSettings({});
  assert.deepEqual([local.serverless, local.max, local.connectionTimeoutMillis, local.retries], [false, 10, 2_500, 2]);
  const vercel = poolSettings({ VERCEL: "1" });
  assert.deepEqual([vercel.serverless, vercel.max, vercel.idleTimeoutMillis, vercel.connectionTimeoutMillis, vercel.retries], [true, 3, 5_000, 5_000, 3]);
  assert.equal(poolSettings({ VERCEL: "1", NEXUS_DB_SERVERLESS: "false" }).serverless, false);
  const tuned = poolSettings({ NEXUS_DB_SERVERLESS: "true", NEXUS_DB_POOL_MAX: "500", NEXUS_DB_CONNECT_RETRIES: "-4", NEXUS_DB_IDLE_MS: "nonsense" });
  assert.deepEqual([tuned.max, tuned.retries, tuned.idleTimeoutMillis], [50, 0, 5_000]);
  assert.equal(local.statementTimeoutMillis, 5_000);
  assert.equal(poolSettings({ NEXUS_DB_STATEMENT_TIMEOUT: "role" }).statementTimeoutMillis, 0, "pooled hosts take the limit from the role");
});

test("only connection-start failures are retried on connect, and only dropped connections on a plain read", () => {
  for (const error of [{ code: "ECONNREFUSED" }, { code: "ECONNRESET" }, { code: "57P01" }, { code: "57P03" }, { code: "53300" },
    new Error("Connection terminated due to connection timeout"), new Error("Connection terminated unexpectedly"),
    { message: "outer", cause: { code: "ETIMEDOUT" } }]) assert.equal(isTransientConnectError(error), true, JSON.stringify(error));
  for (const error of [{ code: "28P01" }, { code: "3D000" }, new Error("timeout exceeded when trying to connect"),
    new Error("Database connection does not match the approved NEXUS runtime target."), null, "text"]) assert.equal(isTransientConnectError(error), false);
  assert.equal(isDroppedConnectionError(new Error("terminating connection due to administrator command")), true);
  assert.equal(isDroppedConnectionError({ code: "23505" }), false);

  for (const sql of ["SELECT 1", "  select id FROM service_request LIMIT 1", "WITH x AS (SELECT 1) SELECT * FROM x", "SELECT 'delete me; update'",
    "-- a note\nSELECT updated_at FROM t", "VALUES (1)"]) assert.equal(isIdempotentRead(sql), true, sql);
  for (const sql of ["UPDATE t SET a=1", "INSERT INTO t VALUES (1)", "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x",
    "SELECT * FROM job FOR UPDATE SKIP LOCKED", "SELECT nextval('s')", "SELECT pg_notify('a','b')", "SELECT 1; DELETE FROM t",
    "SELECT pg_advisory_lock(1)", "select set_config('a','b',false)", "SELECT * FROM t FOR SHARE"]) assert.equal(isIdempotentRead(sql), false, sql);
});

test("the retry is bounded, backs off and stops at once on a permanent error", async () => {
  const waits: number[] = [];
  const failing = (times: number, code: string) => { let n = 0; return async () => { n++; if (n <= times) throw Object.assign(new Error("fake"), { code }); return n; }; };
  const options = { retries: 3, baseMs: 100, maxMs: 1_000, retryable: isTransientConnectError, random: () => 0.999, sleep: async (ms: number) => { waits.push(ms); } };
  assert.equal(await withRetry(failing(3, "ECONNREFUSED"), options), 4);
  assert.deepEqual(waits, [99, 199, 399], "the wait doubles each time (full jitter under the cap)");
  waits.length = 0;
  await assert.rejects(withRetry(failing(10, "ECONNREFUSED"), options), /fake/);
  assert.equal(waits.length, 3, "three retries, four tries in all");
  waits.length = 0;
  await assert.rejects(withRetry(failing(1, "28P01"), options), /fake/);
  assert.equal(waits.length, 0, "a wrong password is never retried");
  assert.equal(retryDelay(10, 250, 2_000, () => 0.999), 1_998, "the cap holds");
});

test("a database that refuses the first connections is reached on a later try, within the bound", async () => {
  const proxy = await flakyProxy({ dropConnections: 2 });
  const pool = new NexusPool(proxy.url, quick);
  try {
    const { rows: [row] } = await pool.query<{ user: string }>("SELECT current_user AS user");
    assert.equal(row.user, "nexus_app");
    assert.equal(proxy.seen.connections, 3, "two dropped, the third connected");
    const client = await pool.connect(); // the promise form shares the same path
    client.release();
  } finally {
    await pool.end();
    await proxy.close();
  }

  const dead = await flakyProxy({ dropConnections: 100 });
  const bounded = new NexusPool(dead.url, { ...quick, retries: 2 });
  try {
    await assert.rejects(bounded.query("SELECT 1"), /Connection terminated/);
    assert.equal(dead.seen.connections, 3, "one try and two retries, then it gives up");
  } finally {
    await bounded.end();
    await dead.close();
  }
});

test("a connection dropped mid-query is retried for a plain read but never for any other statement", async () => {
  const proxy = await flakyProxy({ dropQueries: 1 });
  const pool = new NexusPool(proxy.url, quick);
  try {
    await assert.rejects(pool.query("SELECT 1"), /Connection terminated|connection/i, "a plain pool query that started is not re-run");
    assert.equal(proxy.seen.queries, 1);
    await assert.rejects(readQuery("UPDATE service_request SET status=status WHERE false", [], pool), /plain reads only/);
    assert.equal(proxy.seen.queries, 1, "readQuery refuses a write before sending it");
  } finally {
    await pool.end();
    await proxy.close();
  }

  const again = await flakyProxy({ dropQueries: 1 });
  const readPool = new NexusPool(again.url, quick);
  try {
    const { rows: [row] } = await readQuery<{ one: number }>("SELECT 1 AS one", [], readPool);
    assert.equal(row.one, 1);
    assert.equal(again.seen.queries, 2, "the read was sent twice: dropped once, then answered");
  } finally {
    await readPool.end();
    await again.close();
  }
});

test("Neon: the app must use the pooled host and migrations, backups and restores the direct host; other guards stay", () => {
  const pooled = "postgresql://nexus_app@ep-fictional-123456-pooler.ap-southeast-1.aws.neon.tech/neondb";
  const direct = "postgresql://neondb_owner@ep-fictional-123456.ap-southeast-1.aws.neon.tech/neondb";
  const secretUrl = (target: string) => target.replace("@", ":fixture@") + "?sslmode=verify-full";
  assert.equal(databaseConnection("runtime", { DATABASE_URL: secretUrl(pooled), NEXUS_RUNTIME_TARGET: pooled }), secretUrl(pooled));
  const directApp = pooled.replace("-pooler", "");
  assert.throws(() => databaseConnection("runtime", { DATABASE_URL: secretUrl(directApp), NEXUS_RUNTIME_TARGET: directApp, VERCEL: "1" }), /pooled host/);
  assert.throws(() => databaseConnection("runtime", { DATABASE_URL: secretUrl(directApp), NEXUS_RUNTIME_TARGET: directApp, NEXUS_DB_SERVERLESS: "true" }), /pooled host/);
  // A long-running server (the Render pilot, tests/render-pilot.test.ts) may connect directly.
  assert.equal(databaseConnection("runtime", { DATABASE_URL: secretUrl(directApp), NEXUS_RUNTIME_TARGET: directApp }), secretUrl(directApp));
  assert.equal(databaseConnection("migration", { MIGRATION_DATABASE_URL: secretUrl(direct), NEXUS_MIGRATION_TARGET: direct }), secretUrl(direct));
  const pooledOwner = direct.replace("123456.", "123456-pooler.");
  assert.throws(() => databaseConnection("migration", { MIGRATION_DATABASE_URL: secretUrl(pooledOwner), NEXUS_MIGRATION_TARGET: pooledOwner }), /direct host/);
  assert.throws(() => databaseConnection("restore", { NEXUS_RESTORE_DATABASE_URL: secretUrl(pooledOwner), NEXUS_RESTORE_TARGET: pooledOwner }), /direct host/);
  for (const host of ["ep-fictional-123456-pooler", "ep-fictional-123456"]) {
    const worker = `postgresql://nexus_worker@${host}.ap-southeast-1.aws.neon.tech/neondb`;
    assert.equal(databaseConnection("worker", { WORKER_DATABASE_URL: secretUrl(worker), NEXUS_WORKER_TARGET: worker }), secretUrl(worker));
  }
  // The existing guards still apply on Neon: verified TLS, the restricted role, no extra URL settings.
  assert.throws(() => databaseConnection("runtime", { DATABASE_URL: secretUrl(pooled).replace("verify-full", "require"), NEXUS_RUNTIME_TARGET: pooled }), /approved NEXUS/);
  assert.throws(() => databaseConnection("runtime", { DATABASE_URL: secretUrl(pooled) + "&channel_binding=require", NEXUS_RUNTIME_TARGET: pooled }), /approved NEXUS/);
  const owner = pooled.replace("nexus_app", "neondb_owner");
  assert.throws(() => databaseConnection("runtime", { DATABASE_URL: secretUrl(owner), NEXUS_RUNTIME_TARGET: owner }), /approved NEXUS/);
});

test("routeDatabase serves db queries and transactions from the worker pool, and only inside the call", async () => {
  const worker = createDatabasePool("worker", process.env, { max: 1 });
  try {
    const inside = await routeDatabase(worker, async () => [
      (await db.query<{ user: string }>("SELECT current_user AS user")).rows[0].user,
      await transaction(async client => (await client.query<{ user: string }>("SELECT current_user AS user")).rows[0].user),
    ]);
    assert.deepEqual(inside, ["nexus_worker", "nexus_worker"]);
    assert.equal((await db.query<{ user: string }>("SELECT current_user AS user")).rows[0].user, "nexus_app");
  } finally {
    await worker.end();
  }
});

test("a worker pass keeps to its time budget: late steps are skipped, a slow step is left unfinished, failures are counted", async () => {
  const order: string[] = [];
  const pass = await runWorkerPass([
    { name: "first", run: async () => { order.push("first"); return { n: 1 }; } },
    { name: "broken", run: async () => { order.push("broken"); throw Object.assign(new Error("secret host detail"), { code: "XX000" }); } },
    { name: "slow", run: () => new Promise(resolve => setTimeout(() => resolve("late"), 3_000)) },
    { name: "after", run: async () => { order.push("after"); } },
  ], { budgetMs: 400, minStepMs: 50 });
  assert.deepEqual(order, ["first", "broken"], "the step after the slow one never starts");
  assert.deepEqual(pass.steps.first, { status: "done", ms: pass.steps.first.status === "done" ? pass.steps.first.ms : -1, result: { n: 1 } });
  assert.equal(pass.steps.broken.status, "failed");
  assert.equal(pass.steps.broken.status === "failed" && pass.steps.broken.code, "XX000");
  assert.ok(!JSON.stringify(pass).includes("secret host detail"), "error messages are not passed on");
  assert.equal(pass.steps.slow.status, "unfinished");
  assert.equal(pass.steps.after.status, "skipped");
  assert.equal(pass.complete, false);
  assert.ok(pass.elapsedMs < 1_500, `the pass answered within its budget (${pass.elapsedMs} ms)`);
});

test("the cron route is off without a secret, refuses a missing or wrong bearer, and runs one bounded pass for the right one", async () => {
  const calls: number[] = [];
  const runPass = async (budgetMs: number) => { calls.push(budgetMs); return { complete: true, budgetMs, elapsedMs: 5, steps: {} }; };
  const call = (env: Record<string, string | undefined>, authorization?: string) => handleCronWorker(
    new Request("https://nexus.example.invalid/api/cron/worker", { method: "POST", headers: authorization ? { authorization } : {} }), { env, runPass });

  assert.equal((await call({}, `Bearer ${secret}`)).status, 404, "no CRON_SECRET: the route is switched off");
  assert.equal((await call({ CRON_SECRET: "short" }, "Bearer short")).status, 404, "a weak secret also leaves it off");
  const env = { CRON_SECRET: secret };
  for (const header of [undefined, "", secret, `Bearer ${secret}x`, `bearer ${secret}`, `Bearer ${secret.slice(0, -1)}`, `Basic ${secret}`]) {
    const response = await call(env, header);
    assert.equal(response.status, 401, `refused: ${header}`);
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
    assert.equal(await response.text(), "");
  }
  assert.deepEqual(calls, [], "no refused call ran the worker");

  const ok = await call(env, `Bearer ${secret}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.equal((await ok.json()).status, "done");
  assert.deepEqual(calls, [40_000], "exactly one pass with the default 40 s budget");
  assert.equal(cronBudgetMs({ NEXUS_CRON_BUDGET_MS: "999999" }), 50_000, "the budget stays under the route's 60 s limit");
  assert.equal(cronBudgetMs({ NEXUS_CRON_BUDGET_MS: "10" }), 5_000);
  assert.equal(cronAuthorized(`Bearer ${secret}`, secret), true);

  const failing = await handleCronWorker(new Request("https://nexus.example.invalid/api/cron/worker", { headers: { authorization: `Bearer ${secret}` } }),
    { env, runPass: async () => { throw Object.assign(new Error("password authentication failed for nexus_worker at db.host"), { code: "28P01" }); } });
  assert.equal(failing.status, 503);
  assert.deepEqual(await failing.json(), { status: "unavailable" }, "no connection detail leaks");
});

test("the real route runs one worker pass as nexus_worker: due schedules run and the heartbeat is written", async () => {
  await owner.query("UPDATE worker_schedule SET next_run_at=clock_timestamp()-interval '1 minute' WHERE key IN ('retention','scheduled-ends')");
  const before = new Date((await owner.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0].now);
  delete process.env.CRON_SECRET;
  assert.equal((await cronGet(new Request("https://nexus.example.invalid/api/cron/worker", { headers: { authorization: `Bearer ${secret}` } }))).status, 404);
  process.env.CRON_SECRET = secret;
  assert.equal((await cronPost(new Request("https://nexus.example.invalid/api/cron/worker", { method: "POST", headers: { authorization: "Bearer wrong" } }))).status, 401);
  const { rows: [untouched] } = await owner.query<{ due: boolean }>("SELECT bool_and(next_run_at<=clock_timestamp()) AS due FROM worker_schedule WHERE key IN ('retention','scheduled-ends')");
  assert.equal(untouched.due, true, "a refused call ran nothing");

  const response = await cronGet(new Request("https://nexus.example.invalid/api/cron/worker", { headers: { authorization: `Bearer ${secret}` } }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.budgetMs, 40_000);
  assert.deepEqual(Object.keys(body.steps), ["schedules", "jobs", "channels", "feeds"]);
  for (const step of Object.values(body.steps) as { status: string }[]) assert.equal(step.status, "done");
  assert.equal(typeof body.steps.schedules.result.retention, "number");

  // nexus_app cannot update worker_schedule or write worker_heartbeat, so these rows prove the pass ran as nexus_worker.
  const { rows: schedules } = await owner.query<{ key: string; last_outcome: string; last_started_at: Date; next_run_at: Date }>(
    "SELECT key,last_outcome,last_started_at,next_run_at FROM worker_schedule WHERE key IN ('retention','scheduled-ends') ORDER BY key");
  for (const row of schedules) {
    assert.equal(row.last_outcome, "succeeded", row.key);
    assert.ok(row.last_started_at >= before && row.next_run_at > before, `${row.key} ran in this pass and is not due again`);
  }
  const { rows: [beat] } = await owner.query<{ seen_at: Date }>("SELECT seen_at FROM worker_heartbeat WHERE worker='hosted-cron'");
  assert.ok(beat && beat.seen_at >= before);
});

test("the storage budget warns at 80% and lists the biggest tables without reading rows", async () => {
  assert.equal(storageLevel(79, 100), "ok");
  assert.equal(storageLevel(80, 100), "warning");
  assert.equal(storageLevel(100, 100), "over");
  assert.equal(storageLimitBytes({}), 512 * 1024 * 1024, "Neon Free's 0.5 GB by default");
  assert.equal(storageLimitBytes({ NEXUS_DB_STORAGE_LIMIT_MB: "" }), 512 * 1024 * 1024, "an empty setting (as in .env.example) means the default");
  assert.equal(storageLimitBytes({ NEXUS_DB_STORAGE_LIMIT_MB: "1024" }), 1024 * 1024 * 1024);
  assert.throws(() => storageLimitBytes({}, "zero"));

  const { rows: [{ size }] } = await owner.query<{ size: string }>("SELECT pg_database_size(current_database())::text AS size");
  const bytes = Number(size);
  const roomy = await storageBudget(owner, { limitBytes: bytes * 4, top: 5 });
  assert.deepEqual([roomy.level, roomy.copyFits, roomy.tables.length, roomy.databaseBytes], ["ok", true, 5, bytes]);
  assert.equal(roomy.usedPercent, 25);
  for (let i = 1; i < roomy.tables.length; i++) assert.ok(roomy.tables[i - 1].totalBytes >= roomy.tables[i].totalBytes, "biggest first");
  assert.ok(roomy.tables.every(t => /^public\.[a-z_0-9]+$/.test(t.table) && Object.keys(t).join() === "table,totalBytes,estimatedRows"));
  const near = await storageBudget(owner, { limitBytes: Math.ceil(bytes / 0.85) });
  assert.deepEqual([near.level, near.copyFits], ["warning", false]);
  assert.match(storageReport(near).join("\n"), /WARNING: over 80%/);
  assert.equal((await storageBudget(owner, { limitBytes: 1024 * 1024 })).level, "over");

  const run = promisify(execFile);
  const { stdout } = await run(process.execPath, ["--import", "tsx", "scripts/storage-budget.ts", "--json", "--limit-mb", String(Math.ceil(bytes * 10 / 1024 / 1024))]);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.level, "ok");
  assert.ok(!stdout.includes("local-db-only"), "no password is printed");
  const strict = await run(process.execPath, ["--import", "tsx", "scripts/storage-budget.ts", "--strict", "--limit-mb", "1"]).then(() => 0, (error: { code: number; stdout: string }) => {
    assert.match(error.stdout, /OVER the free storage limit/);
    return error.code;
  });
  assert.equal(strict, 2, "--strict fails a scheduled check at the warning level or above");
});

test("the host's file asks for nothing the free plan does not give: one night run, and a short look every hour of the day", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const file = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[]; schedules: Record<string, Record<string, string | number>> };
  assert.deepEqual(file.crons, [{ path: "/api/cron/worker", schedule: "30 21 * * *" }], "the night run is as it was; the free plan runs a cron job once a day");
  assert.deepEqual(Object.keys(file.schedules), ["day-alerts"], "its name is its identity at the host: renaming it makes a new one");
  for (const { path, schedule, requestMethod, ...rest } of Object.values(file.schedules)) {
    assert.ok(existsSync(`app${path}/route.ts`) && !file.crons.some(c => c.path === path), "a page of its own, or it would run twice");
    assert.equal(requestMethod, "GET");
    assert.equal("jitter" in rest, false, "the free plan has its own fixed start window");
    const [minute, hours, ...days] = String(schedule).split(" ");
    assert.match(minute, /^\d{1,2}$/, "at most once an hour: every run wakes the free database for five minutes");
    const [, from, to] = /^(\d+)-(\d+)$/.exec(hours)!.map(Number);
    assert.ok(from >= 7 && to <= 20 && rest.timezone === "Asia/Kolkata", "never in the hours when phones are quiet");
    assert.deepEqual(days, ["*", "*", "*"]);
    assert.ok((to - from + 1) * 31 <= 5000, "within the runs a month the free plan has");
  }
});
