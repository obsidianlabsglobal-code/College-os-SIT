// covers: FC-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { assignments, createAssignment, WorkflowError } from "../lib/assignments";
import { addConcept, courseConcepts, decideConcept, tagPracticeQuestion } from "../lib/concepts";
import { changeQuiz } from "../lib/quizzes";
import { assessmentConcepts, bankQuestions, composeAssessment, saveQuestion } from "../lib/question-bank";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const o = { a: randomUUID(), b: randomUUID(), otherDept: randomUUID(), untaught: randomUUID(), foreign: randomUUID() };
const untaughtCourse = randomUUID();
const k: Record<string, string> = {};
let quiz = "";
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const deadline = () => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 10 * 86400000)) + "T17:00";

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const faculty = as.get("faculty")!.account, hod = as.get("hod")!.account;
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, untaughtCourse, fixtures.department, `Untaught ${tag}`]);
  // The teacher also teaches the other department's course for this test, so "other department" is refused on department alone.
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty') ON CONFLICT DO NOTHING",
    [i, fixtures.otherDepartmentOffering, faculty]);
  const outcome = (institution: string, id: string, course: string, code: string) => owner.query(`INSERT INTO course_outcome
    (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason) VALUES ($1,$2,$3,$4,$5,'approved',$6,$7,'Fictional')`,
  [institution, id, course, code, `Fictional outcome ${tag}`, faculty, hod]);
  await outcome(i, o.a, fixtures.course, "CO91");
  await outcome(i, o.b, fixtures.course, "CO92");
  await outcome(i, o.otherDept, fixtures.otherDepartment, "CO91");
  await outcome(i, o.untaught, untaughtCourse, "CO1");
  await outcome(fixtures.otherInstitution, o.foreign, fixtures.course, "CO91");
  // Concepts outside what the teacher can propose, approved directly for the refusal checks.
  const approved = async (institution: string, outcomeId: string, name: string) => (await owner.query(`INSERT INTO course_concept
    (institution_id,course_outcome_id,name,created_by,state,decided_by,decided_at,reason) VALUES ($1,$2,$3,$4,'approved',$5,now(),'Fictional') RETURNING id`,
  [institution, outcomeId, name, faculty, hod])).rows[0].id as string;
  k.otherDept = await approved(i, o.otherDept, `Free-body diagrams ${tag}`);
  k.untaught = await approved(i, o.untaught, `Untaught idea ${tag}`);
  k.foreign = await approved(fixtures.otherInstitution, o.foreign, `Foreign loops ${tag}`);
  quiz = await changeQuiz(as.get("faculty")!, { operation: "create", offering: fixtures.offering, title: `Concept practice ${tag}`, questions: [{
    prompt: "Fictional practice question", options: ["Right", "Wrong"], answer: 0, explanation: "Fictional explanation" }] });
});

