// covers: FC-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { assignments, WorkflowError } from "../lib/assignments";
import { bankQuestions, composeAssessment, saveQuestion } from "../lib/question-bank";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const o = { a: randomUUID(), b: randomUUID(), proposed: randomUUID(), otherDept: randomUUID(), untaught: randomUUID(), foreign: randomUUID() };
const untaughtCourse = randomUUID();
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const faculty = as.get("faculty")!.account, hod = as.get("hod")!.account;
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, untaughtCourse, fixtures.department, `Untaught ${tag}`]);
  const add = (institution: string, id: string, course: string, code: string, approved: boolean) => owner.query(`INSERT INTO course_outcome
    (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [institution, id, course, code, `Fictional outcome ${tag}`, approved ? "approved" : "proposed", faculty, approved ? hod : null, approved ? "Fictional" : null]);
  await add(i, o.a, fixtures.course, "CO97", true);
  await add(i, o.b, fixtures.course, "CO98", true);
  await add(i, o.proposed, fixtures.course, "CO96", false);
  await add(i, o.otherDept, fixtures.otherDepartment, "CO97", true);
  await add(i, o.untaught, untaughtCourse, "CO1", true);
  await add(fixtures.otherInstitution, o.foreign, fixtures.course, "CO97", true);
});

after(async () => {
  const outcomes = Object.values(o);
  await owner.query("DELETE FROM assessment_outcome WHERE course_outcome_id=ANY($1)", [outcomes]);
  await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`]);
  await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id IN (SELECT id FROM bank_question WHERE institution_id=$1 AND topic LIKE $2)", [i, `% ${tag}`]);
  await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND topic LIKE $2", [i, `% ${tag}`]);
  await owner.query("DELETE FROM course_outcome WHERE id=ANY($1)", [outcomes]);
  await owner.query("DELETE FROM course WHERE institution_id=$1 AND id=$2", [i, untaughtCourse]);
  await Promise.all([db.end(), owner.end()]);
});

test("question versions name approved outcomes of a course the author teaches; a composed draft is tagged and states marks per outcome", async () => {
  const faculty = as.get("faculty")!;
  const base = { department: fixtures.department, prompt: "Fictional question.", marks: 4 };
  for (const [outcome, why] of [[o.proposed, "not approved"], [o.otherDept, "another department"], [o.untaught, "not taught"], [o.foreign, "another college"]])
    await rejects(() => saveQuestion(faculty, { ...base, topic: `Rejected ${tag}`, outcomes: [outcome] }), /approved outcomes/).catch(e => { throw new Error(why, { cause: e }); });
  for (const alias of ["hod", "student", "admin", "tenant"]) await rejects(() => saveQuestion(as.get(alias)!, { ...base, topic: `Role ${tag}`, outcomes: [o.a] }));
  assert.equal((await owner.query("SELECT 1 FROM bank_question WHERE institution_id=$1 AND topic LIKE $2", [i, `% ${tag}`])).rowCount, 0, "a refused save leaves nothing");

  const q1 = await saveQuestion(faculty, { ...base, topic: `Loops ${tag}`, outcomes: [o.a] });
  const q2 = await saveQuestion(faculty, { ...base, topic: `Arrays ${tag}`, marks: 6, outcomes: [o.a, o.b, o.b] });
  const q3 = await saveQuestion(faculty, { ...base, topic: `Style ${tag}`, marks: 3 });
  const mine = new Map((await bankQuestions(faculty)).map(q => [q.id, q]));
  assert.deepEqual(mine.get(q2.question)!.outcomes.map(x => x.code), ["CO97", "CO98"]);
  assert.deepEqual(mine.get(q3.question)!.outcomes, []);
  // A new version carries its own outcomes; the first version keeps none.
  await saveQuestion(faculty, { question: q3.question, prompt: "Fictional question, revised.", marks: 3, outcomes: [o.b] });
  assert.deepEqual((await owner.query("SELECT version FROM bank_question_outcome WHERE institution_id=$1 AND question_id=$2", [i, q3.question])).rows, [{ version: 2 }]);

  const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 10 * 86400000)) + "T17:00";
  const draft = await composeAssessment(faculty, { offering: fixtures.offering, title: `Aligned quiz ${tag}`, deadline, questions: [q1.question, q2.question, q3.question] });
  const [created] = await assignments(faculty, draft);
  assert.equal(created.max_marks, 13);
  assert.match(created.description, /\(6 marks · bank: Arrays .* v1 · CO97, CO98\)/);
  assert.match(created.description, /Outcome coverage: CO97 10 marks · CO98 9 marks$/);
  const tags = (await owner.query("SELECT course_outcome_id FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=$2 ORDER BY 1", [i, draft])).rows.map(r => r.course_outcome_id);
  assert.deepEqual(tags, [o.a, o.b].sort());
  const plain = await composeAssessment(faculty, { offering: fixtures.offering, title: `Plain quiz ${tag}`, deadline, questions: [q1.question] });
  assert.match((await assignments(faculty, plain))[0].description, /Outcome coverage: CO97 4 marks$/);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='question.saved'", [i, q3.question])).rows[0].n, 2);
});
