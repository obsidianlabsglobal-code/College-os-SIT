import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { lockStudent, unavailable } from "./learning-access";
import { ATTAIN_PERCENT, myOutcomeEvidenceDetail } from "./outcomes";
import type { Scope } from "./scope";

// PL-013 (see INV-003): learning recovery. A teacher of the course tags a practice quiz with the approved course outcomes it
// practises. A student picks an outcome where their own evidence is below the attainment line, practises teacher-written
// questions from those quizzes, then reassesses on different questions from the same pool. Before and after are recorded
// privately for the student. Nothing here writes a mark, a grade or a quiz attempt.
export const RECOVERY_LINE = ATTAIN_PERCENT;
const MAX_STAGE = 10;

const liveQuiz = (quiz: string) => `EXISTS (SELECT 1 FROM practice_quiz lq WHERE lq.institution_id=$1 AND lq.id=${quiz} AND lq.published_at IS NOT NULL AND lq.withdrawn_at IS NULL)`;
const onRoster = (offering: string) => `EXISTS (SELECT 1 FROM roster rr JOIN membership rm USING (institution_id,account_id,role)
  WHERE rr.institution_id=$1 AND rr.offering_id=${offering} AND rr.account_id=$2 AND rr.role='student' AND rr.ended_at IS NULL AND rm.ended_at IS NULL)`;

// ---- Teacher: which outcomes a practice quiz practises ----

