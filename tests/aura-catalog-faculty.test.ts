// covers: AGFT-001, AGFT-002, AGFT-003, AGFT-004, AGFT-005, AGFT-006, AGFT-007, AGFT-008, AGFT-009, AGFT-010, AGFT-011, AGFT-012, FC-029
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { assignments, createAssignment, submissions, submitAssignment, updateGrade } from "../lib/assignments";
import { addResource, coursePlan, savePlan } from "../lib/course-delivery";
import { evaluationTotals, assignmentProgress } from "../lib/faculty";
import { classRoster } from "../lib/class-roster";
import { notices } from "../lib/connected";
import { scheduleMeeting } from "../lib/meetings";
import { addMentoringRecord, assignMentor, mentorships } from "../lib/mentoring";
import { saveQuestion } from "../lib/question-bank";
import { changeQuiz } from "../lib/quizzes";
import { rubric, scoreByRubric, setRubric } from "../lib/rubrics";
import { addMilestone, createTeam, submitEvidence } from "../lib/teams";
import { agentRun, catalogFor, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { isoDay } from "../lib/aura/catalog/format";
import type { AgentPreview } from "../lib/aura/catalog/types";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertWrittenFromSources, clearRuns, fixtureModel, owner, withTestModel } from "./aura-catalog-support";

// Fictional records only. Each test inserts what it needs and removes it in `finally`.
const i = fixtures.institution, offering = fixtures.offering, other = fixtures.otherOffering;
const tz = "Asia/Kolkata", DAY = 86_400_000;
const as: Record<string, Scope> = {};
const localDay = (offsetDays: number) => isoDay(new Date(Date.now() + offsetDays * DAY), tz);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const text = (preview: AgentPreview | null | undefined) => JSON.stringify(preview ?? {});
const section = (preview: AgentPreview | null | undefined, heading: string) => preview?.sections.find(item => item.heading.startsWith(heading));

before(async () => {
  for (const [alias, role] of [["faculty", "faculty"], ["replacement", "faculty"], ["student", "student"], ["outsider", "student"], ["hod", "hod"], ["admin", "admin"]] as const)
    as[alias] = await actor(alias, role);
  as.tenant = await actor("tenant", "student", fixtures.otherInstitution);
});
after(async () => { await Promise.all([owner.end(), db.end()]); });

async function purge(entities: string[]) {
  const ids = entities.filter(Boolean);
  if (!ids.length) return;
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, ids]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [i, ids]);
}
async function room(name: string) {
  const id = randomUUID();
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block')", [i, id, name]);
  return id;
}
// A class session from `start` to `end`, given either as SQL interval offsets from now or as institutional wall times.
async function session(spec: { offering: string; faculty: string; room: string; from: string; to: string; state: string; wall?: boolean }) {
  const id = randomUUID();
  const range = spec.wall ? "tstzrange($6::timestamp AT TIME ZONE 'Asia/Kolkata',$7::timestamp AT TIME ZONE 'Asia/Kolkata')" : "tstzrange(now()+$6::interval,now()+$7::interval)";
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,${range},$8,$4,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$3`,
  [i, id, spec.offering, spec.faculty, spec.room, spec.from, spec.to, spec.state]);
  return id;
}
async function dropSessions(ids: string[], rooms: string[]) {
  await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [i, ids]);
  await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [i, ids]);
  await owner.query("DELETE FROM class_delivery WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [i, ids]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, ids]);
  await purge(ids);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, rooms]);
}
async function dropAssignments(ids: string[]) {
  const { rows } = await owner.query<{ id: string }>("SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=ANY($2::uuid[])", [i, ids]);
  const subs = rows.map(row => row.id);
  await owner.query("DELETE FROM criterion_score WHERE institution_id=$1 AND submission_id=ANY($2::uuid[])", [i, subs]);
  await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id=ANY($2::uuid[])", [i, subs]);
  await owner.query("DELETE FROM attachment WHERE institution_id=$1 AND (submission_id=ANY($2::uuid[]) OR assignment_id=ANY($3::uuid[]))", [i, subs, ids]);
  await owner.query("DELETE FROM submission WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, subs]);
  await owner.query("DELETE FROM rubric_criterion WHERE institution_id=$1 AND assignment_id=ANY($2::uuid[])", [i, ids]);
  await purge([...ids, ...subs]);
  await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, ids]);
}
async function assignment(spec: { offering: string; title: string; deadline: string; published: boolean; marks?: number }) {
  const id = randomUUID();
  await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,$4,'Fictional assignment for an AURA agent test',now()+$5::interval,$6,CASE WHEN $7 THEN now()-interval '3 days' END)`,
  [i, id, spec.offering, spec.title, spec.deadline, spec.marks ?? 10, spec.published]);
  return id;
}

// Wrong role, another workspace and an outsider all get the same refusal and leave no run behind.
async function denials(key: string, input: Record<string, unknown>) {
  assert.ok(catalogFor("faculty").some(agent => agent.key === key));
  assert.ok(!catalogFor("student").some(agent => agent.key === key) && !catalogFor("hod").some(agent => agent.key === key));
  for (const scope of [as.student, as.hod, as.tenant, { ...as.tenant, role: "faculty" as const }, { ...as.faculty, institution: fixtures.otherInstitution }])
    await assert.rejects(() => runAgent(scope, key, input), /unavailable/);
}
async function prepared(scope: Scope, key: string, input: Record<string, unknown>, deps = {}) {
  const run = await agentRun(scope, await runAgent(scope, key, input, deps));
  assert.ok(run, "the owner can open the run");
  for (const part of run.preview!.sections) for (const item of part.items) assert.ok(item.source && (!item.href || (item.href.startsWith("/") && !item.href.includes("institution="))), key);
  return run;
}

