// Every server action and route handler that writes is called the way a browser would call it, by people who must be refused:
// someone signed out, someone of another college, every role the action is not for, and (where the record belongs to a person)
// another person of the same role. After each attempt every table that is not a log is compared, by row count and content.
// Then the right person sends the very same form and it does write, which shows the refusals were not caused by a bad form.
// The lists of actions and of their operations are read from the source, so a new one without a case fails. Real PostgreSQL, the app's own
// database role, one transaction that is rolled back.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { formOf, load, outcomeOf, person, signInAs, Stage, type Fields, type Person } from "./support/act";
import { firstCases, noRefusalCase, people, prepare, rolesOf, triedElsewhere, type Case, type World } from "./support/action-cases";
import { clubCases } from "./support/cases/clubs";
import { peopleCases } from "./support/cases/people";
import { officeCases } from "./support/cases/office";
import { researchCases } from "./support/cases/research";
import { teachingCases } from "./support/cases/teaching";
import { planningCases } from "./support/cases/planning";
import { campusCases } from "./support/cases/campus";
import { transportCases } from "./support/cases/transport";
import { everydayCases } from "./support/cases/everyday";
import { operations } from "./support/operations";
import { leftOf, tablesWith } from "./support/person-left";
import { fixtures as f } from "../scripts/fixtures";
import type { Role } from "../lib/scope";

/** Tables that only record that something was tried or seen; a refusal may add to them. */
const logs = ["session", "rateLimit", "sign_in_failure", "sign_in_code_request", "sign_in_lock", "verification", "dev_mailbox", "mail_quota"];
const cases: Case[] = [...firstCases, ...clubCases, ...everydayCases, ...transportCases, ...campusCases, ...planningCases, ...researchCases, ...teachingCases, ...officeCases, ...peopleCases];
const stage = new Stage();
const world = { q: (text: string, values?: unknown[]) => stage.owner(text, values), who: {} as Record<string, Person>, id: {} as Record<string, string>,
  send: async (action, who, role, fields) => {
    const run = await actionOf(action);
    signInAs(world.who[who]);
    try { return await routed(() => run({}, formOf({ institution: f.institution, role, ...fields }))) as Record<string, unknown>; }
    catch (error) { if ((error as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) return {}; throw error; }
    finally { signInAs(null); }
  } } as World;
let routed: <T>(run: () => Promise<T>) => Promise<T>;

before(async () => {
  await stage.open(logs);
  const { db, routeDatabase } = await import("../lib/db");
  void db;
  const pool = stage.pool();
  routed = run => routeDatabase(pool, run);
  await prepare(world);
  for (const [key, email] of Object.entries(people)) world.who[key] = await person(stage, email);
});
after(async () => { await stage.close(); await (await import("../lib/db")).db.end(); });

const modules = new Map<string, Promise<Record<string, (...args: unknown[]) => Promise<unknown>>>>();
const actionOf = async (name: string) => {
  const [file, exported] = name.split("#");
  if (!modules.has(file)) modules.set(file, import(`../app/${file}`));
  const run = (await modules.get(file)!)[exported];
  assert.ok(run, `${name} exists`);
  return run;
};
async function attempt(item: Case, who: Person | null, institution: string, role: string, extra: { college?: string; swap?: [string, string] } = {}) {
  const run = await actionOf(item.action);
  const fields: Fields = { ...(await (typeof item.form === "function" ? item.form(world) : item.form)) };
  if (extra.swap) for (const [key, value] of Object.entries(fields)) if (typeof value === "string") fields[key] = value.replace(...extra.swap);
  signInAs(who);
  const result = await stage.changes(() => routed(async () => item.call
    ? item.call(run, { institution, role, fields })
    : run.length === 1 ? run(formOf({ institution, role, ...fields })) : run({}, formOf({ institution, role, ...fields }))), extra.college);
  signInAs(null);
  return { ...outcomeOf(result.outcome), changed: result.changed, operation: typeof fields.operation === "string" ? fields.operation : "" };
}

/** Bus records of another college, one of each kind that a form can name. Made once, when the first form that names one is tried. */
const busTables = ["transport_route", "transport_stop", "transport_trip", "transport_vehicle", "transport_schedule", "transport_bus", "transport_bus_stop"];
let theirs: Record<string, string> | null = null;
async function theirBuses() {
  if (theirs) return theirs;
  const college = f.otherInstitution, one = async (sql: string, ...values: unknown[]) => (await stage.owner<{ id: string }>(sql, [college, ...values]))[0].id;
  const route = await one("INSERT INTO transport_route (institution_id,code,label,direction) VALUES ($1,'TH1','Their line','inbound') RETURNING id");
  await stage.owner("INSERT INTO transport_route_revision (institution_id,route_id,revision,published_at) VALUES ($1,$2,1,now())", [college, route]);
  const stops = [];
  for (const n of [1, 2]) {
    stops.push(await one("INSERT INTO transport_stop (institution_id,route_id) VALUES ($1,$2) RETURNING id", route));
    await stage.owner("INSERT INTO transport_route_stop (institution_id,route_id,revision,stop_id,stop_order,label,lat,lon,arrival_offset_min) VALUES ($1,$2,1,$3,$4,$5,12.2,76.6,$6)", [college, route, stops[n - 1], n, `Their stop ${n}`, n * 5 - 5]);
  }
  await stage.owner("UPDATE transport_route SET published_revision=1 WHERE institution_id=$1 AND id=$2", [college, route]);
  const vehicle = await one("INSERT INTO transport_vehicle (institution_id,label,seat_capacity,permitted_capacity) VALUES ($1,'Their bus',40,40) RETURNING id");
  const schedule = await one("INSERT INTO transport_schedule (institution_id,id,route_id,revision,vehicle_id,weekday,departure,service_id) VALUES ($1,gen_random_uuid(),$2,1,$3,1,'07:10',gen_random_uuid()) RETURNING id", route, vehicle);
  const trip = await one(`INSERT INTO transport_trip (institution_id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,state,made_automatically)
    VALUES ($1,$2,$3,1,$4,current_date,now()+interval '1 hour','live','scheduled',true) RETURNING id`, schedule, route, vehicle);
  const bus = await one("INSERT INTO transport_bus (institution_id,code,area,route_id) VALUES ($1,'TH1','Their area',$2) RETURNING id", route);
  const listed = await one("INSERT INTO transport_bus_stop (institution_id,bus_id,label,stop_order,route_id,route_stop_id) VALUES ($1,$2,'Their stop 1',1,$3,$4) RETURNING id", bus, route, stops[0]);
  return theirs = { transport_route: route, transport_stop: stops[0], transport_vehicle: vehicle, transport_schedule: schedule, transport_trip: trip, transport_bus: bus, transport_bus_stop: listed };
}
/** Every route, stop, trip, bus and service that the case's form names, each with one of the same kind at the other college. */
async function strangeIds(item: Case) {
  const fields = await (typeof item.form === "function" ? item.form(world) : item.form), found: { table: string; swap: [string, string] }[] = [];
  const ids = new Set(Object.values(fields).flatMap(value => typeof value === "string" ? value.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g) ?? [] : []));
  for (const id of ids) for (const table of busTables)
    if ((await stage.owner(`SELECT 1 FROM ${table} WHERE institution_id=$1 AND id=$2`, [f.institution, id])).length) found.push({ table, swap: [id, (await theirBuses())[table]] });
  return found;
}
const triedStrange = new Map<string, number>();

