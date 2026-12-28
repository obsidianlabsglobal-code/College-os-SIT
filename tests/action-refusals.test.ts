// Every server action and route handler that writes is called the way a browser would call it, by people who must be refused:
// someone signed out, someone of another college, every role the action is not for, and (where the record belongs to a person)
// another person of the same role. After each attempt every table that is not a log is compared, by row count and content.
// Then the right person sends the very same form and it does write, which shows the refusals were not caused by a bad form.
// The list of actions is read from the source, so a new one without a case fails the last test. Real PostgreSQL, the app's own
// database role, one transaction that is rolled back.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { formOf, load, outcomeOf, person, signInAs, Stage, type Fields, type Person } from "./support/act";
import { cases, noRefusalCase, people, prepare, rolesOf, type Case, type World } from "./support/action-cases";
import { fixtures as f } from "../scripts/fixtures";
import type { Role } from "../lib/scope";

/** Tables that only record that something was tried or seen; a refusal may add to them. */
const logs = ["session", "rateLimit", "sign_in_failure", "sign_in_code_request", "verification", "dev_mailbox", "mail_quota"];
const stage = new Stage();
const world = { q: (text: string, values?: unknown[]) => stage.owner(text, values), who: {} as Record<string, Person>, id: {} as Record<string, string>,
  send: async (action, who, role, fields) => {
    const run = await actionOf(action);
    signInAs(world.who[who]);
    try { return await routed(() => run({}, formOf({ institution: f.institution, role, ...fields }))) as Record<string, unknown>; }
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
async function attempt(item: Case, who: Person | null, institution: string, role: string, extra: { college?: string } = {}) {
  const run = await actionOf(item.action);
  const fields: Fields = { ...(await (typeof item.form === "function" ? item.form(world) : item.form)) };
  signInAs(who);
  const result = await stage.changes(() => routed(async () => item.call
    ? item.call(run, { institution, role, fields })
    : run.length === 1 ? run(formOf({ institution, role, ...fields })) : run({}, formOf({ institution, role, ...fields }))), extra.college);
  signInAs(null);
  return { ...outcomeOf(result.outcome), changed: result.changed };
}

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
  const done = await attempt(item, right, f.institution, role);
  assert.ok(done.changed.length || item.reads, `The right person's same form writes, got ${done.kind}: ${done.text}`);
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

test("every server action in the source has a case here or a written reason", () => {
  const listed = globSync("app/**/*.ts").filter(file => /^\s*["']use server["']/.test(readFileSync(file, "utf8")))
    .flatMap(file => [...readFileSync(file, "utf8").matchAll(/^export async function (\w+)/gm)].map(match => `${file.replace(/\\/g, "/").replace(/^app\//, "")}#${match[1]}`));
  assert.ok(listed.length > 100, "the source was read");
  const covered = new Set(cases.map(item => item.action));
  const missing = listed.filter(name => !covered.has(name) && !(name in noRefusalCase));
  assert.deepEqual(missing, [], "Add a refusal case in tests/support/action-cases.ts for each of these actions");
  assert.deepEqual(Object.keys(noRefusalCase).filter(name => !listed.includes(name) || covered.has(name)), [], "reasons only for actions that exist and have no case");
});
void load;