test("teaching preparation outlines the next classes and saves edited plan topics only on confirmation", async () => {
  const { faculty, replacement } = as;
  await clearRuns([faculty, replacement]);
  const clearPlan = async () => {
    await owner.query("DELETE FROM course_plan_item WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
    await owner.query("DELETE FROM course_plan WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
  };
  const rooms = [await room("AURA prep room"), await room("AURA other room")];
  const sessions: string[] = [], made: string[] = [];
  let resource = "";
  try {
    await clearPlan();
    sessions.push(await session({ offering, faculty: faculty.account, room: rooms[0], from: "1 day", to: "1 day 1 hour", state: "published" }));
    sessions.push(await session({ offering, faculty: faculty.account, room: rooms[0], from: "2 days", to: "2 days 1 hour", state: "published" }));
    sessions.push(await session({ offering: other, faculty: replacement.account, room: rooms[1], from: "1 day", to: "1 day 1 hour", state: "published" }));
    await savePlan(faculty, { offering, topics: ["Loops and iteration", "Functions"] });
    resource = await addResource(faculty, { offering, title: "AURA loops worksheet" }, { filename: "loops.txt", mime: "text/plain", bytes: Buffer.from("Fictional worksheet") });
    made.push(await createAssignment(faculty, { offering, title: "AURA loops practice", description: "Fictional loops practice", deadline: `${localDay(5)}T17:00`, marks: 10, file: null }));

    await denials("teaching-preparation", { offering });
    await assert.rejects(() => runAgent(replacement, "teaching-preparation", { offering }), /currently teach/);
    await assert.rejects(() => runAgent(faculty, "teaching-preparation", { offering: other }), /currently teach/);
    await assert.rejects(() => runAgent(faculty, "teaching-preparation", { offering, classes: "50" }));

    const run = await prepared(faculty, "teaching-preparation", { offering, classes: "5" });
    assert.equal(run.state, "awaiting_confirmation");
    assert.deepEqual(run.tools, ["list_taught_offerings", "list_upcoming_classes", "list_upcoming_classes", "read_course_plan", "list_course_materials", "list_course_assignments"]);
    assert.equal(run.model_calls, 0);
    assert.equal(run.mode, "model_unavailable");
    assert.match(run.preview!.needsModel!, /approved AI model/);
    const outline = section(run.preview, "Lesson outline")!.items;
    assert.equal(outline.length, 2, "only this teacher's classes in this course");
    assert.match(outline[0].detail, /Topic: Loops and iteration · Use: AURA loops worksheet/);
    assert.match(outline[1].detail, /Topic: Functions/);
    assert.ok(section(run.preview, "Assessments to prepare for")!.items.some(item => item.title === "AURA loops practice"));
    assert.equal(run.draft?.fields.topics, "Loops and iteration\nFunctions");

    const before = await coursePlan(faculty, offering);
    const cancelled = await runAgent(faculty, "teaching-preparation", { offering });
    assert.equal(await decideAgentRun(faculty, cancelled, "cancelled"), null);
    assert.deepEqual((await coursePlan(faculty, offering))!.items.map(item => item.topic), before!.items.map(item => item.topic), "cancel saves nothing");

    await decideAgentRun(faculty, run.id, "confirmed", { topics: "Loops and iteration\nFunctions\nRecursion" });
    const saved = (await agentRun(faculty, run.id))!;
    assert.equal(saved.state, "confirmed");
    assert.equal(saved.result_href, `/courses/${offering}`);
    const plan = await coursePlan(faculty, offering);
    assert.deepEqual([plan!.state, plan!.items.map(item => item.topic)], ["draft", ["Loops and iteration", "Functions", "Recursion"]]);
    assert.equal(Number((await owner.query("SELECT count(*) FROM course_plan WHERE institution_id=$1 AND offering_id=$2", [i, offering])).rows[0].count), 1);

    // With an approved model the narrative is generated from the course records only.
    const model = fixtureModel();
    const generated = await prepared(faculty, "teaching-preparation", { offering }, { model });
    assert.equal(generated.model_calls, 1);
    assert.equal(generated.mode, "model");
    assert.match(generated.preview!.generated!.text, /^Fixture summary of/);
    assert.equal(generated.preview!.needsModel, undefined);
    assert.equal(model.requests.length, 1);
    assert.ok(model.requests[0].materials.every(item => /^(topic|material|assessment)-/.test(item.id)));
    assert.ok(!JSON.stringify(model.requests).includes("Asha Sen"), "no student appears in model materials");
    // The deployment's own switch (environment only) selects the model: here the deterministic test model.
    assertWrittenFromSources(await withTestModel(() => prepared(faculty, "teaching-preparation", { offering })));
    const stray = await prepared(faculty, "teaching-preparation", { offering }, { model: fixtureModel(() => ({ text: "Invented.", citations: ["unknown-source"] })) });
    assert.equal(stray.preview!.generated, undefined, "a passage citing an unknown source is not shown");
    assert.ok(stray.preview!.needsModel);
  } finally {
    await clearPlan();
    if (resource) {
      await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [i, resource]);
      await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [i, resource]);
      await purge([resource]);
    }
    await dropAssignments(made);
    await dropSessions(sessions, rooms);
    await purge([offering]);
  }
});