/** "action operation" of every case whose refusals and whose right form were both tried. */
const triedOperations = new Set<string>();
for (const item of cases) test(`${item.action} ${item.name}`, async () => {
  await item.first?.(world);
  const role = item.role ?? rolesOf[item.as];
  const right = world.who[item.as];
  const refused = async (label: string, who: Person | null, institution: string, as: string, college?: string) => {
    const result = await attempt(item, who, institution, as, { college });
    assert.deepEqual(result.changed, [], `${label} changed ${result.changed.join(", ")} (${result.kind}: ${result.text})`);
    if (!college && !item.quiet) assert.ok(result.kind === "refused" || result.kind === "missing" || result.kind === "sent" && (!who || item.redirects) , `${label} is refused, got ${result.kind}: ${result.text}`);
    if (result.kind === "refused") assert.doesNotMatch(result.text, /could not confirm|could not be confirmed/i, `${label} is refused by a rule, not by a failure`);
  };
  await refused("Someone signed out", null, f.institution, role);
  if (!item.personal) {
    await refused("Someone of another college", world.who.rival, f.institution, role);
    // Another college's person, in their own college, naming this college's record: nothing of this college changes, and when the
    // form names a record made here it is refused outright.
    await refused("Another college's record", world.who.rival, f.otherInstitution, role, item.makes ? f.institution : undefined);
    for (const [key, own] of Object.entries(rolesOf)) {
      if (own === role || item.also?.includes(own as Role) || key === "rival" || !["student", "faculty", "hod", "principal", "admin", "transport", "driver"].includes(key)) continue;
      await refused(`A ${own}`, world.who[key], f.institution, own);
      await refused(`A ${own} who claims to be ${role}`, world.who[key], f.institution, role);
    }
  }
  for (const other of item.others ?? []) await refused(`Another person (${other})`, world.who[other], f.institution, item.personal ? "" : rolesOf[other]);
  // The right person, with one bus, route, stop, service or trip of another college among the college's own ids.
  for (const { table, swap } of await strangeIds(item)) {
    const result = await attempt(item, right, f.institution, role, { swap });
    assert.deepEqual(result.changed, [], `another college's ${table} changed ${result.changed.join(", ")} (${result.kind}: ${result.text})`);
    assert.ok(result.kind === "refused" || result.kind === "missing", `another college's ${table} is refused, got ${result.kind}: ${result.text}`);
    assert.doesNotMatch(result.text, /could not (confirm|be confirmed|save)/i, `another college's ${table} is refused by a rule, not by a failure`);
    triedStrange.set(table, (triedStrange.get(table) ?? 0) + 1);
  }
  const done = await attempt(item, right, f.institution, role);
  assert.ok(done.changed.length || item.reads, `The right person's same form writes, got ${done.kind}: ${done.text}`);
  triedOperations.add(`${item.action} ${done.operation}`.trim());
  if (!item.keep) return;
  // Kept for the cases that follow: the same form again, not put back this time.
  const run = await actionOf(item.action);
  const fields = await (typeof item.form === "function" ? item.form(world) : item.form);
  signInAs(right);
  await routed(async () => item.call ? item.call(run, { institution: f.institution, role, fields })
    : run.length === 1 ? run(formOf({ institution: f.institution, role, ...fields })) : run({}, formOf({ institution: f.institution, role, ...fields }))).catch(() => undefined);
  signInAs(null);
  await item.keep(world);
});

