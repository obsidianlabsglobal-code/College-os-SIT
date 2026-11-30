// Rehearse the documented fictional day with separate databases for phone and laptop.
import "./environment";
import { spawn } from "node:child_process";
import { mkdir, open } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "pg";

if (process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true") throw Error("Disable live transport before rehearsing fictional data.");
const keys = ["MIGRATION_DATABASE_URL", "DATABASE_URL", "WORKER_DATABASE_URL"] as const;
if (process.env.NEXUS_DEMO_SEED !== "1") throw Error("Set NEXUS_DEMO_SEED=1 for a fictional local rehearsal.");
const urls = keys.map(key => {
  const value = process.env[key];
  if (!value) throw Error(`Configure ${key} for local PostgreSQL.`);
  const url = new URL(value);
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw Error("The demo rehearsal accepts only local fictional databases.");
  return url;
});
if (urls.some(url => url.hostname !== urls[0].hostname || url.port !== urls[0].port)) throw Error("Use the same local PostgreSQL server for all demo roles.");
const adminURL = new URL(urls[0]);
adminURL.pathname = "/postgres";
const admin = new Client({ connectionString: adminURL.href });
await admin.connect();
const runID = Date.now();

async function command(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { env, stdio: "inherit" });
  const status = await new Promise<number>((done, fail) => {
    child.once("error", fail);
    child.once("exit", code => done(code ?? 1));
  });
  if (status !== 0) throw Error(`Demo command failed with exit ${status}: ${args.join(" ")}`);
}
try {
  for (const width of [390, 1366]) {
    const database = `nexus_demo_proof_${runID}_${width}`;
    // Generated identifier contains only the fixed prefix and numeric run/viewport values.
    await admin.query(`CREATE DATABASE ${database}`);
    const env: NodeJS.ProcessEnv = { ...process.env, NEXUS_DEMO_WIDTH: String(width), BETTER_AUTH_URL: `http://127.0.0.1:${process.env.NEXUS_DEMO_PORT ?? 3000}`, NEXUS_TRANSPORT_SIMULATION_ENABLED: "true", NEXUS_TRANSPORT_LOCAL_TEST: "1", NEXUS_TRANSPORT_DEMO_SEED: "1", CI: "true" };
    for (const [index, key] of keys.entries()) {
      const url = new URL(urls[index]);
      url.pathname = "/" + database;
      env[key] = url.href;
    }
    console.log(`Rehearsing ${width}px on fresh fictional database ${database}`);
    for (const script of ["migrate", "migrate", "seed", "seed-demo"]) await command(["--import", "tsx", `scripts/${script}.ts`], env);
    await command(["--import", "tsx", "lib/transport/seed-demo.ts"], env);
    const output = resolve(`test-results/demo-proof-${runID}-${width}`);
    await mkdir(output, { recursive: true });
    env.PLAYWRIGHT_JSON_OUTPUT_FILE = resolve(output, "browser.json");
    const log = await open(resolve(output, "worker.log"), "w");
    const worker = spawn(process.execPath, ["--import", "tsx", "scripts/worker.ts"], { env, stdio: ["ignore", log.fd, log.fd] });
    try {
      await command(["node_modules/@playwright/test/cli.js", "test", "--config", "playwright.demo.config.ts", "--reporter", "line,json", "--output", resolve(output, "browser")], env);
    } finally {
      const exited = new Promise<void>(done => worker.once("exit", () => done()));
      worker.kill("SIGTERM");
      await exited;
      await log.close();
    }
  }
} finally { await admin.end(); }