test("assessment creation selects bank questions and saves one unpublished assignment on confirmation", async () => {
  const { faculty, replacement, student } = as;
  await clearRuns([faculty, replacement]);
  const questions: string[] = [], made: string[] = [];
  const topic = `AURA fictional loops ${randomUUID().slice(0, 6)}`;
  try {
    for (const [prompt, marks] of [["Write a loop that sums 1 to 10.", 2], ["Explain loop invariants with an example.", 5], ["Design a nested loop for a fictional seating chart.", 10]] as const)
      questions.push((await saveQuestion(faculty, { department: fixtures.department, topic, prompt, marks })).question);
    const hidden = randomUUID();
    await owner.query("INSERT INTO bank_question (institution_id,id,owner_id,department_id,topic,visibility) VALUES ($1,$2,$3,$4,$5,'private')", [i, hidden, replacement.account, fixtures.department, topic]);
    await owner.query("INSERT INTO bank_question_version (institution_id,question_id,version,prompt,marks) VALUES ($1,$2,1,'Private question of another teacher',3)", [i, hidden]);
    questions.push(hidden);

    await denials("assessment-creation", { offering });
    await assert.rejects(() => runAgent(faculty, "assessment-creation", { offering: other, topic }), /currently teach/);
    const run = await prepared(faculty, "assessment-creation", { offering, topic, count: "2", title: "AURA loops quiz", deadline: localDay(6) });
    assert.deepEqual(run.tools, ["list_taught_offerings", "list_question_bank"]);
    assert.equal(run.model_calls, 0);
    assert.deepEqual(section(run.preview, "Selected questions")!.items.map(item => item.title), [`1. ${topic} · 2 marks · difficulty not set`, `2. ${topic} · 5 marks · difficulty not set`]);
    assert.ok(!text(run.preview).includes("Private question of another teacher"), "another teacher's private question stays private");
    assert.match(run.preview!.needsModel!, /new questions/);
    assert.equal(run.draft?.fields.deadline, `${localDay(6)} 17:00`);
    const lines = String(run.draft!.fields.questions).split("\n");
    assert.equal(lines.length, 2);

    const count = async () => Number((await owner.query("SELECT count(*) FROM assignment WHERE institution_id=$1 AND offering_id=$2", [i, offering])).rows[0].count);
    const start = await count();
    const cancelled = await runAgent(faculty, "assessment-creation", { offering, topic });
    await decideAgentRun(faculty, cancelled, "cancelled");
    assert.equal(await count(), start, "nothing saved before confirmation or on cancel");

    const saved = await decideAgentRun(faculty, run.id, "confirmed", { questions: lines[1] });
    made.push(saved!.entity);
    assert.equal(await count(), start + 1);
    const { rows: [row] } = await owner.query("SELECT title,max_marks,published_at,description FROM assignment WHERE id=$1", [saved!.entity]);
    assert.deepEqual([row.title, row.max_marks, row.published_at], ["AURA loops quiz", 5, null], "unpublished, with the kept question's marks");
    assert.match(row.description, /loop invariants/);
    assert.equal(saved!.href, `/assignments/${saved!.entity}`);
    assert.equal((await assignments(student, saved!.entity)).length, 0, "students cannot see the draft");

    const model = fixtureModel();
    const generated = await prepared(faculty, "assessment-creation", { offering, topic }, { model });
    assert.equal(generated.model_calls, 1);
    assert.ok(generated.preview!.generated);
    assert.ok(model.requests[0].materials.every(item => item.id.startsWith("question-") && !item.text.includes("Private question")));
    assertWrittenFromSources(await withTestModel(() => prepared(faculty, "assessment-creation", { offering, topic })));
    const stray = await prepared(faculty, "assessment-creation", { offering, topic }, { model: fixtureModel(() => ({ text: "Invented question.", citations: ["question-unknown"] })) });
    assert.equal(stray.preview!.generated, undefined, "a passage citing an unknown source is not shown");
    assert.equal(stray.model_calls, 1);
  } finally {
    await dropAssignments(made);
    await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=ANY($2::uuid[])", [i, questions]);
    await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, questions]);
    await purge(questions);
  }
});

async function markedSubmission() {
  const { faculty, student } = as;
  const work = await assignment({ offering, title: "AURA rubric lab", deadline: "3 days", published: true });
  await setRubric(faculty, { assignment: work, criteria: [{ name: "Correctness", points: 6, descriptor: "All fictional tests pass" }, { name: "Explanation", points: 4, descriptor: "Explains each step clearly" }] });
  const submission = await submitAssignment(student, work, randomUUID(), "My fictional loop solution with a short explanation.", null);
  const [correctness, explanation] = await rubric(faculty, work);
  await scoreByRubric(faculty, { assignment: work, submission, expected: 0, expectedDraft: false, feedback: "Initial feedback",
    scores: [{ criterion: correctness.id, points: 6, comment: "Clear tests." }, { criterion: explanation.id, points: 2, comment: "" }] });
  // Another section's work, which this teacher must never reach.
  const elsewhere = await assignment({ offering: other, title: "AURA other section lab", deadline: "3 days", published: true });
  const foreign = randomUUID();
  await owner.query("INSERT INTO submission (institution_id,id,assignment_id,student_id,request_id,body,submitted_at) VALUES ($1,$2,$3,$4,$5,'Other student work',now())",
    [i, foreign, elsewhere, as.outsider.account, randomUUID()]);
  return { work, submission, elsewhere, foreign };
}

test("rubric assistant lays out the scoring sheet without saving marks; generated reading uses only the work and rubric", async () => {
  const { faculty, replacement } = as;
  await clearRuns([faculty, replacement]);
  let ids: Awaited<ReturnType<typeof markedSubmission>> | null = null;
  try {
    ids = await markedSubmission();
    const value = `${ids.work}.${ids.submission}`;
    await denials("rubric-assistant", { submission: value });
    await assert.rejects(() => runAgent(replacement, "rubric-assistant", { submission: value }), /currently teach/);
    await assert.rejects(() => runAgent(faculty, "rubric-assistant", { submission: `${ids!.elsewhere}.${ids!.foreign}` }), /currently teach/);
    await assert.rejects(() => runAgent(faculty, "rubric-assistant", { submission: `${ids!.work}.${ids!.foreign}` }), /currently teach/);
    const grades = async () => Number((await owner.query("SELECT count(*) FROM grade WHERE institution_id=$1 AND submission_id=$2", [i, ids!.submission])).rows[0].count);
    const before = await grades();
    const run = await prepared(faculty, "rubric-assistant", { submission: value });
    assert.equal(run.state, "answered", "never a draft grade");
    assert.deepEqual(run.tools, ["read_assignment", "read_submission", "list_rubric", "read_rubric_scores"]);
    assert.deepEqual(section(run.preview, "Rubric criteria")!.items.map(item => item.title), ["1. Correctness · out of 6", "2. Explanation · out of 4"]);
    assert.deepEqual(section(run.preview, "Scoring sheet")!.items.map(item => item.title), ["Correctness: 6 of 6", "Explanation: 2 of 4"]);
    assert.equal(run.model_calls, 0);
    assert.match(run.preview!.needsModel!, /marks are always entered by you/);
    assert.equal(await grades(), before);

    const model = fixtureModel();
    const generated = await prepared(faculty, "rubric-assistant", { submission: value }, { model });
    assert.equal(generated.model_calls, 1);
    assert.ok(generated.preview!.generated);
    const sent = JSON.stringify(model.requests[0].materials);
    assert.ok(sent.includes("My fictional loop solution") && !sent.includes("Asha Sen") && !sent.includes("Other student work"));
    assert.deepEqual(model.requests[0].materials.map(item => item.id.replace(/-.*/, "")), ["assignment", "criterion", "criterion", "submission"]);
    assertWrittenFromSources(await withTestModel(() => prepared(faculty, "rubric-assistant", { submission: value })));
    assert.equal(await grades(), before, "a written review never saves a grade");
    const stray = await prepared(faculty, "rubric-assistant", { submission: value }, { model: fixtureModel(() => ({ text: "Looks fine.", citations: ["other-submission"] })) });
    assert.equal(stray.preview!.generated, undefined, "a passage citing an unknown source is not shown");
    assert.equal(await grades(), before);
  } finally {
    if (ids) await dropAssignments([ids.work, ids.elsewhere]);
  }
});

