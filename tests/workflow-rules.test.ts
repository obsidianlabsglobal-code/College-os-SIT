// covers: AD-020
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db, transaction } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { approveFeeReview, feeReviewSteps, getFeeReview, submitFeeReview } from "../lib/fee-review-record";
import { holdsRole, recordTransition, requireRole, requireSecondPerson } from "../lib/workflow-rules";
import { closeCase, openCase, assignCase, startCase } from "../lib/cases";
import { demoEmail, fixtures, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope & { email: string }>();
const i = fixtures.institution;
const person = (alias: string) => { const s = as.get(alias)!; return { id: s.account, email: s.email }; };
const previous = process.env.NEXUS_FEES_PREVIEW;
const clearReview = async () => {
  const ids = (await owner.query("SELECT id FROM fee_review_rehearsal WHERE institution_id=$1", [i])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, ids]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM fee_review_rehearsal_approval WHERE institution_id=$1", [i]);
  await owner.query("DELETE FROM fee_review_rehearsal WHERE institution_id=$1", [i]);
};

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution, email: demoEmail(alias) });
  }
  process.env.NEXUS_FEES_PREVIEW = "true";
  await clearReview();
});

after(async () => {
  await clearReview();
  if (previous === undefined) delete process.env.NEXUS_FEES_PREVIEW; else process.env.NEXUS_FEES_PREVIEW = previous;
  await Promise.all([db.end(), owner.end()]);
});

test("the shared rules check the current role under lock, keep maker and checker apart and leave one audit event", async () => {
  const admin = as.get("admin")!, student = as.get("student")!;
  await transaction(async client => {
    assert.equal(await holdsRole(client, admin), true);
    assert.equal(await holdsRole(client, admin, "principal"), false, "a role the actor does not hold is refused");
    await assert.rejects(() => requireRole(client, student, "admin"), WorkflowError);
    const { rows: [lock] } = await client.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype='tuple' OR mode='RowShareLock'");
    assert.ok(lock.n >= 1, "the membership row is held under a share lock");
  });
  assert.throws(() => requireSecondPerson(admin.account, admin.account), WorkflowError);
  assert.doesNotThrow(() => requireSecondPerson(admin.account, as.get("hod")!.account));
  const entity = "90000000-0000-4000-8000-00000000a020";
  await transaction(client => recordTransition(client, admin, entity, "workflow_rules.checked", 3, student.account));
  const { rows: [event] } = await owner.query("SELECT actor_id,action,revision,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, entity]);
  assert.deepEqual(event, { actor_id: admin.account, action: "workflow_rules.checked", revision: 3, subject_id: student.account });
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=$2)", [i, entity]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, entity]);
});

test("fee review goes through the shared rules: audited steps, a second person approves, and an ended role stops a step", async () => {
  const admin = as.get("admin")!, hod = as.get("hod")!;
  assert.equal(await submitFeeReview(hod, person("hod")), false, "the department head cannot submit");
  assert.equal(await submitFeeReview(admin, person("admin")), true);
  assert.equal(await submitFeeReview(admin, person("admin")), false, "one sample review per college");
  const review = (await getFeeReview(admin, person("admin")))!;
  assert.equal(await approveFeeReview(admin, person("admin"), review.id, review.digest), false, "the office cannot approve its own submission");
  assert.equal(await approveFeeReview(hod, person("hod"), review.id, "0".repeat(64)), false, "approval is tied to the exact evidence");

  // An HOD whose membership has ended cannot approve, even with the page still open.
  const { rows: [m] } = await owner.query("SELECT id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL LIMIT 1", [i, hod.account]);
  await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE id=$1", [m.id]);
  try {
    assert.equal(await approveFeeReview(hod, person("hod"), review.id, review.digest), false);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE id=$1", [m.id]);
  }
  assert.equal(await approveFeeReview(hod, person("hod"), review.id, review.digest), true);
  assert.equal(await approveFeeReview(hod, person("hod"), review.id, review.digest), false, "approved once");

  const { rows: events } = await owner.query("SELECT actor_id,action,revision,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, review.id]);
  assert.deepEqual(events, [
    { actor_id: admin.account, action: "fee_review.submitted", revision: 1, subject_id: null },
    { actor_id: hod.account, action: "fee_review.approved", revision: 2, subject_id: admin.account },
  ]);
  const steps = await feeReviewSteps(hod, person("hod"), review.id);
  assert.deepEqual(steps.map(s => [s.action, s.actor]), [["fee_review.submitted", personas.admin[0]], ["fee_review.approved", personas.hod[0]]]);
  assert.deepEqual(await feeReviewSteps(as.get("student")!, person("student"), review.id), [], "people outside the review read no steps");
});

test("the case engine keeps working on the same shared rules", async () => {
  const student = as.get("student")!, admin = as.get("admin")!;
  const id = await openCase(student, { kind: "letter", title: "Leave for a family event", body: "Two days of leave next week." });
  await assignCase(admin, { case: id, assignee: admin.account });
  await startCase(admin, id);
  await closeCase(admin, { case: id, outcome: "resolved", reason: "Leave noted." });
  const { rows } = await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, id]);
  assert.deepEqual(rows.map(r => r.action), ["case.opened", "case.assigned", "case.started", "case.closed"]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=$2)", [i, id]);
  await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id=$2", [i, id]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, id]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2", [i, id]);
});
