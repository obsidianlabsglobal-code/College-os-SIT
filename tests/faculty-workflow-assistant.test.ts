// covers: AI-018
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { assignments, publishAssignment } from "../lib/assignments";
import { addResource, savePlan } from "../lib/course-delivery";
import { saveQuestion } from "../lib/question-bank";
import { agentRun, catalogFor, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { isoDay } from "../lib/aura/catalog/format";
import type { AgentPreview } from "../lib/aura/catalog/types";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, clearRuns, fixtureModel, owner } from "./aura-catalog-support";

// AI-018 Faculty Workflow Assistant: a teacher prepares an editable assignment draft for a course section they teach,
// cited from its plan, outcomes, materials and question bank; nothing is saved until they confirm, the save re-checks
// current authority, and the saved assignment is unpublished. Fictional records only, removed in `after`.
const key = "assignment-drafting";
const i = fixtures.institution, offering = fixtures.offering, other = fixtures.otherOffering;
const tz = "Asia/Kolkata", DAY = 86_400_000;
const tag = randomUUID().slice(0, 8), elsewhere = randomUUID().slice(0, 8); // `elsewhere` marks records unrelated to the topic
const topic = `Sampling theorem ${tag}`;
const as: Record<string, Scope> = {};
const made: string[] = [], runs: string[] = [];
const ids = { linked: randomUUID(), unlinked: randomUUID() };
let resource = "", question = "", unrelated = "";
const localDay = (days: number) => isoDay(new Date(Date.now() + days * DAY), tz);
const section = (preview: AgentPreview | null | undefined, heading: string) => preview?.sections.find(item => item.heading === heading);
const count = async () => Number((await owner.query("SELECT count(*) FROM assignment WHERE institution_id=$1 AND offering_id=$2", [i, offering])).rows[0].count);
const runCount = async (scope: Scope) => Number((await owner.query("SELECT count(*) FROM aura_agent_run WHERE institution_id=$1 AND actor_id=$2", [scope.institution, scope.account])).rows[0].count);