test("feedback drafting turns entered scores into feedback saved only as the unpublished grade draft", async () => {
  const { faculty, replacement, student } = as;
  await clearRuns([faculty, replacement]);
  let ids: Awaited<ReturnType<typeof markedSubmission>> | null = null;
  try {
    ids = await markedSubmission();
    const value = `${ids.work}.${ids.submission}`;
    await denials("feedback-drafting", { submission: value });
    await assert.rejects(() => runAgent(replacement, "feedback-drafting", { submission: value }), /currently teach/);
    await assert.rejects(() => runAgent(faculty, "feedback-drafting", { submission: `${ids!.elsewhere}.${ids!.foreign}` }), /currently teach/);
    const grades = async () => (await owner.query("SELECT revision,feedback,published_at,superseded_at FROM grade WHERE institution_id=$1 AND submission_id=$2 ORDER BY revision", [i, ids!.submission])).rows;

    const run = await prepared(faculty, "feedback-drafting", { submission: value });
    assert.equal(run.state, "awaiting_confirmation");
    assert.deepEqual(run.tools, ["read_assignment", "read_submission", "list_rubric", "read_rubric_scores"]);
    const feedback = String(run.draft!.fields.feedback);
    assert.match(feedback, /^Total: 8 out of 10\./);
    assert.match(feedback, /Correctness \(6 of 6\): Meets this criterion fully\. Clear tests\./);
    assert.match(feedback, /Explanation \(2 of 4\): Partly meets this criterion\. To reach full marks: Explains each step clearly/);
    assert.equal(run.draft!.fields.revision, 1);
    assert.equal((await grades()).length, 1, "nothing saved before confirmation");

    const cancelled = await runAgent(faculty, "feedback-drafting", { submission: value });
    await decideAgentRun(faculty, cancelled, "cancelled");
    assert.equal((await grades()).length, 1);

    await decideAgentRun(faculty, run.id, "confirmed", { feedback: `${feedback}\nWell done on the tests.` });
    const rows = await grades();
    assert.equal(rows.length, 2, "exactly one new grade revision");
    assert.ok(rows[0].superseded_at);
    assert.deepEqual([rows[1].revision, rows[1].published_at], [2, null], "the new revision is an unpublished draft");
    assert.match(rows[1].feedback, /Well done on the tests\.$/);
    const scores = (await owner.query("SELECT points FROM criterion_score WHERE institution_id=$1 AND submission_id=$2 AND revision=2 ORDER BY points", [i, ids.submission])).rows;
    assert.deepEqual(scores.map(row => row.points), [2, 6], "the same scores stay with the draft");
    const own = (await submissions(student, ids.work))[0];
    assert.equal(own.published, null, "the student sees nothing until the teacher publishes");
    // A stale draft is refused by the grading service and nothing more is saved.
    const stale = await runAgent(faculty, "feedback-drafting", { submission: value });
    await updateGrade(faculty, { assignment: ids.work, submission: ids.submission, expected: 2, expectedDraft: true, publish: true });
    await assert.rejects(() => decideAgentRun(faculty, stale, "confirmed"), /changed/);
    assert.equal((await grades()).length, 2);
    // Once published, the agent only offers text to copy into a correction.
    const published = await prepared(faculty, "feedback-drafting", { submission: value });
    assert.equal(published.state, "answered");
    assert.ok(section(published.preview, "Feedback you can copy"));
  } finally {
    if (ids) await dropAssignments([ids.work, ids.elsewhere]);
  }
});

test("classroom understanding reports question, outcome and attendance evidence as counts for taught courses only", async () => {
  const { faculty, replacement, student, outsider } = as;
  await clearRuns([faculty, replacement]);
  const rooms = [await room("AURA understanding room")];
  const sessions: string[] = [];
  let quiz = "";
  const foreignQuiz = randomUUID();
  try {
    quiz = await changeQuiz(faculty, { operation: "create", offering, title: "AURA signals check", questions: [
      { prompt: "Fictional Nyquist question", options: ["4 kHz", "8 kHz"], answer: 1, explanation: "Twice the highest frequency." },
      { prompt: "Fictional unit question", options: ["Henry", "Farad"], answer: 0, explanation: "The henry." }] });
    await changeQuiz(faculty, { operation: "publish", quiz });
    await changeQuiz(student, { operation: "attempt", quiz, answers: [0, 0] });
    await changeQuiz(student, { operation: "attempt", quiz, answers: [1, 0] });
    await owner.query("INSERT INTO practice_quiz (institution_id,id,offering_id,author_id,title,published_at) VALUES ($1,$2,$3,$4,'AURA other section quiz',now())", [i, foreignQuiz, other, replacement.account]);
    await owner.query("INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation) VALUES ($1,$2,1,'Other question',ARRAY['a','b'],0,'x')", [i, foreignQuiz]);
    await owner.query("INSERT INTO quiz_attempt (institution_id,quiz_id,student_id,answers,score,total) VALUES ($1,$2,$3,ARRAY[1],0,1)", [i, foreignQuiz, outsider.account]);
    const held = await session({ offering, faculty: faculty.account, room: rooms[0], from: "-3 hours", to: "-2 hours", state: "conducted" });
    sessions.push(held);
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, held, faculty.account]);
    await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,'present')", [i, held, student.account]);

    await denials("classroom-understanding", { offering });
    await assert.rejects(() => runAgent(faculty, "classroom-understanding", { offering: other }), /currently teach/);
    await assert.rejects(() => runAgent(replacement, "classroom-understanding", { offering }), /currently teach/);
    const run = await prepared(faculty, "classroom-understanding", { offering });
    assert.equal(run.state, "answered");
    assert.deepEqual(run.tools, ["list_taught_offerings", "list_quiz_results", "read_outcome_attainment", "list_class_attendance"]);
    const questions = section(run.preview, "Practice quiz questions")!.items.filter(item => item.title.startsWith("AURA signals check"));
    assert.deepEqual(questions.map(item => [item.title, item.detail]), [
      ["AURA signals check · question 1", "0 of 1 correct (0%)"], ["AURA signals check · question 2", "1 of 1 correct (100%)"]], "first attempts only");
    assert.ok(section(run.preview, "Weakest concepts")!.items.some(item => item.title === "AURA signals check · question 1"));
    assert.ok(!section(run.preview, "Weakest concepts")!.items.some(item => item.title === "AURA signals check · question 2"));
    const attendance = section(run.preview, "Attendance by class")!.items.find(item => item.href === `/timetable?session=${held}`);
    assert.equal(attendance?.detail, "1 of 1 present (100%)");
    assert.ok(!text(run.preview).includes("Asha Sen") && !text(run.preview).includes("AURA other section quiz"), "counts only, and only this course");
  } finally {
    for (const id of [quiz, foreignQuiz].filter(Boolean)) {
      await owner.query("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2", [i, id]);
      await owner.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [i, id]);
      await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [i, id]);
    }
    await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND action LIKE 'quiz.%' AND actor_id IN ($2,$3))", [i, faculty.account, student.account]);
    await dropSessions(sessions, rooms);
  }
});