/** A current teacher of the quiz's course offering tags it with an approved outcome of that course, or clears the tag. */
export async function tagQuizOutcome(scope: Scope, raw: unknown) {
  const x = z.object({ quiz: z.uuid(), outcome: z.uuid(), tagged: z.boolean() }).parse(raw);
  if (scope.role !== "faculty") throw unavailable();
  return transaction(async client => {
    const { rowCount } = await client.query(`SELECT 1 FROM practice_quiz q JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id)
      JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
      JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
      JOIN course_outcome k ON k.institution_id=o.institution_id AND k.course_id=o.course_id AND k.id=$4 AND k.state='approved'
      WHERE q.institution_id=$1 AND q.id=$3 FOR SHARE OF r,m`, [scope.institution, scope.account, x.quiz, x.outcome]);
    if (!rowCount) throw new WorkflowError("Choose an approved outcome of this course for a quiz you teach.");
    if (x.tagged) await client.query(`INSERT INTO practice_quiz_outcome (institution_id,quiz_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [scope.institution, x.quiz, x.outcome, scope.account]);
    else await client.query("DELETE FROM practice_quiz_outcome WHERE institution_id=$1 AND quiz_id=$2 AND course_outcome_id=$3", [scope.institution, x.quiz, x.outcome]);
    await audit(client, scope, x.quiz, x.tagged ? "quiz.outcome_tagged" : "quiz.outcome_untagged");
  });
}

/** Teachers of the quiz's offering: the course's approved outcomes and whether this quiz practises each. */
export async function quizOutcomeTags(scope: Scope, quiz: string) {
  if (scope.role !== "faculty" || !z.uuid().safeParse(quiz).success) return [];
  return (await db.query<{ id: string; code: string; statement: string; tagged: boolean }>(`SELECT k.id,k.code,k.statement,
      EXISTS (SELECT 1 FROM practice_quiz_outcome t WHERE t.institution_id=q.institution_id AND t.quiz_id=q.id AND t.course_outcome_id=k.id) AS tagged
    FROM practice_quiz q JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id)
    JOIN course_outcome k ON k.institution_id=o.institution_id AND k.course_id=o.course_id AND k.state='approved'
    WHERE q.institution_id=$1 AND q.id=$3
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role) WHERE r.institution_id=$1 AND r.offering_id=o.id
        AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL)
    ORDER BY k.code`, [scope.institution, scope.account, quiz])).rows;
}

// ---- Student: gaps ----

export type RecoveryGap = { offering_id: string; outcome_id: string; course: string; code: string; statement: string;
  assessment_percent: number | null; quiz_percent: number | null; source: "assessment" | "quiz"; before: number; pool: number; open: string | null };

/**
 * The student's own outcomes below the attainment line, from published marks on tagged assessments or, failing that, from
 * their latest attempt on each live practice quiz tagged with the outcome. `pool` counts the teacher-written questions available.
 */
export async function recoveryGaps(scope: Scope): Promise<RecoveryGap[]> {
  if (scope.role !== "student") return [];
  const [assessed, rows] = await Promise.all([myOutcomeEvidenceDetail(scope), db.query<{ offering_id: string; outcome_id: string; course: string; code: string; statement: string;
    quiz_percent: number | null; pool: number; open: string | null }>(`
    SELECT o.id AS offering_id,k.id AS outcome_id,c.name AS course,k.code,k.statement,
      (SELECT round(100.0*sum(a.score)/sum(a.total))::int FROM practice_quiz_outcome t
        JOIN practice_quiz q ON (q.institution_id,q.id)=(t.institution_id,t.quiz_id) AND q.offering_id=o.id AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
        JOIN LATERAL (SELECT x.score,x.total FROM quiz_attempt x WHERE (x.institution_id,x.quiz_id)=(q.institution_id,q.id) AND x.student_id=$2
          ORDER BY x.created_at DESC,x.id LIMIT 1) a ON true
        WHERE t.institution_id=$1 AND t.course_outcome_id=k.id) AS quiz_percent,
      (SELECT count(*)::int FROM practice_quiz_outcome t
        JOIN practice_quiz q ON (q.institution_id,q.id)=(t.institution_id,t.quiz_id) AND q.offering_id=o.id AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
        JOIN practice_question p ON (p.institution_id,p.quiz_id)=(q.institution_id,q.id)
        WHERE t.institution_id=$1 AND t.course_outcome_id=k.id) AS pool,
      (SELECT lr.id FROM learning_recovery lr WHERE lr.institution_id=$1 AND lr.student_id=$2 AND lr.offering_id=o.id AND lr.course_outcome_id=k.id
        AND lr.state IN ('practising','reassessing')) AS open
    FROM roster r JOIN membership m USING (institution_id,account_id,role)
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN course_outcome k ON k.institution_id=o.institution_id AND k.course_id=o.course_id AND k.state='approved'
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL
    ORDER BY c.name,k.code`, [scope.institution, scope.account])]);
  const marks = new Map(assessed.map(e => [`${e.offering_id}:${e.outcome_id}`, e]));
  return rows.rows.flatMap(row => {
    const a = marks.get(`${row.offering_id}:${row.outcome_id}`);
    const assessment_percent = a ? a.percent : null;
    const lowMarks = !!a && !a.attained, lowQuiz = row.quiz_percent !== null && row.quiz_percent < RECOVERY_LINE;
    if (!lowMarks && !lowQuiz) return [];
    const source = lowMarks ? "assessment" as const : "quiz" as const;
    return [{ ...row, assessment_percent, source, before: source === "assessment" ? assessment_percent! : row.quiz_percent! }];
  });
}

// ---- Student: practise and reassess ----

const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("start"), offering: z.uuid(), outcome: z.uuid() }),
  z.object({ operation: z.literal("practice"), recovery: z.uuid(), answers: z.array(z.number().int().min(-1).max(4)).min(1).max(MAX_STAGE) }),
  z.object({ operation: z.literal("reassess"), recovery: z.uuid(), answers: z.array(z.number().int().min(-1).max(4)).min(1).max(MAX_STAGE) }),
  z.object({ operation: z.literal("stop"), recovery: z.uuid() }),
]);
export type RecoveryChange = z.input<typeof input>;

export async function changeRecovery(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "student") throw unavailable();
  const gap = x.operation === "start" ? (await recoveryGaps(scope)).find(g => g.offering_id === x.offering && g.outcome_id === x.outcome) : null;
  return transaction(async client => {
    await lockStudent(client, scope);
    const args = [scope.institution, scope.account];
    if (x.operation === "start") {
      if (!gap) throw new WorkflowError(`Choose an outcome on one of your courses where your evidence is below ${RECOVERY_LINE}%.`);
      if (gap.open) throw new WorkflowError("You already have a recovery practice open for this outcome.");
      const { rowCount } = await client.query(`SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$3 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE`,
        [...args, x.offering]);
      if (!rowCount) throw unavailable();
      let id: string;
      try {
        id = (await client.query<{ id: string }>(`INSERT INTO learning_recovery (institution_id,student_id,offering_id,course_outcome_id,gap_source,before_percent)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [...args, x.offering, x.outcome, gap.source, gap.before])).rows[0].id;
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError("You already have a recovery practice open for this outcome.");
        throw error;
      }
      // Deterministic per recovery: a different recovery on the same outcome draws the questions in a different order.
      const { rows: pool } = await client.query<{ quiz_id: string; position: number }>(`SELECT DISTINCT p.quiz_id,p.position,md5($2::text||p.quiz_id::text||p.position) AS draw
        FROM practice_quiz_outcome t JOIN practice_quiz q ON (q.institution_id,q.id)=(t.institution_id,t.quiz_id)
          AND q.offering_id=$3 AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
        JOIN practice_question p ON (p.institution_id,p.quiz_id)=(q.institution_id,q.id)
        WHERE t.institution_id=$1 AND t.course_outcome_id=$4 ORDER BY draw LIMIT ${2 * MAX_STAGE}`, [scope.institution, id, x.offering, x.outcome]);
      if (pool.length < 2) throw new WorkflowError("Your teacher has not added enough practice questions for this outcome yet.");
      const practice = Math.ceil(pool.length / 2);
      for (const [n, q] of pool.entries())
        await client.query(`INSERT INTO learning_recovery_item (institution_id,recovery_id,stage,ordinal,quiz_id,position) VALUES ($1,$2,$3,$4,$5,$6)`,
          [scope.institution, id, n < practice ? "practice" : "reassess", n < practice ? n + 1 : n - practice + 1, q.quiz_id, q.position]);
      await audit(client, scope, id, "recovery.start");
      return id;
    }
    const { rows: [row] } = await client.query<{ state: string; offering_id: string }>(`SELECT state,offering_id FROM learning_recovery
      WHERE institution_id=$1 AND student_id=$2 AND id=$3 FOR UPDATE`, [...args, x.recovery]);
    if (!row) throw unavailable();
    if (x.operation === "stop") {
      if (row.state !== "practising" && row.state !== "reassessing") throw unavailable();
      await client.query("UPDATE learning_recovery SET state='stopped',stopped_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [scope.institution, x.recovery]);
      await audit(client, scope, x.recovery, "recovery.stop");
      return x.recovery;
    }
    const stage = x.operation;
    if (row.state !== (stage === "practice" ? "practising" : "reassessing")) throw unavailable();
    const { rowCount } = await client.query(`SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$3 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE`,
      [...args, row.offering_id]);
    if (!rowCount) throw unavailable();
    const { rows: items } = await client.query<{ ordinal: number; answer: number; options: number; live: boolean }>(`SELECT i.ordinal,p.answer,cardinality(p.options) AS options,
        ${liveQuiz("i.quiz_id")} AS live
      FROM learning_recovery_item i JOIN practice_question p ON (p.institution_id,p.quiz_id,p.position)=(i.institution_id,i.quiz_id,i.position)
      WHERE i.institution_id=$1 AND i.recovery_id=$2 AND i.stage=$3 ORDER BY i.ordinal`, [scope.institution, x.recovery, stage]);
    if (items.some(i => !i.live)) throw new WorkflowError("A question in this practice was withdrawn by your teacher. Stop this practice and start a new one.");
    if (items.length !== x.answers.length || x.answers.some((a, n) => a < 0 || a >= items[n].options))
      throw new WorkflowError("Answer every question before you check your answers.");
    for (const [n, item] of items.entries())
      await client.query("UPDATE learning_recovery_item SET chosen=$4 WHERE institution_id=$1 AND recovery_id=$2 AND stage=$3 AND ordinal=$5",
        [scope.institution, x.recovery, stage, x.answers[n], item.ordinal]);
    const score = items.filter((item, n) => item.answer === x.answers[n]).length;
    if (stage === "practice") await client.query(`UPDATE learning_recovery SET state='reassessing',practice_score=$3,practice_total=$4,practised_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2`, [scope.institution, x.recovery, score, items.length]);
    else await client.query(`UPDATE learning_recovery SET state='completed',after_score=$3,after_total=$4,completed_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2`, [scope.institution, x.recovery, score, items.length]);
    await audit(client, scope, x.recovery, `recovery.${stage}`);
    return x.recovery;
  });
}