async function clearPlan() {
  await owner.query("DELETE FROM course_plan_item WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
  await owner.query("DELETE FROM course_plan WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
}

async function prepare(scope: Scope, input: Record<string, unknown>, deps = {}) {
  const id = await runAgent(scope, key, input, deps);
  runs.push(id);
  const run = await agentRun(scope, id);
  assert.ok(run, "the owner can open the run");
  for (const part of run.preview!.sections) for (const item of part.items)
    assert.ok(item.source && (!item.href || (item.href.startsWith("/") && !item.href.includes("institution="))), "every line names its source");
  return run;
}

before(async () => {
  for (const [alias, role] of [["faculty", "faculty"], ["replacement", "faculty"], ["student", "student"], ["hod", "hod"], ["admin", "admin"], ["principal", "principal"]] as const)
    as[alias] = await actor(alias, role);
  as.tenant = await actor("tenant", "student", fixtures.otherInstitution);
  await clearRuns(Object.values(as));
  await clearPlan();
  const { faculty, hod } = as;
  await savePlan(faculty, { offering, topics: [topic, `Aliasing and filters ${tag}`] });
  resource = await addResource(faculty, { offering, title: `Sampling worksheet ${tag}` }, { filename: "sampling.txt", mime: "text/plain", bytes: Buffer.from("Fictional worksheet") });
  const add = (id: string, code: string, statement: string) => owner.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
    VALUES ($1,$2,$3,$4,$5,'approved',$6,$7,'Fictional')`, [i, id, fixtures.course, code, statement, faculty.account, hod.account]);
  await add(ids.linked, "CO85", `Apply the sampling theorem to fictional signals ${tag}`);
  await add(ids.unlinked, "CO86", `Fictional outcome on something else ${elsewhere}`);
  question = (await saveQuestion(faculty, { department: fixtures.department, topic: `Sampling ${tag}`, prompt: `Fictional: state the sampling theorem ${tag}.`, marks: 4, outcomes: [ids.linked] })).question;
  unrelated = (await saveQuestion(faculty, { department: fixtures.department, topic: `Loops ${elsewhere}`, prompt: "Fictional loop question.", marks: 2 })).question;
});

after(async () => {
  try {
    await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'", [i, offering, as.faculty.account]);
    const entities = [...made, resource, question, unrelated].filter(Boolean);
    await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, entities]);
    await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [i, entities]);
    await owner.query("DELETE FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM bank_question_outcome WHERE institution_id=$1 AND question_id=ANY($2::uuid[])", [i, [question, unrelated]]);
    await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=ANY($2::uuid[])", [i, [question, unrelated]]);
    await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [question, unrelated]]);
    await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, Object.values(ids)]);
    await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [i, resource]);
    await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [i, resource]);
    await clearPlan();
    await clearRuns(Object.values(as));
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

test("a teacher gets a cited, editable assignment draft for a section they teach, prepared without any AI model", async () => {
  const { faculty } = as;
  assert.ok(catalogFor("faculty").some(agent => agent.key === key && agent.mode === "deterministic"));
  const start = await count();
  const model = fixtureModel();
  const run = await prepare(faculty, { offering, due: `${localDay(9)}T16:30`, questions: "2" }, { model });
  assert.equal(model.requests.length, 0, "the fixture model receives no request");
  assert.deepEqual([run.state, run.mode, run.model_calls], ["awaiting_confirmation", "deterministic", 0]);
  assert.deepEqual(run.tools, ["list_taught_offerings", "read_course_plan", "list_course_outcomes", "list_course_materials", "list_question_bank", "list_course_assignments"]);
  assert.equal(await count(), start, "preparing saves no assignment");

  // It cites what it used: the next untaught plan topic, the matching outcome, the matching material and bank question.
  assert.deepEqual(section(run.preview, "Course plan topic used")!.items.map(item => [item.title, item.source]), [[`1. ${topic}`, "Course plan"]]);
  assert.deepEqual(section(run.preview, "Course materials used")!.items.map(item => item.title), [`Sampling worksheet ${tag}`]);
  const outcomes = section(run.preview, "Course outcomes")!.items;
  assert.ok(outcomes.some(item => item.title === "CO85 · linked in the draft"));
  assert.ok(outcomes.some(item => item.title === "CO86"), "unlinked approved outcomes are listed so the teacher can add them");
  assert.deepEqual(section(run.preview, "Bank questions you may use")!.items.map(item => item.title), [`Q1 · Sampling ${tag} · 4 marks`]);
  assert.match(section(run.preview, "Your authority for this draft")!.items[0].detail, /checks again that you still teach it when you save/);

  const fields = run.draft!.fields;
  assert.deepEqual([fields.offering, fields.title, fields.due, fields.marks], [offering, `${topic} assignment`, `${localDay(9)} 16:30`, "4"]);
  assert.match(String(fields.instructions), new RegExp(`Topic: ${topic}`));
  assert.match(String(fields.instructions), new RegExp(`Sampling worksheet ${tag}`));
  assert.match(String(fields.instructions), /CO85/);
  assert.equal(fields.outcomes, `CO85 · Apply the sampling theorem to fictional signals ${tag}`);
  assert.match(String(fields.questions), /^Q1 · Sampling /);
  assert.ok(!JSON.stringify(run.draft).includes(unrelated) && !String(fields.questions).includes("loop"), "unrelated questions are not suggested");
  assert.ok(run.draft!.fixed?.offering, "the section is shown by name and cannot be edited");
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(String(fields.questions) + String(fields.outcomes)), "no record IDs in what the teacher edits");

  // A typed topic outside the plan is used as typed and the plan section says so; a section without a topic gets no draft.
  const typed = await prepare(faculty, { offering, topic: `Fictional circuit layout ${elsewhere}`, questions: "0" });
  assert.equal(section(typed.preview, "Course plan topic used")!.items.length, 0);
  assert.match(section(typed.preview, "Course plan topic used")!.empty!, /not in this section's course plan/);
  assert.equal(typed.draft!.fields.questions, "");
  assert.equal(typed.draft!.fields.marks, "10");
  assert.ok(!typed.tools.includes("list_question_bank"), "no bank read when no questions are asked for");
  await decideAgentRun(faculty, typed.id, "cancelled");
  assert.equal(await count(), start, "a discarded draft saves nothing");
});

test("confirming saves the edited draft once, unpublished, through the assignment service and audits it", async () => {
  const { faculty, student } = as;
  const start = await count();
  const run = await prepare(faculty, { offering, due: `${localDay(9)}T16:30`, questions: "1" });
  const refuse = async (edits: Record<string, string>, message: RegExp) => {
    await assert.rejects(() => decideAgentRun(faculty, run.id, "confirmed", edits), message);
    assert.equal((await agentRun(faculty, run.id))!.state, "awaiting_confirmation", "a refused save leaves the draft waiting");
  };
  await refuse({ marks: "0" }, /maximum marks/);
  await refuse({ due: "next week" }, /due date and time/);
  await refuse({ due: `${localDay(-2)} 10:00` }, /future/);
  await refuse({ outcomes: "CO77" }, /not an approved outcome/);
  await refuse({ questions: "Q9 · invented" }, /not one of the suggested questions/);
  await refuse({ title: " " }, /Enter a title/);
  await assert.rejects(() => decideAgentRun(faculty, run.id, "confirmed", { offering: other }), /draft's own fields/);
  assert.equal(await count(), start, "nothing saved by any refused edit");

  const saved = await decideAgentRun(faculty, run.id, "confirmed", { title: `Edited sampling task ${tag}`, marks: "15", due: `${localDay(10)} 09:45`,
    instructions: `Fictional edited instructions ${tag}.`, outcomes: "CO85\nco86" });
  assert.ok(saved);
  made.push(saved.entity);
  assert.equal(saved.href, `/assignments/${saved.entity}`);
  assert.match(saved.message, /Unpublished assignment saved/);
  assert.equal(await count(), start + 1);
  const { rows: [row] } = await owner.query(`SELECT title,max_marks,published_at,description,to_char(deadline AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI') AS due
    FROM assignment WHERE institution_id=$1 AND id=$2`, [i, saved.entity]);
  assert.deepEqual([row.title, row.max_marks, row.published_at, row.due], [`Edited sampling task ${tag}`, 15, null, `${localDay(10)} 09:45`]);
  assert.match(row.description, new RegExp(`^Fictional edited instructions ${tag}\\.\\n\\nQuestions\\n\\n1\\. Fictional: state the sampling theorem ${tag}\\. \\(4 marks · bank: Sampling ${tag} v1\\)$`));
  const tagged = await owner.query("SELECT course_outcome_id FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=$2 ORDER BY course_outcome_id", [i, saved.entity]);
  assert.deepEqual(tagged.rows.map(item => item.course_outcome_id).sort(), Object.values(ids).sort(), "the edited outcome list is linked");

  assert.equal((await assignments(student, saved.entity)).length, 0, "students cannot see the unpublished draft");
  assert.equal((await assignments(faculty, saved.entity))[0].published_at, null);
  const audits = await owner.query("SELECT entity_id,action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]) ORDER BY id",
    [i, [saved.entity, run.id]]);
  const actions = audits.rows.map(item => `${item.entity_id === saved.entity ? "assignment" : "run"}:${item.action}:${item.actor_id === faculty.account}`);
  for (const expected of ["run:aura.agent_draft_prepared:true", "assignment:assignment.created:true", "run:aura.agent_draft_confirmed:true"])
    assert.ok(actions.includes(expected), expected);
  assert.ok(!actions.some(item => item.includes("assignment.published")), "AURA does not publish");

  const replay = await decideAgentRun(faculty, run.id, "confirmed");
  assert.equal(replay!.entity, saved.entity, "confirming twice saves once");
  assert.equal(await count(), start + 1);

  // Publishing stays with the teacher, on the normal assignment service.
  await publishAssignment(faculty, saved.entity);
  assert.equal((await assignments(student, saved.entity)).length, 1);
});

test("a teacher removed from the section between preparing and confirming is refused and nothing is saved", async () => {
  const { faculty } = as;
  const start = await count();
  const run = await prepare(faculty, { offering, questions: "0" });
  await owner.query("UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty' AND ended_at IS NULL",
    [i, offering, faculty.account]);
  try {
    await assert.rejects(() => decideAgentRun(faculty, run.id, "confirmed"), /no longer teach this course section/);
    assert.equal(await count(), start, "nothing saved after authority was lost");
    assert.equal((await agentRun(faculty, run.id))!.state, "awaiting_confirmation");
    await assert.rejects(() => runAgent(faculty, key, { offering }), /currently teach/, "a new draft for that section is refused too");
  } finally {
    await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'", [i, offering, faculty.account]);
  }
  // With authority restored the same draft saves, so the refusal came from the authority check alone.
  const saved = await decideAgentRun(faculty, run.id, "confirmed");
  made.push(saved!.entity);
  assert.equal(await count(), start + 1);
});

test("sections the teacher does not teach, other roles and other institutions are refused and leave no run", async () => {
  const { faculty, replacement, student, hod, admin, principal, tenant } = as;
  assert.ok(!["student", "hod", "admin", "principal"].some(role => catalogFor(role as Scope["role"]).some(agent => agent.key === key)), "only faculty see the assistant");
  const before = await Promise.all([student, hod, admin, principal, tenant, replacement].map(runCount));
  for (const scope of [student, hod, admin, principal, tenant, { ...tenant, role: "faculty" as const }, { ...faculty, institution: fixtures.otherInstitution }])
    await assert.rejects(() => runAgent(scope, key, { offering }), /unavailable/);
  await assert.rejects(() => runAgent(faculty, key, { offering: other }), /currently teach/);
  await assert.rejects(() => runAgent(replacement, key, { offering }), /currently teach/);
  await assert.rejects(() => runAgent(faculty, key, { offering, due: `${localDay(-1)}T10:00` }), /future/);
  await assert.rejects(() => runAgent(faculty, key, { offering, questions: "50" }));
  assert.deepEqual(await Promise.all([student, hod, admin, principal, tenant, replacement].map(runCount)), before, "refusals leave no run");

  // Another teacher cannot open or confirm this teacher's draft.
  const run = await prepare(faculty, { offering, questions: "0" });
  assert.equal(await agentRun(replacement, run.id), null);
  await assert.rejects(() => decideAgentRun(replacement, run.id, "confirmed"), /unavailable/);
  await assert.rejects(() => decideAgentRun({ ...faculty, institution: fixtures.otherInstitution }, run.id, "confirmed"), /unavailable/);
  await decideAgentRun(faculty, run.id, "cancelled");
});
