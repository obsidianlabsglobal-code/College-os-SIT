// covers: FC-021
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { changeCall, noteInterest, researchCalls } from "../lib/research-calls";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const ids = { project: randomUUID(), otherProject: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state) VALUES
    ($1,$2,$3,$4,$5,'Fictional','approved'),($1,$6,$3,$7,$8,'Fictional','approved')`,
  [i, ids.project, fixtures.department, as.get("faculty")!.account, `Grid sensing ${tag}`, ids.otherProject, as.get("replacement")!.account, `Someone else ${tag}`]);
});

after(async () => {
  const calls = (await owner.query("SELECT id FROM research_call WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, calls]);
  await owner.query("DELETE FROM research_call WHERE institution_id=$1 AND id=ANY($2)", [i, calls]);
  await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(ids)]);
  await Promise.all([db.end(), owner.end()]);
});

test("a department head posts research opportunities; teachers in the department see open ones and note plans to apply", async () => {
  const hod = as.get("hod")!, faculty = as.get("faculty")!;
  const post = { operation: "post", department: fixtures.department, kind: "funding", title: `Seed grant ${tag}`, sponsor: "Fictional Research Board",
    summary: "Up to two years of support for early-career teachers.", deadline: date(30) };
  for (const alias of ["faculty", "student", "admin", "principal", "tenant"]) await rejects(() => changeCall(as.get(alias)!, post));
  await rejects(() => changeCall(hod, { ...post, department: fixtures.otherDepartment }), /unavailable/);
  await rejects(() => changeCall(hod, { ...post, deadline: date(-1) }), /has not passed/);
  await rejects(() => changeCall(hod, { ...post, kind: "lottery" }));
  const call = await changeCall(hod, post);
  const old = await changeCall(hod, { ...post, title: `Closed call ${tag}`, deadline: date(0) });
  await owner.query("UPDATE research_call SET deadline=deadline-1 WHERE institution_id=$1 AND id=$2", [i, old]);

  const seen = (await researchCalls(faculty)).filter(c => c.title.endsWith(tag));
  assert.deepEqual(seen.map(c => c.title), [`Seed grant ${tag}`], "closed opportunities are not shown to teachers");
  assert.deepEqual(seen[0].interested, [], "teachers do not see who else plans to apply");
  for (const alias of ["outsider", "student", "tenant", "principal"]) assert.ok(!(await researchCalls(as.get(alias)!)).some(c => c.id === call), alias);

  await rejects(() => noteInterest(as.get("student")!, { call, interested: true }));
  await rejects(() => noteInterest(faculty, { call: old, interested: true }), /unavailable/);
  await rejects(() => noteInterest(faculty, { call, interested: true, project: ids.otherProject }), /your current projects/);
  await noteInterest(faculty, { call, interested: true, project: ids.project });
  assert.deepEqual((await researchCalls(faculty)).find(c => c.id === call)!.my_project, `Grid sensing ${tag}`);
  const board = (await researchCalls(hod)).find(c => c.id === call)!;
  assert.deepEqual(board.interested, [{ name: "Riya Rao", project: `Grid sensing ${tag}` }]);
  assert.equal((await researchCalls(hod)).find(c => c.id === old)!.open, false, "the head still sees closed opportunities");

  // A teacher who no longer teaches in the department loses access.
  const ended = (await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL RETURNING offering_id",
    [i, faculty.account])).rows.map(r => r.offering_id);
  try {
    assert.ok(!(await researchCalls(faculty)).some(c => c.id === call));
    await rejects(() => noteInterest(faculty, { call, interested: false }), /unavailable/);
  } finally {
    await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND offering_id=ANY($3)", [i, faculty.account, ended]);
  }
  await noteInterest(faculty, { call, interested: false });
  assert.deepEqual((await researchCalls(hod)).find(c => c.id === call)!.interested, []);
  await changeCall(hod, { operation: "withdraw", call });
  await rejects(() => changeCall(hod, { operation: "withdraw", call }), /unavailable/);
  assert.ok(!(await researchCalls(faculty)).some(c => c.id === call));
  const events = (await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, call])).rows.map(r => r.action);
  assert.deepEqual(events, ["research_call.posted", "research_call.interest_noted", "research_call.interest_withdrawn", "research_call.withdrawn"]);
});