export type RecoverySummary = { id: string; offering_id: string; outcome_id: string; course: string; code: string; statement: string; state: "practising" | "reassessing" | "completed" | "stopped";
  gap_source: "assessment" | "quiz"; before_percent: number; practice_score: number | null; practice_total: number | null;
  after_score: number | null; after_total: number | null; after_percent: number | null; started_at: Date; completed_at: Date | null };

const summary = `SELECT lr.id,lr.offering_id,lr.course_outcome_id AS outcome_id,c.name AS course,k.code,k.statement,lr.state,lr.gap_source,lr.before_percent,
    lr.practice_score,lr.practice_total,lr.after_score,lr.after_total,
    CASE WHEN lr.after_total IS NULL THEN NULL ELSE round(100.0*lr.after_score/lr.after_total)::int END AS after_percent,lr.started_at,lr.completed_at
  FROM learning_recovery lr JOIN course_outcome k ON (k.institution_id,k.id)=(lr.institution_id,lr.course_outcome_id)
  JOIN offering o ON (o.institution_id,o.id)=(lr.institution_id,lr.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  WHERE lr.institution_id=$1 AND lr.student_id=$2
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)`;

/** The student's own recovery records, newest first. Only the student can read them. */
export async function myRecoveries(scope: Scope): Promise<RecoverySummary[]> {
  if (scope.role !== "student") return [];
  return (await db.query<RecoverySummary>(`${summary} ORDER BY lr.started_at DESC,lr.id LIMIT 50`, [scope.institution, scope.account])).rows;
}

