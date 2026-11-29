// covers: DH-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { correctiveActions, correctiveOwners, offeringAttainment, raiseCorrectiveAction } from "../lib/outcomes";
import { improvementActions, updateAction } from "../lib/improvement";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const ids = { weak: randomUUID(), strong: randomUUID(), coWeak: randomUUID(), coStrong: randomUUID() };
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const faculty = as.get("faculty")!.account, hod = as.get("hod")!.account, student = as.get("student")!.account;
  // CO81 is assessed by a 3/10 result (level 0, needs support); CO82 by an 8/10 result (level 3).
  for (const [co, code] of [[ids.coWeak, "CO81"], [ids.coStrong, "CO82"]] as const)
    await owner.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
      VALUES ($1,$2,$3,$4,'Fictional outcome','approved',$5,$6,'Fictional')`, [i, co, fixtures.course, code, faculty, hod]);
  for (const [id, co, marks] of [[ids.weak, ids.coWeak, 3], [ids.strong, ids.coStrong, 8]] as const) {
    await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$2,$3,$4,'Fictional',now()-interval '2 days',10,now()-interval '5 days')`, [i, id, fixtures.offering, `Corrective check ${id.slice(0, 6)}`]);
    const { rows: [s] } = await owner.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
      VALUES ($1,$2,$3,'Fictional',now()-interval '3 days',gen_random_uuid()) RETURNING id`, [i, id, student]);
    await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,$3,'Fictional',now())", [i, s.id, marks]);
    await owner.query("INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4)", [i, id, co, faculty]);
  }
});

after(async () => {
  const actions = (await owner.query("SELECT action_id FROM outcome_corrective_action WHERE institution_id=$1 AND course_outcome_id=ANY($2)", [i, [ids.coWeak, ids.coStrong]])).rows.map(r => r.action_id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [i, actions]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, actions]);
  await owner.query("DELETE FROM outcome_corrective_action WHERE institution_id=$1 AND action_id=ANY($2::uuid[])", [i, actions]);
  await owner.query("DELETE FROM improvement_update WHERE institution_id=$1 AND action_id=ANY($2::uuid[])", [i, actions]);
  await owner.query("DELETE FROM improvement_action WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, actions]);
  const assignments = [ids.weak, ids.strong];
  await owner.query("DELETE FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=ANY($2)", [i, assignments]);
  await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=ANY($2))", [i, assignments]);
  await owner.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=ANY($2)", [i, assignments]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, assignments]);
  await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2)", [i, assignments]);
  await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.coWeak, ids.coStrong]]);
  await Promise.all([db.end(), owner.end()]);
});

test("the HOD raises a corrective action on an outcome that needs support; the owner closes it through the improvement flow", async () => {
  const hod = as.get("hod")!, faculty = as.get("faculty")!;
  const levels = Object.fromEntries((await offeringAttainment(hod, fixtures.offering))!.map(r => [r.outcome_id, r.level]));
  assert.deepEqual([levels[ids.coWeak], levels[ids.coStrong]], [0, 3]);
  assert.ok((await correctiveOwners(hod, fixtures.offering)).some(o => o.id === faculty.account), "the course teacher can own it");
  const input = { offering: fixtures.offering, outcome: ids.coWeak, title: "Extra tutorial on loops", measure: "CO81 at level 2 in the next test", owner: faculty.account, due: ist(14) };

  // Denials: other roles, an HOD role without the post, another college, an outcome on target, a past date, an owner not teaching the course.
  for (const who of [faculty, as.get("principal")!, as.get("admin")!, as.get("student")!, { ...faculty, role: "hod" as const }, { ...hod, institution: fixtures.otherInstitution }])
    await rejects(() => raiseCorrectiveAction(who, input));
  await rejects(() => raiseCorrectiveAction(hod, { ...input, outcome: ids.coStrong }), /meets the attainment target/);
  await rejects(() => raiseCorrectiveAction(hod, { ...input, outcome: randomUUID() }), /attainment evidence/);
  await rejects(() => raiseCorrectiveAction(hod, { ...input, offering: fixtures.otherOffering }), /attainment evidence/);
  await rejects(() => raiseCorrectiveAction(hod, { ...input, due: ist(-1) }), /due date/);
  await rejects(() => raiseCorrectiveAction(hod, { ...input, owner: as.get("replacement")!.account }), /teacher of this course/);
  await rejects(() => raiseCorrectiveAction(hod, { ...input, owner: as.get("student")!.account }), /teacher of this course/);
  assert.deepEqual(await correctiveActions(hod, fixtures.offering), [], "refusals write nothing");

  const action = await raiseCorrectiveAction(hod, input);
  const [row] = (await correctiveActions(hod, fixtures.offering))!;
  assert.deepEqual([row.id, row.code, row.owner, row.state, row.level_raised, row.percent_raised], [action, "CO81", "Riya Rao", "open", 0, 0]);
  assert.equal((await correctiveActions(faculty, fixtures.offering))![0].id, action, "the course teacher sees it");
  assert.equal((await correctiveActions(as.get("principal")!, fixtures.offering))![0].id, action, "the principal sees it");
  for (const who of [as.get("replacement")!, as.get("student")!, as.get("admin")!, { ...hod, institution: fixtures.otherInstitution }])
    assert.equal(await correctiveActions(who, fixtures.offering), null);
  const { rows: [event] } = await owner.query("SELECT actor_id,action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, action]);
  assert.deepEqual([event.actor_id, event.action, event.subject_id], [hod.account, "improvement.created", faculty.account]);

  // It is an ordinary department improvement action: the owner reports progress and closes it.
  assert.ok((await improvementActions(faculty)).some(a => a.id === action && a.department));
  await updateAction(faculty, { action, progress: 50, note: "First tutorial held" });
  await updateAction(faculty, { action, progress: 100, note: "Retest done", close: "done" });
  assert.equal((await correctiveActions(hod, fixtures.offering))![0].state, "done");
});