test("academic intervention flags low attendance and missing work in taught courses and opens a support case only on confirmation", async () => {
  const { faculty, replacement, student, outsider } = as;
  await clearRuns([faculty, replacement]);
  const rooms = [await room("AURA intervention room")];
  const sessions: string[] = [], made: string[] = [];
  let target: number | null = null;
  try {
    made.push(await assignment({ offering, title: "AURA missed lab", deadline: "-1 day", published: true }));
    made.push(await assignment({ offering: other, title: "AURA other missed lab", deadline: "-1 day", published: true }));
    const held = await session({ offering, faculty: faculty.account, room: rooms[0], from: "-5 hours", to: "-4 hours", state: "conducted" });
    sessions.push(held);
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, held, faculty.account]);
    await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,'absent')", [i, held, student.account]);
    target = (await owner.query(`INSERT INTO attendance_planning_target (institution_id,offering_id,revision,percent,source,actor_id)
      SELECT $1,$2,coalesce(max(revision),0)+1,75,'Fictional planning target',$3 FROM attendance_planning_target WHERE institution_id=$1 AND offering_id=$2 RETURNING revision`,
    [i, offering, as.admin.account])).rows[0].revision;

    await denials("academic-intervention", {});
    await assert.rejects(() => runAgent(faculty, "academic-intervention", { offering: other }), /currently teach/);
    const review = await prepared(faculty, "academic-intervention", { offering });
    assert.equal(review.state, "answered", "no draft without a chosen student");
    assert.deepEqual(review.tools, ["list_taught_offerings", "read_attendance_policy", "list_missing_work", "read_class_list"]);
    const asha = section(review.preview, "Students who may need support")!.items.find(item => item.title.startsWith("Asha Sen"));
    assert.ok(asha, "the enrolled student is flagged");
    assert.match(asha.detail, /^Attendance 0% \(minimum \d+%\) · Missing: (.*, )?AURA missed lab(, [^·]*)? · Suggested: Open a support case/);
    assert.ok(!text(review.preview).includes("Neel Das") && !text(review.preview).includes("AURA other missed lab"), "another section's student never appears");
    const empty = await prepared(replacement, "academic-intervention", {});
    assert.equal(section(empty.preview, "Students who may need support")!.items.length, 0);

    await assert.rejects(() => runAgent(faculty, "academic-intervention", { offering, student: `${fixtures.department}:${outsider.account}` }), /own classes/);
    const cases = async () => Number((await owner.query("SELECT count(*) FROM case_record WHERE institution_id=$1 AND kind='support' AND subject_id=$2", [i, student.account])).rows[0].count);
    const start = await cases();
    const run = await prepared(faculty, "academic-intervention", { offering, student: `${fixtures.department}:${student.account}`, note: "Fictional note: prefers mornings." });
    assert.equal(run.state, "awaiting_confirmation");
    assert.match(String(run.draft!.fields.body), /missing (.*, )?AURA missed lab(, [^\n]*)?\. Suggested: Open a support case[\s\S]*Teacher's note: Fictional note/);
    const cancelled = await runAgent(faculty, "academic-intervention", { offering, student: `${fixtures.department}:${student.account}` });
    await decideAgentRun(faculty, cancelled, "cancelled");
    assert.equal(await cases(), start, "nothing saved before confirmation or on cancel");
    const saved = await decideAgentRun(faculty, run.id, "confirmed");
    assert.equal(await cases(), start + 1);
    const { rows: [opened] } = await owner.query("SELECT kind,assigned_to,opened_by,department_id,state FROM case_record WHERE id=$1", [saved!.entity]);
    assert.deepEqual([opened.kind, opened.assigned_to, opened.opened_by, opened.department_id, opened.state], ["support", faculty.account, faculty.account, fixtures.department, "open"]);
    made.push(saved!.entity);
  } finally {
    const opened = (await owner.query<{ id: string }>("SELECT id FROM case_record WHERE institution_id=$1 AND kind='support' AND opened_by=$2 AND title LIKE 'Academic support:%'", [i, faculty.account])).rows.map(row => row.id);
    await purge(opened);
    await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id=ANY($2::uuid[])", [i, opened]).catch(() => undefined);
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, opened]);
    if (target) await owner.query("DELETE FROM attendance_planning_target WHERE institution_id=$1 AND offering_id=$2 AND revision=$3", [i, offering, target]);
    await dropAssignments(made.filter(id => !opened.includes(id)));
    await dropSessions(sessions, rooms);
  }
});