after(async () => {
  const outcomes = Object.values(o);
  await owner.query("DELETE FROM practice_question_concept WHERE institution_id=$1 AND quiz_id=$2", [i, quiz]);
  await owner.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [i, quiz]);
  await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [i, quiz]);
  await owner.query("DELETE FROM assessment_outcome WHERE course_outcome_id=ANY($1)", [outcomes]);
  await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`]);
  await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id IN (SELECT id FROM bank_question WHERE institution_id=$1 AND topic LIKE $2)", [i, `% ${tag}`]);
  await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND topic LIKE $2", [i, `% ${tag}`]);
  await owner.query("DELETE FROM course_concept WHERE course_outcome_id=ANY($1)", [outcomes]);
  await owner.query("DELETE FROM course_outcome WHERE id=ANY($1)", [outcomes]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, fixtures.otherDepartmentOffering, as.get("faculty")!.account]);
  await owner.query("DELETE FROM course WHERE institution_id=$1 AND id=$2", [i, untaughtCourse]);
  await Promise.all([db.end(), owner.end()]);
});

test("the head of the course's department approves, returns or retires concepts; nobody else can", async () => {
  const faculty = as.get("faculty")!, hod = as.get("hod")!;
  k.loops = await addConcept(faculty, { outcome: o.a, name: `Loop tracing ${tag}` });
  k.arrays = await addConcept(faculty, { outcome: o.a, name: `Array indexing ${tag}` });
  k.recursion = await addConcept(faculty, { outcome: o.b, name: `Recursion ${tag}` });
  k.pending = await addConcept(faculty, { outcome: o.b, name: `Pending idea ${tag}` });
  k.returned = await addConcept(faculty, { outcome: o.b, name: `Returned idea ${tag}` });
  k.retired = await addConcept(faculty, { outcome: o.a, name: `Retired idea ${tag}` });
  assert.equal((await courseConcepts(faculty)).find(c => c.id === k.loops)!.state, "proposed", "a new concept waits for approval");

  for (const alias of ["faculty", "student", "admin", "principal", "replacement", "tenant"])
    await rejects(() => decideConcept(as.get(alias)!, { concept: k.loops, decision: "approved", reason: "Fine" }));
  await rejects(() => decideConcept(hod, { concept: k.loops, decision: "approved", reason: "" }));
  // The HOD heads the programming department only, not the other department's course.
  const mechanics = await owner.query(`INSERT INTO course_concept (institution_id,course_outcome_id,name,created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
    [i, o.otherDept, `Torque ${tag}`, faculty.account]);
  await rejects(() => decideConcept(hod, { concept: mechanics.rows[0].id, decision: "approved", reason: "Fine" }), /unavailable|out of date|can do this/);
  await rejects(() => decideConcept(hod, { concept: k.foreign, decision: "retired", reason: "Fine" }), /unavailable|out of date|can do this/);
  await rejects(() => decideConcept(hod, { concept: k.loops, decision: "retired", reason: "Too early" }), /Only an approved concept/);

  for (const id of [k.loops, k.arrays, k.recursion, k.retired]) await decideConcept(hod, { concept: id, decision: "approved", reason: "Clear and assessable" });
  await decideConcept(hod, { concept: k.returned, decision: "returned", reason: "Too broad" });
  await rejects(() => decideConcept(hod, { concept: k.loops, decision: "returned", reason: "Changed mind" }), /already decided/);
  await decideConcept(hod, { concept: k.retired, decision: "retired", reason: "Folded into loop tracing" });
  const states = new Map((await courseConcepts(hod)).map(c => [c.id, c]));
  assert.deepEqual([k.loops, k.pending, k.returned, k.retired].map(id => states.get(id)!.state), ["approved", "proposed", "returned", "retired"]);
  assert.equal(states.get(k.retired)!.retire_reason, "Folded into loop tracing");
  assert.ok(states.get(k.loops)!.can_decide);
  const { rows: [row] } = await owner.query("SELECT decided_by,decided_at IS NOT NULL AS dated FROM course_concept WHERE id=$1", [k.loops]);
  assert.deepEqual(row, { decided_by: hod.account, dated: true });
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action LIKE 'concept.%'", [i, k.retired])).rows[0].n, 3);
  // A returned concept frees its name; practice quizzes cannot newly use a returned or retired concept.
  await addConcept(faculty, { outcome: o.b, name: `returned idea ${tag}` });
  for (const concept of [k.returned, k.retired]) await rejects(() => tagPracticeQuestion(faculty, { quiz, position: 1, concept, tagged: true }), /concept of this course/);
  await tagPracticeQuestion(faculty, { quiz, position: 1, concept: k.pending, tagged: true });
  await assert.rejects(db.query("UPDATE course_concept SET name='x' WHERE institution_id=$1 AND id=$2", [i, k.loops]), /permission denied/);
});

test("only the course's teacher tags a question version with approved concepts of a course in its department", async () => {
  const faculty = as.get("faculty")!;
  const base = { department: fixtures.department, prompt: "Fictional question.", marks: 4 };
  const refused: [string, string][] = [[k.pending, "not approved"], [k.returned, "returned"], [k.retired, "retired"], [k.otherDept, "another department"],
    [k.untaught, "a course the author does not teach"], [k.foreign, "another college"], [randomUUID(), "unknown"]];
  for (const [concept, why] of refused)
    await rejects(() => saveQuestion(faculty, { ...base, topic: `Refused ${tag}`, concepts: [k.loops, concept] }), /approved concepts/)
      .catch(e => { throw new Error(why, { cause: e }); });
  for (const alias of ["student", "hod", "admin", "principal", "replacement", "tenant"])
    await rejects(() => saveQuestion(as.get(alias)!, { ...base, topic: `Role ${tag}`, concepts: [k.loops] }));
  assert.equal((await owner.query("SELECT 1 FROM bank_question WHERE institution_id=$1 AND topic LIKE $2", [i, `% ${tag}`])).rowCount, 0, "a refused save leaves nothing");

  // Choosing a concept also aligns the version to its outcome.
  const q1 = await saveQuestion(faculty, { ...base, topic: `Loops ${tag}`, concepts: [k.loops, k.loops] });
  const shown = (await bankQuestions(faculty)).find(q => q.id === q1.question)!;
  assert.deepEqual(shown.concepts.map(c => [c.name, c.code, c.state]), [[`Loop tracing ${tag}`, "CO91", "approved"]]);
  assert.deepEqual(shown.outcomes.map(x => x.code), ["CO91"]);
  // A teacher who does not own the question cannot add a version to it, so cannot tag it either.
  await rejects(() => saveQuestion(as.get("replacement")!, { question: q1.question, prompt: "Changed.", marks: 4, concepts: [k.loops] }));
  // A new version carries its own concepts; the first keeps its own.
  await saveQuestion(faculty, { question: q1.question, prompt: "Fictional question, revised.", marks: 4, concepts: [k.loops, k.recursion] });
  const { rows } = await owner.query("SELECT version,concept_id FROM bank_question_concept WHERE institution_id=$1 AND question_id=$2 ORDER BY version,concept_id", [i, q1.question]);
  assert.deepEqual(rows.map(r => [r.version, r.concept_id]), [[1, k.loops], ...[k.loops, k.recursion].sort().map(id => [2, id])]);
  assert.deepEqual((await owner.query("SELECT course_outcome_id FROM bank_question_outcome WHERE institution_id=$1 AND question_id=$2 AND version=2 ORDER BY 1", [i, q1.question]))
    .rows.map(r => r.course_outcome_id), [o.a, o.b].sort());
  await assert.rejects(db.query("DELETE FROM bank_question_concept WHERE institution_id=$1 AND question_id=$2", [i, q1.question]), /permission denied/);
});

