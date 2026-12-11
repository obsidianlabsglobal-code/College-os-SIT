import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { measurableOffering } from "./course-delivery";
import { db, transaction } from "./db";
import { outcomeAttainmentWindows, type WindowAttainment } from "./outcomes";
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
  // PL Bible "attempt distribution": a student's own attempts at this quiz, oldest first (never anyone else's).
  const attempts = scope.role === "student" ? (await db.query<{ id: string; score: number; total: number; created_at: Date }>(
    "SELECT id,score,total,created_at FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2 AND student_id=$3 ORDER BY created_at LIMIT 50",
    [scope.institution, quiz, scope.account])).rows : [];
  return { ...head, questions, result: mine ? { score: mine.score, total: mine.total } : null, attempts };
}

// `topic` (AGFT-005) is the question-bank topic a teacher linked to the question, or null.
export type QuizQuestionResult = { quiz_id: string; title: string; position: number; prompt: string; attempted: number; correct: number; topic: string | null };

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
      (SELECT t.topic FROM practice_question_topic t WHERE (t.institution_id,t.quiz_id,t.position)=(p.institution_id,p.quiz_id,p.position)) AS topic,
      (SELECT count(*)::int FROM first f WHERE f.quiz_id=q.id AND cardinality(f.answers)>=p.position) AS attempted,
      (SELECT count(*)::int FROM first f WHERE f.quiz_id=q.id AND f.answers[p.position]=p.answer) AS correct
    FROM practice_quiz q JOIN practice_question p ON (p.institution_id,p.quiz_id)=(q.institution_id,q.id)
    WHERE q.institution_id=$1 AND q.offering_id=$4
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=q.institution_id AND r.offering_id=q.offering_id AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL)
    ORDER BY q.created_at DESC,q.id,p.position`, [scope.institution, scope.account, scope.role, offering]);
  return rows;
}

// ---- Aggregate readers for the invention lab (INV-003, INV-004, INV-013) ----
// Published practice quizzes in offerings the caller may measure (see measurableOffering). Expects $1..$3 and $4 = offering or null.
const measurableQuizzes = `SELECT q.institution_id,q.id,q.offering_id,q.title,q.created_at FROM practice_quiz q
  JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id)
  WHERE q.institution_id=$1 AND q.published_at IS NOT NULL AND ($4::uuid IS NULL OR q.offering_id=$4) AND ${measurableOffering("o")}`;
const accounts = z.array(z.string().min(1).max(100)).max(5000);

export type FirstTryQuestion = { offering_id: string; quiz_id: string; title: string; position: number; prompt: string; attempted: number; correct: number };
/**
 * For each question of published practice quizzes the caller may measure: how many students answered it on their first
 * attempt and how many of those were right. Optionally only the given students (an opt-in list). Counts only.
 */
export async function firstTryQuestions(scope: Scope, raw: { offering?: string; students?: string[] } = {}): Promise<FirstTryQuestion[]> {
  const offering = z.uuid().optional().parse(raw.offering), students = raw.students === undefined ? null : accounts.parse(raw.students);
  return (await db.query<FirstTryQuestion>(`WITH q AS (${measurableQuizzes}),
    first AS (SELECT DISTINCT ON (a.quiz_id,a.student_id) a.quiz_id,a.answers FROM quiz_attempt a JOIN q ON (q.institution_id,q.id)=(a.institution_id,a.quiz_id)
      WHERE ($5::text[] IS NULL OR a.student_id=ANY($5)) ORDER BY a.quiz_id,a.student_id,a.created_at,a.id)
    SELECT q.offering_id,q.id AS quiz_id,q.title,p.position,p.prompt,
      (SELECT count(*)::int FROM first f WHERE f.quiz_id=q.id AND cardinality(f.answers)>=p.position) AS attempted,
      (SELECT count(*)::int FROM first f WHERE f.quiz_id=q.id AND f.answers[p.position]=p.answer) AS correct
    FROM q JOIN practice_question p ON (p.institution_id,p.quiz_id)=(q.institution_id,q.id)
    ORDER BY q.offering_id,q.created_at,q.id,p.position`, [scope.institution, scope.account, scope.role, offering ?? null, students])).rows;
}

const recoveryInput = z.object({ offering: z.uuid().optional(), threshold: z.number().int().min(1).max(100), students: accounts }).strict();
export type RecoveryGroup = { pairs: number; students: number; outcome: Omit<WindowAttainment, "group"> };
export type PracticeRecovery = {
  quizzes: number; firstTries: number; excludedFirstTries: number; below: number;
  practised: RecoveryGroup & { recovered: number; missed: number; missedNowCorrect: number; gainPoints: number };
  usual: RecoveryGroup;
};
/**
 * INV-003: among the given (opted-in) students' first tries of published practice quizzes the caller may measure, those
 * below the threshold percentage, split into students who then tried the same questions again (targeted practice and
 * reassessment, judged on their latest try) and those who did not. Attainment of the course's approved outcomes on graded
 * work due after the low first try is counted for both groups under the outcome rule. Counts only; no one is named.
 */
export async function practiceRecovery(scope: Scope, raw: unknown): Promise<PracticeRecovery> {
  const input = recoveryInput.parse(raw);
  const { rows } = await db.query<{ offering_id: string; student_id: string; participant: boolean; total: number; first_score: number; first_at: Date;
    first_answers: number[]; last_answers: number[] | null; last_score: number | null; key: number[] }>(`WITH q AS (${measurableQuizzes}),
    t AS (SELECT a.quiz_id,a.student_id,a.answers,a.score,a.total,a.created_at,row_number() OVER w AS n,count(*) OVER (PARTITION BY a.quiz_id,a.student_id) AS tries
      FROM quiz_attempt a JOIN q ON (q.institution_id,q.id)=(a.institution_id,a.quiz_id) WINDOW w AS (PARTITION BY a.quiz_id,a.student_id ORDER BY a.created_at,a.id))
    SELECT q.offering_id,f.student_id,f.student_id=ANY($5) AS participant,f.total,f.score AS first_score,f.created_at AS first_at,f.answers AS first_answers,
      l.answers AS last_answers,l.score AS last_score,
      (SELECT array_agg(p.answer ORDER BY p.position) FROM practice_question p WHERE (p.institution_id,p.quiz_id)=(q.institution_id,q.id)) AS key
    FROM t f JOIN q ON q.id=f.quiz_id
    LEFT JOIN t l ON l.quiz_id=f.quiz_id AND l.student_id=f.student_id AND l.tries>1 AND l.n=l.tries
    WHERE f.n=1`, [scope.institution, scope.account, scope.role, input.offering ?? null, input.students]);
  const quizzes = (await db.query<{ n: number }>(`WITH q AS (${measurableQuizzes}) SELECT count(*)::int AS n FROM q`,
    [scope.institution, scope.account, scope.role, input.offering ?? null])).rows[0].n;
  const result: PracticeRecovery = { quizzes, firstTries: 0, excludedFirstTries: 0, below: 0,
    practised: { pairs: 0, students: 0, recovered: 0, missed: 0, missedNowCorrect: 0, gainPoints: 0, outcome: { assessed: 0, attained: 0, students: 0 } },
    usual: { pairs: 0, students: 0, outcome: { assessed: 0, attained: 0, students: 0 } } };
  const people = new Map<string, { offering: string; student: string; since: Date; practised: boolean }>();
  for (const row of rows) {
    if (!row.participant) { result.excludedFirstTries++; continue; }
    result.firstTries++;
    if (100 * row.first_score / row.total >= input.threshold) continue;
    result.below++;
    const practised = row.last_answers !== null && row.last_score !== null;
    if (practised) {
      const missed = Array.from(row.key.keys()).filter(i => row.first_answers[i] !== row.key[i]);
      result.practised.pairs++;
      result.practised.missed += missed.length;
      result.practised.missedNowCorrect += missed.filter(i => row.last_answers![i] === row.key[i]).length;
      result.practised.gainPoints += 100 * (row.last_score! - row.first_score) / row.total;
      if (100 * row.last_score! / row.total >= input.threshold) result.practised.recovered++;
    } else result.usual.pairs++;
    const key = `${row.offering_id}|${row.student_id}`, seen = people.get(key);
    if (!seen) people.set(key, { offering: row.offering_id, student: row.student_id, since: row.first_at, practised });
    else { seen.practised ||= practised; if (row.first_at < seen.since) seen.since = row.first_at; }
  }
  const groups = [...people.values()];
  result.practised.students = groups.filter(g => g.practised).length;
  result.usual.students = groups.length - result.practised.students;
  for (const row of await outcomeAttainmentWindows(scope, groups.map(g => ({ group: g.practised ? "practised" : "usual", offering: g.offering, student: g.student, from: g.since, until: null })))) {
    const { group, ...counts } = row;
    if (group === "practised" || group === "usual") result[group].outcome = counts;
  }
  return result;
}

const rateWindows = z.array(z.object({ group: z.string().min(1).max(40), offering: z.uuid(), from: z.date().nullable(), until: z.date().nullable() }).strict()).max(2000);
export type FirstTryRate = { group: string; tries: number; answers: number; correct: number };
/** INV-013: first tries of published practice quizzes per group of windows (an offering the caller may measure, first try in [from, until)). Counts only. */
export async function firstTryRates(scope: Scope, raw: unknown): Promise<FirstTryRate[]> {
  const windows = rateWindows.parse(raw);
  if (!windows.length) return [];
  return (await db.query<FirstTryRate>(`WITH q AS (${measurableQuizzes}),
    first AS (SELECT DISTINCT ON (a.quiz_id,a.student_id) q.offering_id,a.score,a.total,a.created_at FROM quiz_attempt a JOIN q ON (q.institution_id,q.id)=(a.institution_id,a.quiz_id)
      ORDER BY a.quiz_id,a.student_id,a.created_at,a.id),
    w AS (SELECT * FROM unnest($5::text[],$6::uuid[],$7::timestamptz[],$8::timestamptz[]) AS w(grp,offering,since,until))
    SELECT w.grp AS "group",count(f.*)::int AS tries,coalesce(sum(f.total),0)::int AS answers,coalesce(sum(f.score),0)::int AS correct
    FROM w LEFT JOIN first f ON f.offering_id=w.offering AND (w.since IS NULL OR f.created_at >= w.since) AND (w.until IS NULL OR f.created_at < w.until)
    GROUP BY w.grp ORDER BY w.grp`, [scope.institution, scope.account, scope.role, null, windows.map(w => w.group), windows.map(w => w.offering),
    windows.map(w => w.from), windows.map(w => w.until)])).rows;
}

export type MyTopicPractice = { topic: string; questions: number; answered: number; wrong: number; quizzes: { id: string; title: string }[] };
/**
 * AGST-004: for a student on the course, each question-bank topic that teachers linked to questions of published practice
 * quizzes, with how many of those questions the student answered on their latest try of each quiz and how many were wrong.
 * Own answers only; nothing about other students.
 */
export async function myTopicPractice(scope: Scope, offering: string): Promise<MyTopicPractice[]> {
  if (scope.role !== "student") return [];
  return (await db.query<MyTopicPractice>(`
    WITH latest AS (SELECT DISTINCT ON (a.quiz_id) a.quiz_id,a.answers FROM quiz_attempt a
      WHERE a.institution_id=$1 AND a.student_id=$2 ORDER BY a.quiz_id,a.created_at DESC,a.id DESC)
    SELECT t.topic,count(*)::int AS questions,
      count(*) FILTER (WHERE cardinality(l.answers)>=p.position)::int AS answered,
      count(*) FILTER (WHERE cardinality(l.answers)>=p.position AND l.answers[p.position]<>p.answer)::int AS wrong,
      jsonb_agg(DISTINCT jsonb_build_object('id',q.id,'title',q.title)) AS quizzes
    FROM practice_quiz q
    JOIN practice_question p ON (p.institution_id,p.quiz_id)=(q.institution_id,q.id)
    JOIN practice_question_topic t ON (t.institution_id,t.quiz_id,t.position)=(p.institution_id,p.quiz_id,p.position)
    LEFT JOIN latest l ON l.quiz_id=q.id
    WHERE q.institution_id=$1 AND q.offering_id=$3 AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=q.institution_id AND r.offering_id=q.offering_id AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL)
    GROUP BY t.topic ORDER BY t.topic`, [scope.institution, scope.account, offering])).rows;
}
