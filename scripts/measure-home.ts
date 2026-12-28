// How fast each role's home is, and how many times it reads the database, on a local fictional database.
//   1. npm run db:seed && npm run db:seed-demo (NEXUS_DEMO_SEED=1, a local database that is only for this)
//   2. start the app on a local port, then: npx tsx scripts/measure-home.ts http://127.0.0.1:3101 [path, "/" by default] [role alias …]
// "Reads" are database round trips: committed transactions counted by PostgreSQL itself (every query outside a transaction is one),
// divided by the number of page views. They include the session check and the menu. A page's reads that go out joined (lib/read-batch.ts) are one. Nothing is written and no other host is called.
import "./environment";
import { Client } from "pg";
import { databaseConnection } from "../lib/database-target";
import { demoEmail, demoPassword, fixtures as f, personas } from "./fixtures";

const [base = "http://127.0.0.1:3101", path = "/", ...only] = process.argv.slice(2);
const VIEWS = 12;
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

async function main() {
  const local = (url: string) => ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
  if (!local(base) || !local(process.env.MIGRATION_DATABASE_URL ?? "http://unset")) throw new Error("This measures a local app on a local database only.");
  const client = new Client({ connectionString: databaseConnection("migration") });
  await client.connect();
  // A connection hands in its last counts when it has been quiet for ten seconds, so shorter waits miss some of them.
  const commits = async () => { await pause(10_800); return Number((await client.query("SELECT xact_commit FROM pg_stat_database WHERE datname=current_database()")).rows[0].xact_commit); };
  try {
    for (const [, alias, role] of Object.values(personas).filter(([, a]) => only.length ? only.includes(a) : !["outsider", "replacement", "tenant"].includes(a))) {
      const signIn = await fetch(`${base}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ email: demoEmail(alias), password: demoPassword }) });
      if (!signIn.ok) throw new Error(`Sign-in as ${alias} failed: ${signIn.status}`);
      const cookie = signIn.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
      const url = `${base}${path}${path.includes("?") ? "&" : "?"}institution=${f.institution}&role=${role}`;
      const view = async () => { const at = performance.now(), page = await fetch(url, { headers: { cookie } }), html = await page.text(); return { ms: performance.now() - at, status: page.status, size: html.length }; };
      for (let i = 0; i < 3; i++) await view();  // compile and warm up
      const idleAt = await commits(), times: number[] = [];
      let last = { status: 0, size: 0 };
      for (let i = 0; i < VIEWS; i++) { const v = await view(); times.push(v.ms); last = v; }
      const reads = (await commits() - idleAt - 1) / VIEWS;
      times.sort((a, b) => a - b);
      console.log(`${alias.padEnd(10)} ${String(last.status)}  reads per view ${reads.toFixed(1).padStart(5)}  median ${times[VIEWS / 2].toFixed(0).padStart(4)} ms  html ${(last.size / 1024).toFixed(0)} KB`);
    }
  } finally { await client.end(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
