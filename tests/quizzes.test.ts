// covers: PL-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeQuiz, courseQuizzes, quizDetail } from "../lib/quizzes";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"]): Scope => ({ institution: fixtures.institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "replacement", "admin", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

const questions = [
  { prompt: "Nyquist rate for a 4 kHz signal?", options: ["4 kHz", "8 kHz", "16 kHz"], answer: 1, explanation: "Twice the highest frequency." },
  { prompt: "Unit of inductance?", options: ["Henry", "Farad"], answer: 0, explanation: "The henry, H." },
];

test("a teacher publishes a practice quiz; only students on the course take it and only they see their score", async () => {
  const riya = as("faculty", "faculty"), asha = as("student", "student"), neel = as("outsider", "student");
  const offering = fixtures.offering;
  let quiz = "";
  try {
    // Only a teacher on the course can write one, and every question needs a valid answer.
    for (const who of [asha, as("admin", "admin"), as("replacement", "faculty"), as("tenant", "faculty")])
      await assert.rejects(changeQuiz(who, { operation: "create", offering, title: "Not allowed", questions }), /unavailable|out of date|can do this/);
    await assert.rejects(changeQuiz(riya, { operation: "create", offering, title: "Bad", questions: [{ ...questions[1], answer: 2 }] }));
    quiz = await changeQuiz(riya, { operation: "create", offering, title: "Signals warm-up", questions });

    // A draft is invisible to students and cannot be attempted.
    assert.equal((await courseQuizzes(asha, offering)).length, 0);
    assert.equal(await quizDetail(asha, quiz), null);
    await assert.rejects(changeQuiz(asha, { operation: "attempt", quiz, answers: [1, 0] }), /unavailable|out of date|can do this/);
    await assert.rejects(changeQuiz(as("replacement", "faculty"), { operation: "publish", quiz }), /unavailable|out of date|can do this/);
    await changeQuiz(riya, { operation: "publish", quiz });
    await assert.rejects(changeQuiz(riya, { operation: "publish", quiz }), /unavailable|out of date|can do this/);

    // Before attempting, the student sees questions but not the answers.
    const fresh = (await quizDetail(asha, quiz))!;
    assert.deepEqual(fresh.questions.map(q => [q.answer, q.explanation]), [[null, null], [null, null]]);
    assert.equal((await quizDetail(riya, quiz))!.questions[0].answer, 1, "the teacher sees the answer key");

    // Students not on the course are refused; a short answer list is refused.
    await assert.rejects(changeQuiz(neel, { operation: "attempt", quiz, answers: [1, 0] }), /unavailable|out of date|can do this/);
    assert.equal(await quizDetail(neel, quiz), null);
    await assert.rejects(changeQuiz(asha, { operation: "attempt", quiz, answers: [1] }), /Answer every question/);

    const first = await changeQuiz(asha, { operation: "attempt", quiz, answers: [0, 0] });
    const review = (await quizDetail(asha, quiz, first))!;
    assert.deepEqual(review.result, { score: 1, total: 2 });
    assert.deepEqual(review.questions.map(q => [q.chosen, q.answer]), [[0, 1], [0, 0]]);
    assert.equal(review.questions[0].explanation, "Twice the highest frequency.");
    // Another student cannot open Asha's attempt: the answers stay hidden.
    assert.equal((await quizDetail(neel, quiz, first)), null);
    await changeQuiz(asha, { operation: "attempt", quiz, answers: [1, 0] });
    const [mine] = await courseQuizzes(asha, offering);
    assert.deepEqual([mine.best, mine.last, mine.attempts], [2, 2, 2]);
    const [theirs] = await courseQuizzes(riya, offering);
    assert.deepEqual([theirs.students, theirs.attempts, theirs.best], [1, 2, null], "teachers see counts, not a score of their own");

    // Withdrawn quizzes disappear for students.
    await changeQuiz(riya, { operation: "withdraw", quiz });
    assert.equal((await courseQuizzes(asha, offering)).length, 0);
    await assert.rejects(changeQuiz(asha, { operation: "attempt", quiz, answers: [1, 0] }), /unavailable|out of date|can do this/);

    const { rows } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3) ORDER BY action",
      [fixtures.institution, quiz, first]);
    assert.deepEqual([...new Set(rows.map(r => r.action))].sort(), ["quiz.attempt", "quiz.create", "quiz.publish", "quiz.withdraw"]);
  } finally {
    if (quiz) for (const table of ["quiz_attempt", "practice_question"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND quiz_id=$2`, [fixtures.institution, quiz]);
    if (quiz) await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [fixtures.institution, quiz]);
  }
});
