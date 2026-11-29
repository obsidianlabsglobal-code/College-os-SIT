// covers: LE-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { createAction, improvementActions, updateAction } from "../lib/improvement";
import { decidePlan, draftPlan, improvementPlans, linkableGoals, linkActionToPlan, planDepartments, revisePlan } from "../lib/improvement-plans";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const plans = "SELECT id FROM improvement_plan WHERE institution_id=$1 AND title LIKE 'Test plan %'";
const actions = `SELECT id FROM improvement_action WHERE institution_id=$1 AND (plan_id IN (${plans}) OR title LIKE 'Test plan action %')`;
const cleanup = async () => {
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${plans}) OR entity_id IN (${actions})
    OR entity_id IN (SELECT id FROM improvement_milestone WHERE institution_id=$1 AND action_id IN (${actions})))`, [i]);
  await owner.query(`DELETE FROM improvement_milestone WHERE institution_id=$1 AND action_id IN (${actions})`, [i]);
  await owner.query(`DELETE FROM improvement_update WHERE institution_id=$1 AND action_id IN (${actions})`, [i]);
  await owner.query(`DELETE FROM improvement_action WHERE id IN (${actions})`, [i]);
  await owner.query(`DELETE FROM improvement_plan_goal WHERE institution_id=$1 AND plan_id IN (${plans})`, [i]);
  await owner.query("DELETE FROM improvement_plan WHERE institution_id=$1 AND title LIKE 'Test plan %'", [i]);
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

test("plans are drafted by the office or a department head and approved by the principal on the revision they read", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!, faculty = as.get("faculty")!;
  const base = { purpose: "Raise first-year pass rates", starts: day(-30), ends: day(90), goals: [{ goal: "Weekly tutorials", target: "90% of first years attend" }] };

  for (const alias of ["principal", "faculty", "student"]) await rejects(() => draftPlan(as.get(alias)!, { title: "Test plan x", ...base }));
  await rejects(() => draftPlan({ ...admin, institution: fixtures.otherInstitution }, { title: "Test plan x", ...base }), /unavailable/);
  await rejects(() => draftPlan(hod, { title: "Test plan x", ...base }), /your department/);
  await rejects(() => draftPlan(hod, { title: "Test plan x", ...base, department: fixtures.otherDepartment }), /your department/);
  await rejects(() => draftPlan(admin, { title: "Test plan x", ...base, goals: [] }), /at least one goal/);
  await rejects(() => draftPlan(admin, { title: "Test plan x", ...base, starts: day(10), ends: day(5) }), /end on or after/);
  await rejects(() => draftPlan(admin, { title: "Test plan x", ...base, starts: day(-60), ends: day(-1) }), /from today/);
  assert.deepEqual((await planDepartments(hod)).map(d => d.id), [fixtures.department]);
  assert.ok((await planDepartments(admin)).some(d => d.id === fixtures.otherDepartment));
  assert.deepEqual(await planDepartments(principal), []);

  const college = await draftPlan(admin, { title: "Test plan college", ...base });
  const dept = await draftPlan(hod, { title: "Test plan department", ...base, department: fixtures.department,
    goals: [{ goal: "Lab safety", target: "Every lab inspected monthly" }, { goal: "Mentoring", target: "Each student meets a mentor twice" }] });

  // Readers: principal and office see both; the HOD their own department's; teachers and other colleges none while waiting.
  for (const alias of ["principal", "admin"]) assert.equal((await improvementPlans(as.get(alias)!)).filter(p => [college, dept].includes(p.id)).length, 2);
  assert.deepEqual((await improvementPlans(hod)).filter(p => [college, dept].includes(p.id)).map(p => p.id), [dept]);
  assert.equal((await improvementPlans(faculty)).filter(p => [college, dept].includes(p.id)).length, 0);
  assert.deepEqual(await improvementPlans({ ...principal, institution: fixtures.otherInstitution }), []);
  assert.deepEqual(await improvementPlans(as.get("student")!), []);

  // The principal opened version 1; the office revises it; deciding on version 1 is refused.
  await rejects(() => revisePlan(hod, { plan: college, revision: 1, title: "Test plan college", ...base }), /unavailable/);
  await rejects(() => revisePlan(admin, { plan: dept, revision: 1, title: "Test plan department", ...base }), /unavailable/);
  await rejects(() => revisePlan(admin, { plan: college, revision: 3, title: "Test plan college", ...base }), /changed since/);
  assert.equal(await revisePlan(admin, { plan: college, revision: 1, title: "Test plan college", ...base,
    goals: [{ goal: "Weekly tutorials", target: "95% of first years attend" }, { goal: "Early alerts", target: "Alerts within 7 days of a missed test" }] }), 2);
  await rejects(() => decidePlan(admin, { plan: college, revision: 2, decision: "approve" }), /unavailable/);
  await rejects(() => decidePlan(principal, { plan: college, revision: 1, decision: "approve" }), /changed since/);
  await rejects(() => decidePlan({ ...principal, institution: fixtures.otherInstitution }, { plan: college, revision: 2, decision: "approve" }), /unavailable/);
  await decidePlan(principal, { plan: college, revision: 2, decision: "approve" });
  await rejects(() => decidePlan(principal, { plan: college, revision: 2, decision: "return", reason: "Twice" }), /not awaiting/);
  await rejects(() => revisePlan(admin, { plan: college, revision: 2, title: "Test plan college", ...base }), /approved plan/);
  const approved = (await improvementPlans(principal)).find(p => p.id === college)!;
  assert.deepEqual([approved.state, approved.revision, approved.decided_by, approved.goals.map(g => g.target)],
    ["approved", 2, "Leela Varma", ["95% of first years attend", "Alerts within 7 days of a missed test"]]);

  // Returning needs a reason; the HOD revises and the principal approves the new version.
  await rejects(() => decidePlan(principal, { plan: dept, revision: 1, decision: "return" }), /reason/);
  await decidePlan(principal, { plan: dept, revision: 1, decision: "return", reason: "Add a target for mentoring attendance" });
  assert.equal((await improvementPlans(hod)).find(p => p.id === dept)?.state, "returned");
  assert.deepEqual(await linkableGoals(hod).then(goals => goals.filter(g => g.plan === dept)), [], "a returned plan cannot be linked");
  assert.equal(await revisePlan(hod, { plan: dept, revision: 1, title: "Test plan department", ...base, department: undefined,
    goals: [{ goal: "Lab safety", target: "Every lab inspected monthly" }, { goal: "Mentoring", target: "90% meet a mentor twice a term" }] }), 2);
  await decidePlan(principal, { plan: dept, revision: 2, decision: "approve", reason: "Targets are measurable" });
  // Once approved, an institution-wide plan is visible to the HOD and to a teacher only when they own one of its actions.
  assert.ok((await improvementPlans(hod)).some(p => p.id === college));
  assert.equal((await improvementPlans(faculty)).filter(p => p.id === college).length, 0);

  const { rows } = await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2) ORDER BY id", [i, [college, dept]]);
  assert.deepEqual(rows.map(r => `${r.action}:${r.revision}`), ["improvement_plan.submitted:1", "improvement_plan.submitted:1", "improvement_plan.revised:2",
    "improvement_plan.approved:2", "improvement_plan.returned:1", "improvement_plan.revised:2", "improvement_plan.approved:2"]);
});

test("actions link to approved plan goals at their level and each plan and goal is measured through them", async () => {
  const principal = as.get("principal")!, hod = as.get("hod")!, faculty = as.get("faculty")!, admin = as.get("admin")!;
  const all = await improvementPlans(principal);
  const college = all.find(p => p.title === "Test plan college")!, dept = all.find(p => p.title === "Test plan department")!;
  const [tutorials, alerts] = college.goals, [safety, mentoring] = dept.goals;

  // Institution actions link to institution-wide plans; department actions also to their department's plans.
  assert.ok((await linkableGoals(principal)).some(g => g.goal === tutorials.id) && !(await linkableGoals(principal)).some(g => g.goal === safety.id));
  assert.ok((await linkableGoals(hod)).some(g => g.goal === safety.id) && (await linkableGoals(hod)).some(g => g.goal === tutorials.id));
  assert.deepEqual(await linkableGoals(faculty), []);
  assert.deepEqual(await linkableGoals(admin), []);
  const action = (title: string, due: string) => ({ title: `Test plan action ${title}`, measure: "Fictional measure", due });
  await rejects(() => createAction(principal, { ...action("wrong level", day(10)), owner: hod.account, plan: dept.id, goal: safety.id }), /fits this action/);
  await rejects(() => createAction(principal, { ...action("past plan end", day(200)), owner: hod.account, plan: college.id, goal: tutorials.id }), /within the plan's period/);
  await rejects(() => createAction(principal, { ...action("mismatched goal", day(10)), owner: hod.account, plan: college.id, goal: safety.id }), /fits this action/);
  await rejects(() => createAction(principal, { ...action("half link", day(10)), owner: hod.account, plan: college.id }), /plan goal or none/);

  const onTime = await createAction(principal, { ...action("tutorial rota", day(10)), owner: hod.account, plan: college.id, goal: tutorials.id });
  const open = await createAction(principal, { ...action("alert rules", day(20)), owner: hod.account, plan: college.id, goal: alerts.id });
  const deptAction = await createAction(hod, { ...action("lab checklist", day(15)), owner: faculty.account, department: fixtures.department, plan: dept.id, goal: safety.id });
  // An overdue action and an earlier unlinked one (inserted directly so their dates can be in the past or unplanned).
  const { rows: [late] } = await owner.query<{ id: string }>(`INSERT INTO improvement_action (institution_id,title,measure,owner_id,due_on,created_by,plan_id,goal_id)
    VALUES ($1,'Test plan action overdue','Fictional measure',$2,$3,$4,$5,$6) RETURNING id`, [i, hod.account, day(-5), principal.account, college.id, tutorials.id]);
  const unlinked = await createAction(principal, { ...action("unlinked", day(30)), owner: hod.account });

  // Only the creator links an open, unlinked action, once, to a goal that fits it.
  await rejects(() => linkActionToPlan(hod, { action: unlinked, plan: college.id, goal: alerts.id }), /creator/);
  await rejects(() => linkActionToPlan(principal, { action: unlinked, plan: dept.id, goal: mentoring.id }), /fits this action/);
  await linkActionToPlan(principal, { action: unlinked, plan: college.id, goal: alerts.id });
  await rejects(() => linkActionToPlan(principal, { action: unlinked, plan: college.id, goal: tutorials.id }), /creator of an open action without a plan/);

  // Milestones: one met on time, one overdue, on the open action.
  const { rows: [met] } = await owner.query<{ id: string }>(`INSERT INTO improvement_milestone (institution_id,action_id,title,due_on,created_by,done_at,done_by)
    VALUES ($1,$2,'Test plan milestone met',$3,$4,clock_timestamp(),$5) RETURNING id`, [i, open, day(5), principal.account, hod.account]);
  await owner.query(`INSERT INTO improvement_milestone (institution_id,action_id,title,due_on,created_by) VALUES ($1,$2,'Test plan milestone late',$3,$4)`,
    [i, open, day(-2), principal.account]);
  assert.ok(met.id);
  await updateAction(hod, { action: onTime, progress: 100, note: "Rota published", close: "done" });
  await updateAction(faculty, { action: deptAction, progress: 40, note: "Checklist drafted" });

  const measured = (await improvementPlans(principal)).find(p => p.id === college.id)!;
  assert.deepEqual(measured.measures, { actions: 4, open: 3, overdue: 1, done: 1, on_time: 1, dropped: 0, milestones: 2, milestones_met: 1, milestones_on_time: 1, milestones_overdue: 1 });
  const goal = (id: string) => measured.goals.find(g => g.id === id)!.measures;
  assert.deepEqual([goal(tutorials.id).actions, goal(tutorials.id).overdue, goal(tutorials.id).on_time], [2, 1, 1]);
  assert.deepEqual([goal(alerts.id).actions, goal(alerts.id).open, goal(alerts.id).milestones_met, goal(alerts.id).milestones_overdue], [2, 2, 1, 1]);
  const deptMeasured = (await improvementPlans(hod)).find(p => p.id === dept.id)!;
  assert.deepEqual([deptMeasured.measures.actions, deptMeasured.measures.open, deptMeasured.goals.find(g => g.id === mentoring.id)!.measures.actions], [1, 1, 0]);
  // The actions show the plan and goal they deliver; the teacher now sees the department plan through the action they own.
  const shown = (await improvementActions(principal)).find(a => a.id === late.id)!;
  assert.deepEqual([shown.plan, shown.goal], ["Test plan college", "Goal 1: Weekly tutorials"]);
  assert.ok((await improvementPlans(faculty)).some(p => p.id === dept.id));
});