export type RecoveryQuestion = { stage: "practice" | "reassess"; ordinal: number; prompt: string; options: string[]; chosen: number | null;
  answer: number | null; explanation: string | null };

/**
 * One of the student's own recoveries, while they are still on the course. Practice answers and explanations show once the
 * practice is checked; reassessment questions appear only after practice and their answers only after the reassessment.
 */
export async function recoveryDetail(scope: Scope, id: string) {
  if (scope.role !== "student" || !z.uuid().safeParse(id).success) return null;
  const { rows: [head] } = await db.query<RecoverySummary>(`${summary} AND lr.id=$3 AND ${onRoster("lr.offering_id")}`, [scope.institution, scope.account, id]);
  if (!head) return null;
  const { rows } = await db.query<{ stage: "practice" | "reassess"; ordinal: number; prompt: string; options: string[]; chosen: number | null; answer: number; explanation: string }>(`
    SELECT i.stage,i.ordinal,p.prompt,p.options,i.chosen,p.answer,p.explanation FROM learning_recovery_item i
    JOIN practice_question p ON (p.institution_id,p.quiz_id,p.position)=(i.institution_id,i.quiz_id,i.position)
    WHERE i.institution_id=$1 AND i.recovery_id=$2 ORDER BY i.stage,i.ordinal`, [scope.institution, id]);
  const reveal = (stage: string) => stage === "practice" ? head.practice_score !== null : head.after_score !== null;
  const questions: RecoveryQuestion[] = rows
    .filter(q => q.stage === "practice" || head.practice_score !== null)
    .filter(q => head.state !== "stopped" || q.chosen !== null)
    .map(q => ({ stage: q.stage, ordinal: q.ordinal, prompt: q.prompt, options: q.options, chosen: q.chosen,
      answer: reveal(q.stage) ? q.answer : null, explanation: reveal(q.stage) ? q.explanation : null }));
  return { ...head, practice: questions.filter(q => q.stage === "practice"), reassess: questions.filter(q => q.stage === "reassess") };
}
