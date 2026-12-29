// covers: ID-010, ID-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { Pool } from "pg";
import { renderToStaticMarkup } from "react-dom/server";
import { GET as health } from "../app/api/health/route";
import { Part, PartMissing } from "../app/part";
import { academicSnapshot } from "../lib/academic-snapshot";
import { db } from "../lib/db";
import { homeView } from "../lib/home";
import { failureCode, orMissing } from "../lib/part-failure";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

// When one part of a page cannot be read: that part says so, the rest works, it is logged once with a short code and nothing about a person,
// and /api/health says "degraded". When the main content cannot be read, the page fails.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), zone = "Asia/Kolkata";
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) as.set(alias, { role, institution: f.institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id });
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

/** Runs with the app not allowed to read a table: a query that is broken for real. */
async function without<T>(table: string, run: () => Promise<T>) {
  const log = mock.method(console, "error", () => undefined);
  await owner.query(`REVOKE SELECT ON ${table} FROM nexus_app`);
  try { return { value: await run().catch(error => error as Error), lines: log.mock.calls.map(c => c.arguments) }; }
  finally { await owner.query(`GRANT SELECT ON ${table} TO nexus_app`); log.mock.restore(); }
}
const status = async (query = "") => { const r = await health(new Request(`http://127.0.0.1/api/health${query}`)); return { http: r.status, ...await r.json() as { status: string; failed?: { part: string; code: string; failures: number }[] } }; };

test("a home without its bus is still a home: it names what is missing, logs it once, and never says that nothing is waiting", async () => {
  assert.equal((await status()).status, "ok");
  const well = await homeView(as.get("student")!, zone);
  assert.deepEqual(well.missing, []);
  const { value, lines } = await without("transport_bus_rider", () => homeView(as.get("student")!, zone));
  assert.ok(!(value instanceof Error));
  assert.deepEqual(value.missing, ["your bus"]);
  assert.equal(value.main.title, well.main.title);
  assert.deepEqual(lines, [["A part of a page could not load", { part: "home.bus", code: "db-42501" }]]);
  await new Promise(done => setTimeout(done, 200));
  assert.deepEqual(await status(), { http: 200, status: "degraded", failed: [{ part: "home.bus", code: "db-42501", failures: 1 }] });
  assert.equal((await status("?strict=1")).http, 503);
  const { rows } = await owner.query("SELECT part,code,failures FROM part_failure");
  assert.deepEqual(rows, [{ part: "home.bus", code: "db-42501", failures: 1 }], "kept for the other servers");
});

test("a home whose main content cannot be read fails as a whole", async () => {
  for (const [who, table] of [["student", "class_session"], ["faculty", "class_session"], ["hod", "class_session"]] as const) {
    const { value } = await without(table, () => homeView(as.get(who)!, zone));
    assert.equal((value as { code?: string }).code, "42501", who);
  }
});

test("a leader's list that is only partly there is not called clear", async () => {
  const { value } = await without("staff_leave", () => homeView(as.get("principal")!, zone));
  assert.ok(!(value instanceof Error));
  assert.ok(value.missing!.includes("leave requests to decide"));
  assert.notEqual(value.main.title, "Nothing is waiting for you");
});

test("My academics keeps the subjects and names what is missing", async () => {
  const { value } = await without("internal_mark", () => academicSnapshot(as.get("student")!, zone));
  assert.ok(!(value instanceof Error));
  assert.ok(value!.subjects.length > 0);
  assert.ok(value!.missing.includes("your internal marks"));
});

test("a Part draws its content, or says in plain words what is missing; a redirect passes through", async () => {
  const log = mock.method(console, "error", () => undefined);
  try {
    assert.equal(renderToStaticMarkup(await Part({ name: "test.part", what: "your test", load: async () => "here" })), "here");
    const html = renderToStaticMarkup(await Part({ name: "test.part", what: "your test", load: async () => { throw new Error("asha@example.invalid has 40%"); } }));
    assert.match(html, /role="status"/);
    assert.match(html, /We could not load your test just now\. The rest of this page works\./);
    assert.match(html, /<a class="button secondary" href="">Try again<\/a>/);
    assert.doesNotMatch(html + JSON.stringify(log.mock.calls.map(c => c.arguments)), /asha/);
    const away = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    await assert.rejects(async () => orMissing("test.part", Promise.reject(away), null, []), away);
    assert.equal(log.mock.callCount(), 1);
  } finally { log.mock.restore(); }
  assert.match(renderToStaticMarkup(PartMissing({ what: ["your bus", "your exams", "cases"] })!), /your bus, your exams and cases/);
  assert.equal(PartMissing({ what: [] }), null);
});

test("codes are short and say what kind of failure it was", () => {
  const code = (e: object) => failureCode(e);
  assert.deepEqual([code({ code: "57014" }), code({ message: "timeout exceeded when trying to connect" }), code({ code: "ECONNREFUSED" }), code({ code: "57P01" }), code({ code: "42P01" }), code(new Error("Asha Sen")), failureCode(null)],
    ["timeout", "database-busy", "database-down", "database-down", "db-42P01", "error", "error"]);
});
