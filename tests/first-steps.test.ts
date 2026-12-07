// covers: ID-019
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { firstStepsHidden, hideFirstSteps } from "../lib/guide";
import { fixtures } from "../scripts/fixtures";
import type { Role, Scope } from "../lib/scope";

// The "Start here" card on a staff member's Today: "Got it, hide this" hides it for good for that member and role only.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution, tag = randomUUID().slice(0, 8);
const [lead, other, leaver] = ["lead", "other", "leaver"].map(n => `first-steps-${n}-${tag}`);
const as = (account: string, role: Role, institution = i): Scope => ({ institution, account, role });
const rejects = (run: () => Promise<unknown>) =>
  assert.rejects(async () => run(), (e: unknown) => e instanceof WorkflowError || (e as Error).name === "ZodError");
const audits = async (account: string) => (await owner.query("SELECT entity_id,action,subject_id,ref,revision FROM audit_event WHERE actor_id=$1 ORDER BY id", [account])).rows;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT a,'Fictional staff '||a,a||'@nexus.example.invalid',false FROM unnest($1::text[]) a`, [[lead, other, leaver]]);
  await owner.query(`INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'faculty'),($1,$2,'admin'),($1,$3,'faculty'),($1,$4,'faculty')`, [i, lead, other, leaver]);
});
after(async () => {
  const ids = [lead, other, leaver];
  await owner.query("DELETE FROM audit_event WHERE actor_id=ANY($1)", [ids]);
  await owner.query("DELETE FROM guide_first_steps WHERE account_id=ANY($1)", [ids]);
  await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [ids]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [ids]);
  await Promise.all([db.end(), owner.end()]);
});

test("hiding the card is saved for that member and role only, and audited without content", async () => {
  assert.equal(await firstStepsHidden(as(lead, "faculty")), false, "shown at first");
  await hideFirstSteps(as(lead, "faculty"), { hide: true });
  assert.equal(await firstStepsHidden(as(lead, "faculty")), true, "hidden for good in this role");
  assert.equal(await firstStepsHidden(as(lead, "admin")), false, "the member's other role still shows it");
  assert.equal(await firstStepsHidden(as(other, "faculty")), false, "another member is unaffected");
  assert.equal(await firstStepsHidden(as(lead, "faculty", fixtures.otherInstitution)), false, "another college is unaffected");
  await hideFirstSteps(as(lead, "faculty"), { hide: true });
  const stored = (await owner.query("SELECT institution_id,role FROM guide_first_steps WHERE account_id=$1", [lead])).rows;
  assert.deepEqual(stored, [{ institution_id: i, role: "faculty" }], "one stored row; hiding twice is harmless");
  assert.equal((await audits(lead)).length, 1, "audited once");
  const [row] = await audits(lead);
  const membership = (await owner.query("SELECT id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [i, lead])).rows[0].id;
  assert.deepEqual(row, { entity_id: membership, action: "guide.first_steps_hidden", subject_id: lead, ref: null, revision: null }, "metadata only");
});

test("only the member's own active role in this college can hide it", async () => {
  await rejects(() => hideFirstSteps(as(other, "faculty", fixtures.otherInstitution), { hide: true }));
  await rejects(() => hideFirstSteps(as(other, "hod"), { hide: true }));
  await rejects(() => hideFirstSteps(as(other, "faculty"), { hide: "yes" }));
  await rejects(() => hideFirstSteps(as(other, "faculty"), {}));
  await owner.query("UPDATE membership SET ended_at=now() WHERE account_id=$1", [leaver]);
  await rejects(() => hideFirstSteps(as(leaver, "faculty"), { hide: true }));
  assert.equal(await firstStepsHidden(as(leaver, "faculty")), false);
  assert.deepEqual([...await audits(other), ...await audits(leaver)], [], "nothing was written by a refused hide");
  assert.equal((await owner.query("SELECT 1 FROM guide_first_steps WHERE account_id=ANY($1)", [[other, leaver]])).rowCount, 0);
});
