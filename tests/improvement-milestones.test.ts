// covers: LE-010, LE-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { actionMeasures, addActionMilestone, completeActionMilestone, createAction, improvementActions } from "../lib/improvement";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const cleanup = async () => {
  const actions = "SELECT id FROM improvement_action WHERE institution_id=$1 AND title LIKE 'Milestone test %'";
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND entity_id::text IN (SELECT id::text FROM improvement_milestone WHERE institution_id=$1 AND action_id IN (${actions}))`, [i]);
  await owner.query(`DELETE FROM improvement_milestone WHERE institution_id=$1 AND action_id IN (${actions})`, [i]);
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND entity_id::text IN (SELECT id::text FROM improvement_action WHERE institution_id=$1 AND title LIKE 'Milestone test %')`, [i]);
  await owner.query("DELETE FROM improvement_action WHERE institution_id=$1 AND title LIKE 'Milestone test %'", [i]);
};

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await cleanup();
});
after(async () => { await cleanup(); await owner.end(); await db.end(); });

test("institutional priorities carry dated milestones that only the owner marks met; measures count on-time and overdue", async () => {
  const principal = as.get("principal")!, hod = as.get("hod")!, faculty = as.get("faculty")!, admin = as.get("admin")!;
  const id = await createAction(principal, { title: "Milestone test priority", measure: "Results within 7 days", owner: hod.account, due: day(60) });

  // Creator and owner may add; others may not. The date must lie between today and the action's due date.
  const first = await addActionMilestone(principal, { action: id, title: "Draft schedule agreed", due: day(10) });
  const second = await addActionMilestone(hod, { action: id, title: "All courses on schedule", due: day(40) });
  await rejects(() => addActionMilestone(admin, { action: id, title: "Office cannot add", due: day(10) }));
  await rejects(() => addActionMilestone(faculty, { action: id, title: "Teacher cannot add", due: day(10) }));
  await rejects(() => addActionMilestone(as.get("tenant")!, { action: id, title: "Other college", due: day(10) }));
  await rejects(() => addActionMilestone(principal, { action: id, title: "After the action", due: day(61) }), /due date/);
  await rejects(() => addActionMilestone(principal, { action: id, title: "In the past", due: day(-1) }), /due date/);
  await rejects(() => addActionMilestone(principal, { action: id, title: " ", due: day(5) }));
  // Wrong role in the same account: the principal's membership is checked for the role in scope.
  await rejects(() => addActionMilestone({ ...principal, role: "hod" }, { action: id, title: "Wrong role", due: day(5) }));

  // Only the owner marks met, once.
  await rejects(() => completeActionMilestone(principal, first));
  await rejects(() => completeActionMilestone(faculty, first));
  await completeActionMilestone(hod, first);
  await rejects(() => completeActionMilestone(hod, first));
  await owner.query("UPDATE improvement_milestone SET due_on=current_date-2 WHERE institution_id=$1 AND id=$2", [i, second]);

  const [row] = (await improvementActions(principal)).filter(a => a.id === id);
  assert.deepEqual(row.milestones.map(m => [m.title, Boolean(m.done_on), m.on_time, m.overdue]),
    [["All courses on schedule", false, false, true], ["Draft schedule agreed", true, true, false]]);
  const measures = actionMeasures([row]);
  assert.deepEqual([measures.milestones, measures.milestonesMet, measures.milestonesOnTime, measures.milestonesOverdue], [2, 1, 1, 1]);
  assert.ok(!(await improvementActions(faculty)).some(a => a.id === id), "a teacher does not see an institution action");

  // Persisted with metadata-only audit; nothing is added once the action closes.
  const { rows: audits } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id::text=ANY($2) ORDER BY id",
    [i, [first, second]]);
  assert.deepEqual(audits.map(a => a.action).sort(), ["improvement.milestone_added", "improvement.milestone_added", "improvement.milestone_done"]);
  await owner.query("UPDATE improvement_action SET state='done',closed_at=now() WHERE institution_id=$1 AND id=$2", [i, id]);
  await rejects(() => addActionMilestone(principal, { action: id, title: "Closed", due: day(5) }));
  await rejects(() => completeActionMilestone(hod, second));
});