test("a record of another college was named in place of the college's own, for every kind of bus record", () => {
  assert.deepEqual([...triedStrange.keys()].sort(), [...busTables].sort());
  assert.ok([...triedStrange.values()].reduce((a, b) => a + b) >= 40, JSON.stringify([...triedStrange]));
});

test("every server action in the source has a case here or a written reason", () => {
  const listed = globSync("app/**/*.ts").filter(file => /^\s*["']use server["']/.test(readFileSync(file, "utf8")))
    .flatMap(file => [...readFileSync(file, "utf8").matchAll(/^export async function (\w+)/gm)].map(match => `${file.replace(/\\/g, "/").replace(/^app\//, "")}#${match[1]}`));
  assert.ok(listed.length > 100, "the source was read");
  const covered = new Set(cases.map(item => item.action));
  const missing = listed.filter(name => !covered.has(name) && !(name in noRefusalCase));
  assert.deepEqual(missing, [], "Add a refusal case in tests/support/action-cases.ts for each of these actions");
  assert.deepEqual(Object.keys(noRefusalCase).filter(name => !listed.includes(name) || covered.has(name)), [], "reasons only for actions that exist and have no case");
});

test("every operation the source answers to has a refusal here or a written reason", () => {
  const listed = operations().filter(o => !(o.action in noRefusalCase)).map(o => `${o.action} ${o.operation}`.trim());
  assert.ok(listed.length > 800, "the source was read");
  const here = listed.filter(name => triedOperations.has(name)), missing = listed.filter(name => !triedOperations.has(name) && !(name in triedElsewhere));
  assert.deepEqual(missing, [], "Add a refusal case under tests/support/cases for each of these operations");
  assert.ok(here.length >= 0.9 * listed.length, `${here.length} of ${listed.length} operations are tried here`);
  assert.deepEqual(Object.keys(triedElsewhere).filter(name => !listed.includes(name) || triedOperations.has(name)), [], "reasons only for operations that exist and have no case");
  for (const [name, { test: file, calls }] of Object.entries(triedElsewhere)) if (file) assert.match(readFileSync(file, "utf8"), new RegExp(`rejects\\((?:\\(\\) => )?${calls}\\(`), `${file} still refuses someone for ${name}`);
});

// Route handlers: every address that writes, downloads a record or takes a device's report. A person of another college, someone
// signed out and a device without its key get nothing back and change nothing.
const own = (who: string) => () => new URLSearchParams({ institution: f.institution, role: rolesOf[who] });
type Route = { file: string; method: "GET" | "POST"; as?: string; params?: () => Record<string, string>; query?: () => Record<string, string>; json?: unknown; headers?: Record<string, string>; open?: boolean };
const routes: Route[] = [
  { file: "files/[id]", method: "GET", as: "student", params: () => ({ id: world.id.submission }), query: () => ({ assignment: world.id.assignment }) },
  { file: "resources/[id]", method: "GET", as: "faculty", params: () => ({ id: world.id.resource }), open: true },
  { file: "records/export", method: "GET", as: "admin" }, { file: "eligibility/export", method: "GET", as: "hod", query: () => ({ offering: f.offering }) },
  { file: "marks/export", method: "GET", as: "faculty", query: () => ({ offering: f.offering }), open: true },
  { file: "degree-records/[id]", method: "GET", as: "student", params: () => ({ id: world.id.result }) }, { file: "cases/evidence/[id]", method: "GET", as: "student", params: () => ({ id: world.id.case }) },
  { file: "files/research/[id]", method: "GET", as: "faculty", params: () => ({ id: world.id.project }) }, { file: "communities/files/[id]", method: "GET", as: "faculty", params: () => ({ id: world.id.group }) },
  { file: "partnerships/[id]/document", method: "GET", as: "admin", params: () => ({ id: world.id.agreement }) }, { file: "collaboration/[share]/file", method: "GET", as: "faculty", params: () => ({ share: world.id.share }) },
  { file: "notices/files/[id]", method: "GET", as: "student", params: () => ({ id: world.id.entry }) }, { file: "learning/plan.ics", method: "GET", as: "student", open: true },
  { file: "timetable/upload/template", method: "GET", as: "admin", query: () => ({ section: f.section }) }, { file: "college-logo", method: "GET", as: "student" },
  { file: "search/ask", method: "POST", as: "student", json: { q: "fees" } }, { file: "api/push", method: "GET", as: "student" },
  { file: "settings/data/copy", method: "GET", as: "student", open: true },
  { file: "api/transport/timeline", method: "GET", as: "student", open: true }, { file: "api/transport/office-alerts", method: "POST", as: "transport" },
  { file: "api/transport/backup", method: "POST", as: "student", json: { trip: f.offering } }, { file: "api/transport/driver/photo", method: "GET", as: "transport", query: () => ({ report: f.offering }) },
  { file: "api/cron/alerts", method: "GET" },
  ...(["GET", "POST"] as const).flatMap(method => ["api/transport/driver", "api/transport/boarding", "api/transport/osmand", "api/cron/worker"].map(file => ({ file, method, ...(method === "POST" ? { json: { operation: "start" } } : {}) }))),
];
/** Addresses anyone may open, each with its reason. */
const openRoutes: Record<string, string> = {
  "api/auth/[...all]": "The sign-in library's own addresses; its rules are in tests/account-security.test.ts and tests/pilot-access.test.ts",
  "calendar/feed/[token]": "A phone's calendar has no session: the private address is the key, kept only as a fingerprint; its refusals are in tests/calendar-feed.test.ts",
  "api/college/[college]/[what]": "Other software has no session: the office's key is the proof, kept only as a fingerprint; its refusals are in tests/outside-key.test.ts",
  "api/version": "Which release is running, nothing about a person", "api/health": "Whether the service is up, nothing about a person",
  "driver/sw.js": "The driver app's own script", "driver/manifest.webmanifest": "The driver app's name and icon", ".well-known/assetlinks.json": "The Android app's public fingerprint",
};
for (const item of routes) test(`${item.method} /${item.file}`, async () => {
  const handlers = await import(`../app/${item.file}/route.ts`) as Record<string, (request: Request, context: unknown) => Promise<Response>>;
  const { NextRequest } = load("next/server") as { NextRequest: new (url: string, init: RequestInit) => Request };
  const saved = { ...process.env };
  Object.assign(process.env, { NEXUS_TRANSPORT_LIVE_ENABLED: "true", NEXUS_TRANSPORT_LOCAL_TEST: "1", NEXUS_TRANSPORT_RIDER_BACKUP_ENABLED: "true", CRON_SECRET: "a-fictional-secret-of-32-characters" });
  const send = async (who: Person | null) => {
    const query = new URLSearchParams({ ...(item.as ? Object.fromEntries(own(item.as)()) : {}), ...item.query?.() });
    const body = item.json === undefined ? undefined : JSON.stringify({ ...(item.as ? Object.fromEntries(own(item.as)()) : {}), ...item.json as object });
    signInAs(who);
    const result = await stage.changes(() => routed(() => handlers[item.method](new NextRequest(`http://127.0.0.1:3000/${item.file}?${query}`, { method: item.method, ...(body ? { body } : {}),
      headers: { origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000", ...(body ? { "content-type": "application/json", "content-length": String(body.length) } : {}), ...item.headers } }),
    { params: Promise.resolve(item.params?.() ?? {}) })));
    signInAs(null);
    return { ...outcomeOf(result.outcome), changed: result.changed };
  };
  try {
    for (const [label, who] of [["Someone signed out", null], ["Someone of another college", world.who.rival], ...(item.as ? [] : [["A signed-in student", world.who.student] as const])] as const) {
      const result = await send(who);
      assert.deepEqual(result.changed, [], `${label} changed ${result.changed.join(", ")}`);
      if (item.file === "api/push" && who) continue;  // answers with the caller's own messages only, whoever they are
      assert.ok(result.kind !== "done" && result.kind !== "crashed", `${label} is refused, got ${result.kind}: ${result.text}`);
    }
    if (item.open) assert.equal((await send(world.who[item.as!])).kind, "done", "the right person gets it");
  } finally { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); }
});

test("every route handler in the source is tried here or listed as open to anyone", () => {
  const listed = globSync("app/**/route.ts").flatMap(file => [...readFileSync(file, "utf8").matchAll(/^export (?:async function|const) (GET|POST|PUT|PATCH|DELETE)\b/gm)]
    .map(match => `${match[1]} ${file.replace(/\\/g, "/").replace(/^app\//, "").replace(/\/route\.ts$/, "")}`));
  assert.ok(listed.length > 25, "the source was read");
  const tried = new Set(routes.map(item => `${item.method} ${item.file}`));
  assert.deepEqual(listed.filter(name => !tried.has(name) && !(name.split(" ")[1] in openRoutes)), [], "Add these to the routes table");
});

// Last, because it takes Asha away: by now she has records in many modules, made by the app itself, under every rule of the tables.
test("a student who used the whole app is deleted by two people, and none of her words, names or contacts stay", async () => {
  const her = world.who.student, client = { query: async (text: string, values?: unknown[]) => {
    // Reads every table; put back each time, so the one long transaction does not hold a lock on all of them.
    await stage.owner("SAVEPOINT scan");
    try { const rows = await stage.owner(text, values); return { rows, rowCount: rows.length }; } finally { await stage.owner("ROLLBACK TO SAVEPOINT scan"); await stage.owner("RELEASE SAVEPOINT scan"); }
  } } as unknown as Parameters<typeof tablesWith>[0];
  const { rows: [account] } = await client.query<{ name: string; email: string }>('SELECT name,email FROM "user" WHERE id=$1', [her.id]);
  const request = "aaaaaaaa-0000-4000-8000-00000000e4a5";
  await stage.owner("UPDATE custody_loan SET returned_at=clock_timestamp(),received_by=$2,condition='good' WHERE borrower_id=$1 AND returned_at IS NULL", [her.id, world.who.admin.id]);
  await stage.owner("UPDATE ragging_report r SET state='closed',closed_at=clock_timestamp(),closed_by=$2,outcome='Settled' FROM ragging_reporter x WHERE x.report_id=r.id AND x.reporter_id=$1", [her.id, world.who.principal.id]);
  await stage.owner("INSERT INTO deletion_request (institution_id,id,account_id,what,details,state,answer,answered_by,closed_at) VALUES ($1,$2,$3,'everything','All of it','agreed','Agreed',$4,now())", [f.institution, request, her.id, world.who.admin.id]);
  const tables = (await leftOf(client, her.id)).length;
  assert.ok(tables > 40, `she stands in ${tables} columns before`);
  const first = await world.send("actions/your-data.ts#yourDataAction", "admin", "admin", { operation: "erase-prepare", request, name: account.name });
  assert.equal(first.error, undefined);
  const done = await world.send("actions/your-data.ts#yourDataAction", "admin2", "admin", { operation: "erase-now", request, name: account.name });
  assert.equal(done.error, undefined, String(done.error));
  for (const word of [account.name, account.email]) assert.deepEqual(await tablesWith(client, word), [], word);
  assert.equal((await stage.owner<{ n: string }>("SELECT count(*) AS n FROM membership WHERE account_id=$1 AND ended_at IS NULL", [her.id]))[0].n, "0");
});
