import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// PL-008: practice quizzes. Teachers on the course write and publish them; students on the course attempt them.
// Practice only: a score is private to the student and never becomes a mark.
const unavailable = () => new WorkflowError("This action is unavailable.");
const text = (max: number) => z.string().trim().min(1).max(max);
const question = z.object({
  prompt: text(1000),
  options: z.array(text(300)).min(2).max(5),
  answer: z.number().int().min(0),
  explanation: text(2000),
}).refine(q => q.answer < q.options.length, "The answer must be one of the options.");

const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), offering: z.uuid(), title: text(160), questions: z.array(question).min(1).max(30) }),
  z.object({ operation: z.literal("publish"), quiz: z.uuid() }),
  z.object({ operation: z.literal("withdraw"), quiz: z.uuid() }),
  z.object({ operation: z.literal("attempt"), quiz: z.uuid(), answers: z.array(z.number().int().min(0).max(4)).min(1).max(30) }),
]);

// Active roster of this role on the offering, locked with its membership for the transaction.
async function onRoster(client: PoolClient, scope: Scope, offering: string, role: "faculty" | "student") {
  if (scope.role !== role) throw unavailable();
  const { rowCount } = await client.query(`SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.account_id=$3 AND r.role=$4 AND r.ended_at IS NULL AND m.ended_at IS NULL
    FOR SHARE OF r,m`, [scope.institution, offering, scope.account, role]);
  if (!rowCount) throw unavailable();
}