test("faculty scheduling finds clashes and free time across classes, invigilation and meetings and changes nothing", async () => {
  const { faculty, replacement, hod, admin } = as;
  await clearRuns([faculty, replacement]);
  const today = localDay(0), weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(today, 7 - weekday), tuesday = addDays(monday, 1), wednesday = addDays(monday, 2);
  const rooms = [await room("AURA schedule room"), await room("AURA exam room"), await room("AURA exam room two")];
  const sessions: string[] = [], exams: string[] = [randomUUID(), randomUUID()], meetingsMade: string[] = [];
  try {
    sessions.push(await session({ offering, faculty: faculty.account, room: rooms[0], from: `${tuesday} 10:00`, to: `${tuesday} 11:00`, state: "published", wall: true }));
    const exam = `INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
      VALUES ($1,$2,$3,$4,'internal',$5,tstzrange($6::timestamp AT TIME ZONE 'Asia/Kolkata',$7::timestamp AT TIME ZONE 'Asia/Kolkata'),$8,$9,'published',$10,now())`;
    await owner.query(exam, [i, exams[0], other, fixtures.otherSection, "AURA fictional internal test", `${tuesday} 10:30`, `${tuesday} 11:30`, rooms[1], faculty.account, admin.account]);
    await owner.query(exam, [i, exams[1], offering, fixtures.section, "AURA exam for another invigilator", `${tuesday} 14:00`, `${tuesday} 15:00`, rooms[2], replacement.account, admin.account]);
    meetingsMade.push(await scheduleMeeting(faculty, { title: "AURA fictional department sync", start: `${wednesday}T14:00`, agenda: "Fictional agenda", participants: [replacement.account], length: 90 }));
    meetingsMade.push(await scheduleMeeting(replacement, { title: "AURA meeting without Riya", start: `${wednesday}T16:00`, agenda: "Fictional", participants: [hod.account] }));

    await denials("faculty-scheduling", {});
    await assert.rejects(() => runAgent(faculty, "faculty-scheduling", { week: "someday" }));
    const before = Number((await owner.query("SELECT count(*) FROM class_session WHERE institution_id=$1 AND faculty_id=$2", [i, faculty.account])).rows[0].count);
    const run = await prepared(faculty, "faculty-scheduling", { week: "next", length: "60" });
    assert.equal(run.state, "answered");
    assert.deepEqual(run.tools, ["list_week_classes", "list_exam_duties", "list_meetings", "list_changeable_classes", "list_change_requests", "list_duty_requests"]);
    const commitments = section(run.preview, "Your commitments")!.items.map(item => item.title);
    for (const title of ["Class: Introduction to Programming · Section A", "Invigilation: AURA fictional internal test", "Meeting: AURA fictional department sync"]) assert.ok(commitments.includes(title), title);
    assert.ok(!commitments.some(title => title.includes("another invigilator") || title.includes("without Riya")), "only this teacher's own commitments");
    const clashes = section(run.preview, "Clashes")!.items;
    assert.ok(clashes.some(item => item.title === "Class: Introduction to Programming · Section A and Invigilation: AURA fictional internal test"));
    const free = section(run.preview, "Free time you could offer")!.items.map(item => item.title);
    assert.ok(free.length >= 5, "free slots on other days");
    assert.ok(!free.some(title => title.includes("1:00 pm to 5:00 pm") && title.startsWith(new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: tz }).format(new Date(`${wednesday}T12:00:00Z`)))),
      "the meeting is not offered as free time");
    // The meeting's recorded length (90 minutes) is used, not an assumed hour.
    assert.ok(section(run.preview, "Your commitments")!.items.some(item => item.title === "Meeting: AURA fictional department sync" && item.detail.endsWith("· 90 minutes")));
    assert.ok(free.some(title => title.includes("3:30 pm to 5:00 pm")), "free time starts when the 90-minute meeting ends");
    assert.equal(Number((await owner.query("SELECT count(*) FROM class_session WHERE institution_id=$1 AND faculty_id=$2", [i, faculty.account])).rows[0].count), before);
    const own = await prepared(replacement, "faculty-scheduling", { week: "next" });
    assert.ok(!text(own.preview).includes("AURA fictional internal test") && text(own.preview).includes("AURA exam for another invigilator"));
  } finally {
    await owner.query("DELETE FROM meeting_participant WHERE institution_id=$1 AND meeting_id=ANY($2::uuid[])", [i, meetingsMade]);
    await owner.query("DELETE FROM meeting WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, meetingsMade]);
    await purge(meetingsMade);
    await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, exams]);
    await dropSessions(sessions, rooms);
  }
});

