// covers: SA-019
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { changeQuiz } from "../lib/quizzes";
import { addConcept, CONCEPT_MIN_ANSWERS, conceptLimits, courseConcepts, myConceptEvidence, tagPracticeQuestion, taggableQuestions } from "../lib/concepts";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 6);
const outcome = { mine: randomUUID(), proposed: randomUUID(), mechanics: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
let quiz = "", loops = "", recursion = "", mechanicsConcept = "";

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const [faculty, hod] = [as.get("faculty")!.account, as.get("hod")!.account];
  for (const [id, course, state] of [[outcome.mine, fixtures.course, "approved"], [outcome.proposed, fixtures.course, "proposed"], [outcome.mechanics, fixtures.otherDepartment, "approved"]] as const)
    await owner.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [i, id, course, id === outcome.proposed ? "CO95" : "CO94", `Fictional outcome ${tag}`, state, faculty, state === "approved" ? hod : null, state === "approved" ? "Fictional approval" : null]);
  quiz = await changeQuiz(as.get("faculty")!, { operation: "create", offering: fixtures.offering, title: `Concept quiz ${tag}`, questions: [1, 2, 3].map(n => ({
    prompt: `Fictional question ${n}`, options: ["Right", "Wrong"], answer: 0, explanation: "Fictional explanation" })) });
  await changeQuiz(as.get("faculty")!, { operation: "publish", quiz });
});
after(async () => {
  const outcomes = Object.values(outcome);
  await owner.query("DELETE FROM practice_question_concept WHERE institution_id=$1 AND quiz_id=$2", [i, quiz]);
  await owner.query("DELETE FROM course_concept WHERE institution_id=$1 AND course_outcome_id=ANY($2)", [i, outcomes]);
  await owner.query("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2", [i, quiz]);
  await owner.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [i, quiz]);
  await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [i, quiz]);
  await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=ANY($2)", [i, outcomes]);
  await Promise.all([db.end(), owner.end()]);
});

test("a course's teacher names concepts under an approved outcome and tags practice questions with them", async () => {
  const faculty = as.get("faculty")!;
  for (const alias of ["student", "replacement", "hod", "principal", "admin", "tenant"])
    await rejects(() => addConcept(as.get(alias)!, { outcome: outcome.mine, name: "Loops" }));
  await rejects(() => addConcept(faculty, { outcome: outcome.proposed, name: "Loops" }), /approved outcome/);
  await rejects(() => addConcept(faculty, { outcome: outcome.mechanics, name: "Loops" }), /currently teach/);
  loops = await addConcept(faculty, { outcome: outcome.mine, name: "Loops", description: "Counting and conditional loops" });
  recursion = await addConcept(faculty, { outcome: outcome.mine, name: "Recursion" });
  await rejects(() => addConcept(faculty, { outcome: outcome.mine, name: " loops " }), /already has a concept/);
  mechanicsConcept = (await owner.query(`INSERT INTO course_concept (institution_id,course_outcome_id,name,created_by) VALUES ($1,$2,'Free-body diagrams',$3) RETURNING id`,
    [i, outcome.mechanics, as.get("replacement")!.account])).rows[0].id;

  for (const alias of ["student", "replacement", "hod"]) await rejects(() => tagPracticeQuestion(as.get(alias)!, { quiz, position: 1, concept: loops, tagged: true }));
  await rejects(() => tagPracticeQuestion(faculty, { quiz, position: 1, concept: mechanicsConcept, tagged: true }), /concept of this course/);
  await rejects(() => tagPracticeQuestion(faculty, { quiz, position: 9, concept: loops, tagged: true }));
  for (const [position, concept] of [[1, loops], [2, loops], [3, recursion], [3, loops]] as const) await tagPracticeQuestion(faculty, { quiz, position, concept, tagged: true });
  await tagPracticeQuestion(faculty, { quiz, position: 3, concept: loops, tagged: false });
  const tagged = (await taggableQuestions(faculty)).filter(q => q.quiz_id === quiz);
  assert.deepEqual(tagged.map(q => [q.position, q.concepts]), [[1, [loops]], [2, [loops]], [3, [recursion]]]);
  assert.deepEqual(await taggableQuestions(as.get("replacement")!), []);
  const listed = (await courseConcepts(faculty)).filter(k => k.outcome_id === outcome.mine);
  assert.deepEqual(listed.map(k => [k.name, k.code, k.questions]), [["Loops", "CO94", 2], ["Recursion", "CO94", 1]]);
  for (const alias of ["hod", "principal"]) assert.equal((await courseConcepts(as.get(alias)!)).filter(k => k.outcome_id === outcome.mine).length, 2, alias);
  for (const alias of ["replacement", "student", "tenant"]) assert.equal((await courseConcepts(as.get(alias)!)).filter(k => k.outcome_id === outcome.mine).length, 0, alias);
  await assert.rejects(db.query("UPDATE course_concept SET name='x' WHERE institution_id=$1 AND id=$2", [i, loops]), /permission denied/);
});

test("a student sees per-concept evidence from their own practice attempts only, with its limits", async () => {
  const student = as.get("student")!;
  assert.deepEqual((await myConceptEvidence(student)).filter(r => r.quizzes.includes(`Concept quiz ${tag}`)), []);
  await changeQuiz(student, { operation: "attempt", quiz, answers: [0, 1, 0] });
  await changeQuiz(student, { operation: "attempt", quiz, answers: [0, 0, 1] });
  const mine = (await myConceptEvidence(student)).filter(r => r.quizzes.includes(`Concept quiz ${tag}`));
  assert.deepEqual(mine.map(r => [r.concept, r.code, r.course, r.answers, r.correct, r.questions, r.few]),
    [["Loops", "CO94", "Introduction to Programming", 4, 3, 2, true], ["Recursion", "CO94", "Introduction to Programming", 2, 1, 1, true]]);
  assert.ok(mine.every(r => r.latest instanceof Date));
  assert.equal(CONCEPT_MIN_ANSWERS, 5);
  assert.ok(conceptLimits.some(l => /not a grade/.test(l)) && conceptLimits.some(l => /no per-question marks/.test(l)));
  // One more (all wrong) attempt brings Loops to six answers, past the small-sample flag.
  await changeQuiz(student, { operation: "attempt", quiz, answers: [1, 1, 1] });
  const later = (await myConceptEvidence(student)).find(r => r.concept_id === loops)!;
  assert.deepEqual([later.answers, later.correct, later.few], [6, 3, false]);
  // Nobody else reads this student's practice: another student, the teacher, the department head, another college.
  for (const alias of ["outsider", "faculty", "hod", "principal", "tenant"])
    assert.equal((await myConceptEvidence(as.get(alias)!)).filter(r => r.quizzes.includes(`Concept quiz ${tag}`)).length, 0, alias);
  // A withdrawn quiz no longer counts.
  await changeQuiz(as.get("faculty")!, { operation: "withdraw", quiz });
  assert.equal((await myConceptEvidence(student)).filter(r => r.quizzes.includes(`Concept quiz ${tag}`)).length, 0);
});
