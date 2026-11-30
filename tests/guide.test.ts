// covers: ID-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { saveWalkthrough, walkthroughDue } from "../lib/guide";
import { help, tours } from "../lib/guide-content";
import { fixtures } from "../scripts/fixtures";
import type { Role, Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution, tag = randomUUID().slice(0, 8);
const [learner, teacher, leaver] = ["learner", "teacher", "leaver"].map(n => `guide-${n}-${tag}`);
const as = (account: string, role: Role, institution = i): Scope => ({ institution, account, role });
const rejects = (run: () => Promise<unknown>) =>
  assert.rejects(async () => run(), (e: unknown) => e instanceof WorkflowError || (e as Error).name === "ZodError");
const rows = async (account: string) => (await owner.query("SELECT institution_id,role,outcome FROM guide_walkthrough WHERE account_id=$1 ORDER BY role", [account])).rows;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT a,'Fictional guide '||a,a||'@nexus.example.invalid',false FROM unnest($1::text[]) a`, [[learner, teacher, leaver]]);
  await owner.query(`INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student'),($1,$2,'faculty'),($1,$3,'faculty'),($1,$4,'student')`, [i, learner, teacher, leaver]);
});
after(async () => {
  const ids = [learner, teacher, leaver];
  await owner.query("DELETE FROM audit_event WHERE actor_id=ANY($1)", [ids]);
  await owner.query("DELETE FROM guide_walkthrough WHERE account_id=ANY($1)", [ids]);
  await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [ids]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [ids]);
  await Promise.all([db.end(), owner.end()]);
});

test("the walkthrough is due once per role until finished or skipped, and the choice is saved and audited without content", async () => {
  const student = as(learner, "student"), faculty = as(learner, "faculty");
  assert.equal(await walkthroughDue(student), true, "a fresh member sees it");
  await saveWalkthrough(student, { outcome: "finished" });
  assert.equal(await walkthroughDue(student), false, "finished: not shown again");
  assert.equal(await walkthroughDue(faculty), true, "another role of the same member still gets its own tour");
  await saveWalkthrough(faculty, { outcome: "skipped" });
  assert.equal(await walkthroughDue(faculty), false, "skipped: not shown again");
  await saveWalkthrough(student, { outcome: "finished" });
  assert.deepEqual(await rows(learner), [{ institution_id: i, role: "faculty", outcome: "skipped" }, { institution_id: i, role: "student", outcome: "finished" }]);
  const audit = (await owner.query("SELECT entity_id,action,subject_id,ref,revision FROM audit_event WHERE actor_id=$1 ORDER BY id", [learner])).rows;
  assert.deepEqual(audit.map(r => r.action), ["guide.walkthrough_finished", "guide.walkthrough_skipped", "guide.walkthrough_finished"]);
  assert.ok(audit.every(r => r.entity_id === i && r.subject_id === learner && r.ref === null && r.revision === null), "metadata only");
});

test("don't show again turns it off for every role, and one member's choice never changes another's", async () => {
  assert.equal(await walkthroughDue(as(teacher, "faculty")), true);
  await saveWalkthrough(as(leaver, "student"), { outcome: "turned_off" });
  assert.equal(await walkthroughDue(as(teacher, "faculty")), true, "another member is unaffected");
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'faculty')", [i, leaver]);
  assert.equal(await walkthroughDue(as(leaver, "faculty")), false, "turned off covers a role added later");
});

test("only the member's own active role in this college can save or read it", async () => {
  const before = await rows(teacher);
  await rejects(() => saveWalkthrough(as(teacher, "faculty", fixtures.otherInstitution), { outcome: "finished" }));
  assert.equal(await walkthroughDue(as(teacher, "faculty", fixtures.otherInstitution)), false, "no membership in the other college: never due");
  await rejects(() => saveWalkthrough(as(teacher, "admin"), { outcome: "finished" }));
  assert.equal(await walkthroughDue(as(teacher, "admin")), false, "a role the member does not hold");
  await rejects(() => saveWalkthrough(as(teacher, "faculty"), { outcome: "hidden" }));
  await rejects(() => saveWalkthrough(as(teacher, "faculty"), {}));
  await owner.query("UPDATE membership SET ended_at=now() WHERE account_id=$1", [teacher]);
  await rejects(() => saveWalkthrough(as(teacher, "faculty"), { outcome: "finished" }));
  assert.equal(await walkthroughDue(as(teacher, "faculty")), false, "an ended membership");
  assert.deepEqual(await rows(teacher), before, "nothing was written by a refused save");
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE actor_id=$1", [teacher])).rows[0].n, 0);
});

test("every role has a 4 to 9 step tour and a guide in plain words, repeated in docs/USER_GUIDE.md", () => {
  const doc = readFileSync("docs/USER_GUIDE.md", "utf8");
  const code = /\b(?:PL|CR|FC|SL|ID|DH|LE|AD|SP|OP|SA|TR|CL|TO|INV|AI|AG[A-Z]{2})-\d{3}\b|\b[a-z]+(?:_[a-z0-9]+)+\b/;
  for (const role of Object.keys(tours) as Role[]) {
    assert.ok(tours[role].length >= 4 && tours[role].length <= 9, `${role} tour length`);
    assert.ok(help[role].length > 0, `${role} guide`);
    for (const text of [...tours[role].flatMap(s => [s.title, s.text]), ...help[role].flatMap(s => [s.title, ...s.steps])]) assert.doesNotMatch(text, code);
    for (const section of help[role]) {
      assert.ok(doc.includes(`### ${section.title}`), `USER_GUIDE.md has "${section.title}"`);
      for (const step of section.steps) assert.ok(doc.includes(step), `USER_GUIDE.md repeats "${step}"`);
    }
  }
});