test("student mentorship lists mentees due a follow-up and saves one follow-up only on confirmation", async () => {
  const { faculty, replacement, student, outsider, admin } = as;
  await clearRuns([faculty, replacement]);
  const clear = async () => {
    for (const who of [student, outsider]) {
      await owner.query("DELETE FROM mentoring_record WHERE institution_id=$1 AND assignment_id IN (SELECT id FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2)", [i, who.account]);
      await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2", [i, who.account]);
    }
  };
  try {
    await clear();
    const mine = await assignMentor(admin, { student: student.account, mentor: faculty.account });
    const theirs = await assignMentor(admin, { student: outsider.account, mentor: replacement.account });
    const goal = await addMentoringRecord(faculty, { assignment: mine, kind: "goal", body: "Fictional goal: finish the loops worksheet" });
    await owner.query("UPDATE mentoring_record SET created_at=now()-interval '20 days' WHERE id=$1", [goal]);

    await denials("student-mentorship", {});
    const review = await prepared(faculty, "student-mentorship", {});
    assert.equal(review.state, "answered");
    assert.deepEqual(review.tools, ["list_mentees"]);
    assert.deepEqual(section(review.preview, "Due a follow-up")!.items.map(item => [item.title, item.detail]),
      [["Asha Sen", "Goal not agreed after two weeks: Fictional goal: finish the loops worksheet"]]);
    assert.ok(!text(review.preview).includes("Neel Das"), "another mentor's mentee never appears");
    await assert.rejects(() => runAgent(faculty, "student-mentorship", { mentee: theirs }), /current mentees/);

    const records = async () => Number((await owner.query("SELECT count(*) FROM mentoring_record WHERE institution_id=$1 AND assignment_id=$2", [i, mine])).rows[0].count);
    const placeholder = await prepared(faculty, "student-mentorship", { mentee: mine });
    assert.match(String(placeholder.draft!.fields.body), /^Follow-up on the goal "Fictional goal: finish the loops worksheet": \[add/);
    await assert.rejects(() => decideAgentRun(faculty, placeholder.id, "confirmed"), /bracketed/);
    await decideAgentRun(faculty, placeholder.id, "cancelled");
    assert.equal(await records(), 1, "nothing saved before confirmation or on cancel");
    const run = await prepared(faculty, "student-mentorship", { mentee: mine, note: "Fictional: reviewed the worksheet; next check in two weeks." });
    const saved = await decideAgentRun(faculty, run.id, "confirmed");
    assert.equal(await records(), 2);
    const [pair] = await mentorships(student);
    assert.ok(pair.records.some(record => record.id === saved!.entity && record.kind === "followup" && record.body.startsWith("Fictional: reviewed")), "the student can read it");
    assert.equal(saved!.href, "/mentoring");
  } finally {
    const { rows } = await owner.query<{ id: string }>("SELECT r.id FROM mentoring_record r JOIN mentor_assignment a ON (a.institution_id,a.id)=(r.institution_id,r.assignment_id) WHERE r.institution_id=$1 AND a.student_id=ANY($2)", [i, [student.account, outsider.account]]);
    const { rows: pairs } = await owner.query<{ id: string }>("SELECT id FROM mentor_assignment WHERE institution_id=$1 AND student_id=ANY($2)", [i, [student.account, outsider.account]]);
    await purge([...rows, ...pairs].map(row => row.id));
    await clear();
  }
});

test("project supervision reviews team and research milestones the teacher supervises", async () => {
  const { faculty, replacement, student, outsider } = as;
  await clearRuns([faculty, replacement]);
  const projects = [randomUUID(), randomUUID()];
  let team = "";
  const milestones: string[] = [], foreignTeam = randomUUID();
  try {
    team = await createTeam(faculty, { offering, name: "AURA fictional team", students: [student.account] });
    milestones.push(await addMilestone(faculty, { offering, title: "AURA overdue design", due: `${localDay(-2)}T17:00` }));
    milestones.push(await addMilestone(faculty, { offering, title: "AURA prototype demo", due: `${localDay(5)}T17:00` }));
    await submitEvidence(student, { milestone: milestones[1], body: "Fictional prototype link and notes" });
    await owner.query("INSERT INTO project_team (institution_id,id,offering_id,name,created_by) VALUES ($1,$2,$3,'AURA other section team',$4)", [i, foreignTeam, other, replacement.account]);
    await owner.query("INSERT INTO team_member (institution_id,team_id,offering_id,student_id) VALUES ($1,$2,$3,$4)", [i, foreignTeam, other, outsider.account]);
    await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state) VALUES
      ($1,$2,$4,$5,'AURA fictional sensor study','Fictional summary of a low-cost sensor study.','approved'),
      ($1,$3,$4,$6,'AURA another lead project','Fictional summary led by someone else.','approved')`, [i, projects[0], projects[1], fixtures.department, faculty.account, replacement.account]);
    await owner.query(`INSERT INTO research_milestone (institution_id,project_id,title,due_on) VALUES ($1,$2,'AURA literature review',$3::date),($1,$2,'AURA field test',$4::date)`,
      [i, projects[0], localDay(-3), localDay(10)]);

    await denials("project-supervision", {});
    await assert.rejects(() => runAgent(faculty, "project-supervision", { offering: other }), /currently teach/);
    const run = await prepared(faculty, "project-supervision", { offering });
    assert.equal(run.state, "answered");
    assert.deepEqual(run.tools, ["list_taught_offerings", "list_project_teams", "list_research_projects", "list_research_teams"]);
    const titles = (heading: string) => section(run.preview, heading)!.items.map(item => item.title);
    assert.ok(titles("Evidence waiting").includes("AURA fictional team · AURA prototype demo"));
    assert.ok(titles("Overdue").includes("AURA fictional team · AURA overdue design"));
    assert.ok(titles("Overdue").includes("AURA fictional sensor study · AURA literature review"));
    assert.ok(titles("Due in the next two weeks").includes("AURA fictional team · AURA prototype demo"));
    assert.ok(titles("Due in the next two weeks").includes("AURA fictional sensor study · AURA field test"));
    assert.deepEqual(titles("Research projects you lead").filter(title => title.startsWith("AURA")), ["AURA fictional sensor study"]);
    assert.ok(!text(run.preview).includes("AURA other section team") && !text(run.preview).includes("AURA another lead project"));
    const all = await prepared(faculty, "project-supervision", {});
    assert.ok(all.tools.includes("list_project_teams"));
    const none = await prepared(replacement, "project-supervision", {});
    assert.ok(!text(none.preview).includes("AURA fictional team") && !text(none.preview).includes("AURA fictional sensor study"));
  } finally {
    await owner.query("DELETE FROM milestone_evidence WHERE institution_id=$1 AND team_id=ANY($2::uuid[])", [i, [team || foreignTeam, foreignTeam]]);
    await owner.query("DELETE FROM team_member WHERE institution_id=$1 AND team_id=ANY($2::uuid[])", [i, [team || foreignTeam, foreignTeam]]);
    await owner.query("DELETE FROM team_milestone WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, milestones]);
    await owner.query("DELETE FROM project_team WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [team || foreignTeam, foreignTeam]]);
    await owner.query("DELETE FROM research_milestone WHERE institution_id=$1 AND project_id=ANY($2::uuid[])", [i, projects]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, projects]);
    await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND action LIKE 'team.%' AND actor_id IN ($2,$3))", [i, faculty.account, student.account]);
    await purge([team, ...milestones].filter(Boolean));
  }
});

test("faculty research gathers readable projects and their evidence; synthesis needs an approved model", async () => {
  const { faculty, replacement } = as;
  await clearRuns([faculty, replacement]);
  const projects = [randomUUID(), randomUUID(), randomUUID()];
  try {
    await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state) VALUES
      ($1,$2,$5,$7,'AURA fictional antenna study','Fictional summary: printed antennas for campus sensors.','approved'),
      ($1,$3,$5,$8,'AURA proposal not yet approved','Fictional unapproved summary.','proposed'),
      ($1,$4,$6,$8,'AURA mechanical project','Fictional summary in another department.','approved')`,
    [i, projects[0], projects[1], projects[2], fixtures.department, fixtures.otherDepartment, faculty.account, replacement.account]);
    await owner.query(`INSERT INTO research_milestone (institution_id,project_id,title,due_on,done_at,evidence) VALUES
      ($1,$2,'AURA bench measurements',current_date-5,now(),'Fictional evidence: gain measured at 2.1 dBi on the bench.')`, [i, projects[0]]);

    await denials("faculty-research", {});
    await assert.rejects(() => runAgent(faculty, "faculty-research", { project: projects[2] }), /can read/);
    await assert.rejects(() => runAgent(faculty, "faculty-research", { project: projects[1] }), /can read/);
    const run = await prepared(faculty, "faculty-research", { project: projects[0] });
    assert.equal(run.state, "answered");
    assert.equal(run.model_calls, 0);
    assert.match(run.preview!.needsModel!, /synthesis needs an approved AI model/);
    assert.deepEqual(run.tools, ["list_research_projects", "list_research_teams", "list_research_openings"]);
    assert.deepEqual(section(run.preview, "Milestone evidence")!.items.map(item => item.title), ["AURA fictional antenna study · AURA bench measurements"]);
    const all = await prepared(faculty, "faculty-research", {});
    assert.ok(text(all.preview).includes("AURA fictional antenna study"));
    assert.ok(!text(all.preview).includes("AURA proposal not yet approved") && !text(all.preview).includes("AURA mechanical project"));

    const model = fixtureModel();
    const generated = await prepared(faculty, "faculty-research", { project: projects[0], question: "What has been measured so far?" }, { model });
    assert.equal(generated.model_calls, 1);
    assert.ok(generated.preview!.generated);
    assert.deepEqual(model.requests[0].materials.map(item => item.id), [`project-${projects[0]}`, `milestone-${(await owner.query("SELECT id FROM research_milestone WHERE project_id=$1", [projects[0]])).rows[0].id}`]);
    assert.match(model.requests[0].instruction, /What has been measured so far\?/);
    assertWrittenFromSources(await withTestModel(() => prepared(faculty, "faculty-research", { project: projects[0], question: "What has been measured so far?" })));
    const stray = await prepared(faculty, "faculty-research", { project: projects[0] }, { model: fixtureModel(() => ({ text: "Made up.", citations: ["paper-404"] })) });
    assert.equal(stray.preview!.generated, undefined);
  } finally {
    await owner.query("DELETE FROM research_milestone WHERE institution_id=$1 AND project_id=ANY($2::uuid[])", [i, projects]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, projects]);
  }
});