async function quizFor(client: PoolClient, scope: Scope, quiz: string) {
  const { rows: [row] } = await client.query<{ offering_id: string; published_at: Date | null; withdrawn_at: Date | null }>(
    "SELECT offering_id,published_at,withdrawn_at FROM practice_quiz WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, quiz]);
  if (!row) throw unavailable();
  return row;
}

export async function changeQuiz(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  return transaction(async client => {
    let id: string;
    if (x.operation === "create") {
      await onRoster(client, scope, x.offering, "faculty");
      id = (await client.query<{ id: string }>("INSERT INTO practice_quiz (institution_id,offering_id,author_id,title) VALUES ($1,$2,$3,$4) RETURNING id",
        [scope.institution, x.offering, scope.account, x.title])).rows[0].id;
      for (const [i, q] of x.questions.entries())
        await client.query("INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [scope.institution, id, i + 1, q.prompt, q.options, q.answer, q.explanation]);
    } else if (x.operation === "attempt") {
      const quiz = await quizFor(client, scope, x.quiz);
      await onRoster(client, scope, quiz.offering_id, "student");
      if (!quiz.published_at || quiz.withdrawn_at) throw unavailable();
      const { rows: answers } = await client.query<{ answer: number }>(
        "SELECT answer FROM practice_question WHERE institution_id=$1 AND quiz_id=$2 ORDER BY position", [scope.institution, x.quiz]);
      if (answers.length !== x.answers.length) throw new WorkflowError("Answer every question before you check your answers.");
      const score = answers.filter((q, i) => q.answer === x.answers[i]).length;
      id = (await client.query<{ id: string }>("INSERT INTO quiz_attempt (institution_id,quiz_id,student_id,answers,score,total) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [scope.institution, x.quiz, scope.account, x.answers, score, answers.length])).rows[0].id;
    } else {
      const quiz = await quizFor(client, scope, x.quiz);
      await onRoster(client, scope, quiz.offering_id, "faculty");
      const ok = x.operation === "publish" ? !quiz.published_at && !quiz.withdrawn_at : !!quiz.published_at && !quiz.withdrawn_at;
      if (!ok) throw unavailable();
      await client.query(`UPDATE practice_quiz SET ${x.operation === "publish" ? "published_at" : "withdrawn_at"}=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
        [scope.institution, x.quiz]);
      id = x.quiz;
    }
    await audit(client, scope, id, `quiz.${x.operation}`);
    return id;
  });
}

export type QuizSummary = { id: string; title: string; questions: number; published_at: Date | null; withdrawn_at: Date | null;
  attempts: number; students: number; best: number | null; last: number | null };

/** Quizzes for one course. Teachers on it see every quiz with attempt counts; students on it see live quizzes and their own best score. */
export async function courseQuizzes(scope: Scope, offering: string): Promise<QuizSummary[]> {
  if (scope.role !== "faculty" && scope.role !== "student") return [];
  const { rows } = await db.query<QuizSummary>(`
    SELECT q.id,q.title,q.published_at,q.withdrawn_at,
      (SELECT count(*)::int FROM practice_question p WHERE (p.institution_id,p.quiz_id)=(q.institution_id,q.id)) AS questions,
      (SELECT count(*)::int FROM quiz_attempt a WHERE (a.institution_id,a.quiz_id)=(q.institution_id,q.id) AND ($3='faculty' OR a.student_id=$2)) AS attempts,
      (SELECT count(DISTINCT a.student_id)::int FROM quiz_attempt a WHERE (a.institution_id,a.quiz_id)=(q.institution_id,q.id) AND $3='faculty') AS students,
      (SELECT max(a.score) FROM quiz_attempt a WHERE (a.institution_id,a.quiz_id)=(q.institution_id,q.id) AND a.student_id=$2) AS best,
      (SELECT a.score FROM quiz_attempt a WHERE (a.institution_id,a.quiz_id)=(q.institution_id,q.id) AND a.student_id=$2 ORDER BY a.created_at DESC LIMIT 1) AS last
    FROM practice_quiz q
    WHERE q.institution_id=$1 AND q.offering_id=$4
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=q.institution_id AND r.offering_id=q.offering_id AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL)
      AND ($3='faculty' OR (q.published_at IS NOT NULL AND q.withdrawn_at IS NULL))
    ORDER BY q.created_at DESC`, [scope.institution, scope.account, scope.role, offering]);
  return rows;
}

export type QuizQuestion = { position: number; prompt: string; options: string[]; answer: number | null; explanation: string | null; chosen: number | null };

/**
 * One quiz for taking or reviewing. Students see answers and explanations only for an attempt of their own;
 * teachers on the course see the answer key.
 */
export async function quizDetail(scope: Scope, quiz: string, attempt?: string) {
  if (scope.role !== "faculty" && scope.role !== "student") return null;
  const { rows: [head] } = await db.query<{ id: string; title: string; offering_id: string; course: string; published_at: Date | null; withdrawn_at: Date | null }>(`
    SELECT q.id,q.title,q.offering_id,c.name AS course,q.published_at,q.withdrawn_at
    FROM practice_quiz q JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE q.institution_id=$1 AND q.id=$4
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=q.institution_id AND r.offering_id=q.offering_id AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL)
      AND ($3='faculty' OR (q.published_at IS NOT NULL AND q.withdrawn_at IS NULL))`, [scope.institution, scope.account, scope.role, quiz]);
  if (!head) return null;
  const mine = attempt && scope.role === "student" ? (await db.query<{ answers: number[]; score: number; total: number }>(
    "SELECT answers,score,total FROM quiz_attempt WHERE institution_id=$1 AND id=$2 AND quiz_id=$3 AND student_id=$4",
    [scope.institution, attempt, quiz, scope.account])).rows[0] ?? null : null;
  const reveal = scope.role === "faculty" || !!mine;
  const { rows } = await db.query<{ position: number; prompt: string; options: string[]; answer: number; explanation: string }>(
    "SELECT position,prompt,options,answer,explanation FROM practice_question WHERE institution_id=$1 AND quiz_id=$2 ORDER BY position", [scope.institution, quiz]);
  const questions: QuizQuestion[] = rows.map((q, i) => ({ position: q.position, prompt: q.prompt, options: q.options,
    answer: reveal ? q.answer : null, explanation: reveal ? q.explanation : null, chosen: mine ? mine.answers[i] ?? null : null }));
  return { ...head, questions, result: mine ? { score: mine.score, total: mine.total } : null };
}

export type QuizQuestionResult = { quiz_id: string; title: string; position: number; prompt: string; attempted: number; correct: number };

/**
 * Teachers on the course: for each question of its quizzes, how many students answered it on their first attempt and how
 * many of those were correct. Counts only; no student is named.
 */
export async function quizQuestionResults(scope: Scope, offering: string): Promise<QuizQuestionResult[]> {
  if (scope.role !== "faculty") return [];
  const { rows } = await db.query<QuizQuestionResult>(`
    WITH first AS (SELECT DISTINCT ON (a.quiz_id,a.student_id) a.quiz_id,a.answers FROM quiz_attempt a
      JOIN practice_quiz q ON (q.institution_id,q.id)=(a.institution_id,a.quiz_id)
      WHERE a.institution_id=$1 AND q.offering_id=$4 ORDER BY a.quiz_id,a.student_id,a.created_at,a.id)
    SELECT q.id AS quiz_id,q.title,p.position,p.prompt,
      (SELECT count(*)::int FROM first f WHERE f.quiz_id=q.id AND cardinality(f.answers)>=p.position) AS attempted,
      (SELECT count(*)::int FROM first f WHERE f.quiz_id=q.id AND f.answers[p.position]=p.answer) AS correct
    FROM practice_quiz q JOIN practice_question p ON (p.institution_id,p.quiz_id)=(q.institution_id,q.id)
    WHERE q.institution_id=$1 AND q.offering_id=$4
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=q.institution_id AND r.offering_id=q.offering_id AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL)
    ORDER BY q.created_at DESC,q.id,p.position`, [scope.institution, scope.account, scope.role, offering]);
  return rows;
}