test("a composed draft records the marks it gives every approved concept of its course, with the uncovered ones not assessed", async () => {
  const faculty = as.get("faculty")!;
  const base = { department: fixtures.department, prompt: "Fictional question.", marks: 4 };
  const q1 = (await bankQuestions(faculty)).find(q => q.topic === `Loops ${tag}`)!; // v2: loop tracing + recursion, 4 marks
  const q2 = await saveQuestion(faculty, { ...base, topic: `Arrays ${tag}`, marks: 6, concepts: [k.arrays, k.loops] });
  const q3 = await saveQuestion(faculty, { ...base, topic: `Style ${tag}`, marks: 3 });
  // The retired concept is never offered again; a question still tagged with it keeps the tag but it no longer counts.
  const draft = await composeAssessment(faculty, { offering: fixtures.offering, title: `Concept quiz ${tag}`, deadline: deadline(), questions: [q2.question, q3.question] });
  const [created] = await assignments(faculty, draft);
  assert.equal(created.max_marks, 9);
  assert.match(created.description, /\(6 marks · bank: Arrays .* v1 · CO91 · concepts: Array indexing .*, Loop tracing .*\)/);
  assert.match(created.description, new RegExp(`Concept coverage: Array indexing ${tag} \\(CO91\\) 6 marks · Loop tracing ${tag} \\(CO91\\) 6 marks · not assessed: Recursion ${tag} \\(CO92\\)\\n\\nOutcome coverage: CO91 6 marks · not aligned to an outcome 3 marks$`));
  const recorded = new Map((await owner.query("SELECT concept_id,marks,recorded_by FROM assessment_concept WHERE institution_id=$1 AND assignment_id=$2", [i, draft])).rows
    .map(r => [r.concept_id, r]));
  assert.deepEqual([k.arrays, k.loops, k.recursion].map(id => recorded.get(id)?.marks), [6, 6, 0]);
  assert.equal(recorded.size, 3, "only approved concepts of the course: not pending, returned, retired or other-course ones");
  assert.ok([...recorded.values()].every(r => r.recorded_by === faculty.account));

  const second = await composeAssessment(faculty, { offering: fixtures.offering, title: `Mixed quiz ${tag}`, deadline: deadline(), questions: [q1.id, q2.question] });
  const view = await assessmentConcepts(faculty, second);
  assert.deepEqual(view.map(r => [r.concept, r.code, r.marks]), [[`Array indexing ${tag}`, "CO91", 6], [`Loop tracing ${tag}`, "CO91", 10], [`Recursion ${tag}`, "CO92", 4]]);
  for (const alias of ["replacement", "student", "hod", "tenant"]) assert.deepEqual(await assessmentConcepts(as.get(alias)!, second), [], alias);

  // Retiring a concept after composing keeps the draft's record and marks it as since retired.
  await decideConcept(as.get("hod")!, { concept: k.recursion, decision: "retired", reason: "Moved to the next course" });
  assert.equal((await assessmentConcepts(faculty, second)).find(r => r.concept_id === k.recursion)!.state, "retired");
  const third = await composeAssessment(faculty, { offering: fixtures.offering, title: `After retire ${tag}`, deadline: deadline(), questions: [q1.id] });
  assert.deepEqual((await assessmentConcepts(faculty, third)).map(r => [r.concept_id, r.marks]), [[k.loops, 4], [k.arrays, 0]]);
  assert.doesNotMatch((await assignments(faculty, third))[0].description, /Recursion/);

  // The concept list is checked in the creating transaction: a stale list stops the draft and leaves nothing behind.
  const stale = { offering: fixtures.offering, title: `Stale ${tag}`, description: "x", deadline: deadline(), marks: 4, file: null };
  await rejects(() => createAssignment(faculty, { ...stale, concepts: [{ id: k.loops, marks: 4 }] }), /changed while the draft/);
  await rejects(() => createAssignment(faculty, { ...stale, concepts: [{ id: k.loops, marks: 4 }, { id: k.arrays, marks: 0 }, { id: k.retired, marks: 0 }] }), /changed while the draft/);
  assert.equal((await owner.query("SELECT 1 FROM assignment WHERE institution_id=$1 AND title=$2", [i, `Stale ${tag}`])).rowCount, 0);
  // Other people cannot compose into this course at all.
  for (const alias of ["replacement", "student", "tenant"])
    await assert.rejects(composeAssessment(as.get(alias)!, { offering: fixtures.offering, title: `Role ${tag}`, deadline: deadline(), questions: [q2.question] }));
  await assert.rejects(db.query("DELETE FROM assessment_concept WHERE institution_id=$1 AND assignment_id=$2", [i, draft]), /permission denied/);
});