test("faculty reporting counts enrolment, assignments, evaluation and attendance for taught courses", async () => {
  const { faculty, replacement, student } = as;
  await clearRuns([faculty, replacement]);
  const made: string[] = [];
  try {
    const work = await assignment({ offering, title: "AURA report lab", deadline: "3 days", published: true });
    made.push(work, await assignment({ offering, title: "AURA report draft", deadline: "4 days", published: false }));
    const submission = await submitAssignment(student, work, randomUUID(), "Fictional answer", null);
    await updateGrade(faculty, { assignment: work, submission, expected: 0, expectedDraft: false, marks: 7, feedback: "Fictional feedback", publish: false });
    await updateGrade(faculty, { assignment: work, submission, expected: 1, expectedDraft: true, publish: true });

    await denials("faculty-reporting", {});
    await assert.rejects(() => runAgent(faculty, "faculty-reporting", { offering: other }), /currently teach/);
    const run = await prepared(faculty, "faculty-reporting", { offering });
    assert.equal(run.state, "answered");
    assert.deepEqual(run.tools, ["list_taught_offerings", "list_assignment_progress", "read_evaluation_totals", "read_class_list"]);
    const [roster, progress, totals] = await Promise.all([classRoster(faculty, offering), assignmentProgress(faculty, { offering, limit: 200 }), evaluationTotals(faculty, { offering })]);
    const report = section(run.preview, "Introduction to Programming · Section A")!.items.map(item => item.title);
    assert.equal(report[0], `${roster!.members.length} ${roster!.members.length === 1 ? "student" : "students"} enrolled`);
    assert.equal(report[1], `${progress.rows.filter(row => row.published_at).length} of ${progress.rows.length} assignments published`);
    assert.equal(report[2], `${totals.published} results published`);
    assert.ok(totals.published >= 1 && progress.rows.length >= 2);
    assert.ok(roster!.members.some(member => member.name === "Asha Sen"));
    const none = await prepared(replacement, "faculty-reporting", {});
    assert.match(none.preview!.summary, /^Course report for 0 courses/);
  } finally {
    await dropAssignments(made);
  }
});

test("faculty communication drafts a course notice saved unpublished only on confirmation", async () => {
  const { faculty, replacement, student, outsider } = as;
  await clearRuns([faculty, replacement]);
  const made: string[] = [];
  try {
    made.push(await assignment({ offering, title: "AURA notice lab", deadline: "2 days", published: true }));
    await denials("faculty-communication", { audience: offering });
    await assert.rejects(() => runAgent(faculty, "faculty-communication", { audience: other, message: "Fictional" }), /currently teach/);
    await assert.rejects(() => runAgent(replacement, "faculty-communication", { audience: offering, message: "Fictional" }), /currently teach/);
    const empty = await prepared(faculty, "faculty-communication", { audience: offering });
    assert.equal(empty.state, "answered", "no message, no draft");

    const run = await prepared(faculty, "faculty-communication", { audience: offering, purpose: "deadlines", title: "AURA test deadlines", message: "Fictional reminder." });
    assert.equal(run.state, "awaiting_confirmation");
    assert.deepEqual(run.tools, ["list_notice_audiences", "list_recent_notices", "list_course_assignments"]);
    assert.match(String(run.draft!.fields.body), /^Fictional reminder\.\n\nUpcoming deadlines:\n(- .*\n)*- AURA notice lab: due /);
    const drafts = async () => Number((await owner.query("SELECT count(*) FROM notice WHERE institution_id=$1 AND author_id=$2 AND title LIKE 'AURA test%'", [i, faculty.account])).rows[0].count);
    const cancelled = await runAgent(faculty, "faculty-communication", { audience: offering, title: "AURA test discard", message: "Fictional" });
    await decideAgentRun(faculty, cancelled, "cancelled");
    assert.equal(await drafts(), 0, "nothing saved before confirmation or on cancel");
    const saved = await decideAgentRun(faculty, run.id, "confirmed", { title: "AURA test deadlines this week" });
    assert.equal(await drafts(), 1);
    const { rows: [notice] } = await owner.query("SELECT title,published_at,offering_id,author_role FROM notice WHERE id=$1", [saved!.entity]);
    assert.deepEqual([notice.title, notice.published_at, notice.offering_id, notice.author_role], ["AURA test deadlines this week", null, offering, "faculty"]);
    assert.equal(saved!.href, "/notices?filter=draft");
    for (const reader of [student, outsider]) assert.ok(!(await notices(reader, "all")).some(item => item.id === saved!.entity), "unpublished: no student sees it");
    const again = await prepared(faculty, "faculty-communication", { audience: offering });
    assert.ok(section(again.preview, "Recent notices")!.items.some(item => item.title === "AURA test deadlines this week" && item.detail.startsWith("Unpublished draft")));
  } finally {
    const { rows } = await owner.query<{ id: string }>("SELECT id FROM notice WHERE institution_id=$1 AND author_id=$2 AND title LIKE 'AURA test%'", [i, faculty.account]);
    await purge(rows.map(row => row.id));
    await owner.query("DELETE FROM notice WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, rows.map(row => row.id)]);
    await dropAssignments(made);
  }
});
