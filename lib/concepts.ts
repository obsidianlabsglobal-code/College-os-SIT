import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { notSuspendedSql } from "./suspension-sql";

// SA-019: concept-level evidence. Concepts sit under an approved course outcome and are named by a current teacher of the course,
// who tags practice-quiz questions with them. The only per-question results in the system are practice-quiz answers (graded work
// records one mark per submission), so concept evidence is practice evidence: never a grade, never used for attainment.
/** Fewer answers than this on a concept are flagged as too few to read much into. */
export const CONCEPT_MIN_ANSWERS = 5;
export const conceptLimits = [
  "Practice only: it comes from practice quizzes, which never become marks, and is not a grade.",
  "Only questions your teacher tagged with a concept count, so a concept may rest on a few questions.",
  `Every attempt counts, including repeats of the same quiz, so retries raise the number of answers. Fewer than ${CONCEPT_MIN_ANSWERS} answers is too few to read much into.`,
  "Withdrawn quizzes are left out. Graded assignments and tests have no per-question marks, so they are not part of this view.",
];
const unavailable = () => new WorkflowError("This action is unavailable.");

async function holds(client: PoolClient, scope: Scope, role: Scope["role"]) {
  return scope.role === role && !!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount;
}
const teachesCourse = (course: string) => `EXISTS (SELECT 1 FROM offering xo JOIN roster xr ON (xr.institution_id,xr.offering_id)=(xo.institution_id,xo.id)
  WHERE xo.institution_id=$1 AND xo.course_id=${course} AND xr.account_id=$2 AND xr.role='faculty' AND xr.ended_at IS NULL)`;
const headsCourse = (course: string) => `EXISTS (SELECT 1 FROM course hc JOIN membership hm ON hm.institution_id=hc.institution_id AND hm.department_id=hc.department_id
  WHERE hc.institution_id=$1 AND hc.id=${course} AND hm.account_id=$2 AND hm.role='hod' AND hm.ended_at IS NULL)`;

const conceptInput = z.object({ outcome: z.uuid(), name: z.string().trim().min(1).max(120), description: z.string().trim().max(300).optional() });
/** A current teacher of the course names a concept under one of its approved outcomes. */
export function addConcept(scope: Scope, raw: unknown) {
  const input = conceptInput.parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "faculty"))) throw unavailable();
    const { rows: [k] } = await client.query<{ ok: boolean }>(`SELECT ${teachesCourse("k.course_id")} AS ok FROM course_outcome k
      WHERE k.institution_id=$1 AND k.id=$3 AND k.state='approved' FOR SHARE`, [scope.institution, scope.account, input.outcome]);
    if (!k?.ok) throw new WorkflowError("Choose an approved outcome of a course you currently teach.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO course_concept (institution_id,course_outcome_id,name,description,created_by)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`, [scope.institution, input.outcome, input.name, input.description || null, scope.account]);
      await audit(client, scope, row.id, "concept.added");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This outcome already has a concept with that name.");
      throw error;
    }
  });
}

const decideInput = z.object({ concept: z.uuid(), decision: z.enum(["approved", "returned", "retired"]), reason: z.string().trim().min(1).max(500) });
/**
 * FC-008: the head of the course's department approves or returns a proposed concept with a reason, as for course outcomes (DH-013),
 * or retires an approved one. Only approved concepts can be used in graded question versions and composed drafts.
 */
export function decideConcept(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "hod"))) throw unavailable();
    const { rows: [k] } = await client.query<{ state: ConceptState; heads: boolean; outcome: string }>(`SELECT k.state,co.state AS outcome,${headsCourse("co.course_id")} AS heads
      FROM course_concept k JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id)
      WHERE k.institution_id=$1 AND k.id=$3 FOR UPDATE OF k`, [scope.institution, scope.account, input.concept]);
    if (!k?.heads) throw unavailable();
    if (input.decision === "retired") {
      if (k.state !== "approved") throw new WorkflowError("Only an approved concept can be retired.");
      await client.query("UPDATE course_concept SET state='retired',retired_by=$3,retired_at=clock_timestamp(),retire_reason=$4 WHERE institution_id=$1 AND id=$2",
        [scope.institution, input.concept, scope.account, input.reason]);
    } else {
      if (k.state !== "proposed") throw new WorkflowError("This concept is already decided.");
      if (input.decision === "approved" && k.outcome !== "approved") throw new WorkflowError("Its course outcome is no longer approved.");
      await client.query("UPDATE course_concept SET state=$3,decided_by=$4,decided_at=clock_timestamp(),reason=$5 WHERE institution_id=$1 AND id=$2",
        [scope.institution, input.concept, input.decision, scope.account, input.reason]);
    }
    await audit(client, scope, input.concept, `concept.${input.decision}`);
  });
}

const tagInput = z.object({ quiz: z.uuid(), position: z.coerce.number().int().min(1).max(30), concept: z.uuid(), tagged: z.boolean() });
/** A current teacher of the quiz's course offering tags (or untags) one of its questions with a concept of that course. */
export function tagPracticeQuestion(scope: Scope, raw: unknown) {
  const input = tagInput.parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "faculty"))) throw unavailable();
    const { rowCount } = await client.query(`SELECT 1 FROM practice_question p
      JOIN practice_quiz q ON (q.institution_id,q.id)=(p.institution_id,p.quiz_id)
      JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id)
      JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
      JOIN course_concept k ON k.institution_id=p.institution_id AND k.id=$5 AND ($6 OR k.state IN ('proposed','approved'))
      JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id) AND co.course_id=o.course_id AND co.state='approved'
      WHERE p.institution_id=$1 AND p.quiz_id=$3 AND p.position=$4 FOR SHARE OF r`, [scope.institution, scope.account, input.quiz, input.position, input.concept, !input.tagged]);
    if (!rowCount) throw new WorkflowError("Choose a concept of this course for a practice question you teach.");
    if (input.tagged) await client.query(`INSERT INTO practice_question_concept (institution_id,quiz_id,position,concept_id,tagged_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT DO NOTHING`, [scope.institution, input.quiz, input.position, input.concept, scope.account]);
    else await client.query("DELETE FROM practice_question_concept WHERE institution_id=$1 AND quiz_id=$2 AND position=$3 AND concept_id=$4",
      [scope.institution, input.quiz, input.position, input.concept]);
    await audit(client, scope, input.quiz, input.tagged ? "concept.question_tagged" : "concept.question_untagged");
  });
}

export const conceptStates = ["proposed", "approved", "returned", "retired"] as const;
export type ConceptState = (typeof conceptStates)[number];
export type Concept = { id: string; course_id: string; course: string; department_id: string; outcome_id: string; code: string; name: string; description: string | null;
  questions: number; state: ConceptState; reason: string | null; retire_reason: string | null; can_decide: boolean };
/** Concepts of courses the reader teaches (faculty), heads (HOD), or all (principal). */
export async function courseConcepts(scope: Scope) {
  return (await db.query<Concept>(`SELECT k.id,co.course_id,c.name AS course,c.department_id,co.id AS outcome_id,co.code,k.name,k.description,k.state,k.reason,k.retire_reason,
      (SELECT count(*)::int FROM practice_question_concept t WHERE (t.institution_id,t.concept_id)=(k.institution_id,k.id)) AS questions,
      ($3='hod' AND ${headsCourse("co.course_id")}) AS can_decide
    FROM course_concept k JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id) JOIN course c ON (c.institution_id,c.id)=(co.institution_id,co.course_id)
    WHERE k.institution_id=$1 AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
      AND ($3='principal' OR ($3='faculty' AND ${teachesCourse("co.course_id")}) OR ($3='hod' AND ${headsCourse("co.course_id")}))
    ORDER BY c.name,co.code,k.name`, [scope.institution, scope.account, scope.role])).rows;
}

export type TaggableQuestion = { quiz_id: string; quiz: string; course_id: string; offering: string; position: number; prompt: string; concepts: string[] };
/** Practice questions of offerings the teacher teaches, with their concept tags. */
export async function taggableQuestions(scope: Scope): Promise<TaggableQuestion[]> {
  if (scope.role !== "faculty") return [];
  return (await db.query<TaggableQuestion>(`SELECT q.id AS quiz_id,q.title AS quiz,o.course_id,c.name||' · '||s.name AS offering,p.position,p.prompt,
      coalesce((SELECT array_agg(t.concept_id::text ORDER BY t.concept_id) FROM practice_question_concept t WHERE (t.institution_id,t.quiz_id,t.position)=(p.institution_id,p.quiz_id,p.position)),'{}') AS concepts
    FROM practice_quiz q JOIN practice_question p ON (p.institution_id,p.quiz_id)=(q.institution_id,q.id)
    JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
    WHERE q.institution_id=$1 AND q.withdrawn_at IS NULL ORDER BY q.created_at DESC,q.id,p.position LIMIT 200`, [scope.institution, scope.account])).rows;
}

export type ConceptEvidence = { concept_id: string; course: string; code: string; concept: string; answers: number; correct: number; questions: number;
  quizzes: string[]; latest: Date; few: boolean };
/**
 * SA-019: the student's own answers to tagged practice questions, per concept, on published (not withdrawn) quizzes of courses they
 * are currently enrolled on. Every attempt counts. No other student's attempts are read.
 */
export async function myConceptEvidence(scope: Scope): Promise<ConceptEvidence[]> {
  if (scope.role !== "student") return [];
  const rows = (await db.query<Omit<ConceptEvidence, "few">>(`WITH mine AS (
      SELECT a.quiz_id,a.answers,a.created_at,q.title,q.offering_id FROM quiz_attempt a
      JOIN practice_quiz q ON (q.institution_id,q.id)=(a.institution_id,a.quiz_id) AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(q.institution_id,q.offering_id,a.student_id) AND r.role='student' AND r.ended_at IS NULL
      WHERE a.institution_id=$1 AND a.student_id=$2
        AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role='student' AND me.ended_at IS NULL))
    SELECT k.id AS concept_id,c.name AS course,co.code,k.name AS concept,count(*)::int AS answers,
      count(*) FILTER (WHERE m.answers[p.position]=p.answer)::int AS correct,count(DISTINCT (p.quiz_id,p.position))::int AS questions,
      array_agg(DISTINCT m.title ORDER BY m.title) AS quizzes,max(m.created_at) AS latest
    FROM mine m JOIN practice_question p ON p.institution_id=$1 AND p.quiz_id=m.quiz_id AND cardinality(m.answers)>=p.position
    JOIN practice_question_concept t ON (t.institution_id,t.quiz_id,t.position)=(p.institution_id,p.quiz_id,p.position)
    JOIN course_concept k ON (k.institution_id,k.id)=(t.institution_id,t.concept_id)
    JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id) AND co.state='approved'
    JOIN offering o ON (o.institution_id,o.id)=($1,m.offering_id) AND o.course_id=co.course_id
    JOIN course c ON (c.institution_id,c.id)=(co.institution_id,co.course_id)
    GROUP BY k.id,c.name,co.code,k.name ORDER BY c.name,co.code,k.name`, [scope.institution, scope.account])).rows;
  return rows.map(r => ({ ...r, few: r.answers < CONCEPT_MIN_ANSWERS }));
}

/** Minimum independent participants before class response counts are shown. A privacy guard, never an academic threshold. */
export const CLASS_CONCEPT_MIN_LEARNERS = 5;
export type ClassroomConceptEvidence = {
  concept_id: string; concept: string; course: string; outcome: string;
  learners: number | null; answers: number | null; correct: number | null;
  questions: number | null; quizzes: number | null;
};
/** Faculty-only formative evidence. Latest attempt per currently eligible learner/quiz; no student identifiers leave this query. */
export async function classroomConceptEvidence(scope: Scope, offering: string): Promise<ClassroomConceptEvidence[]> {
  if (scope.role !== "faculty") return [];
  z.uuid().parse(offering);
  const { rows } = await db.query<ClassroomConceptEvidence>(`WITH taught AS (
    SELECT o.id,o.course_id,c.name AS course FROM offering o
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
    WHERE o.institution_id=$1 AND o.id=$3
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=$1 AND r.offering_id=o.id AND r.account_id=$2 AND r.role='faculty'
          AND r.ended_at IS NULL AND m.ended_at IS NULL)
      AND ${notSuspendedSql("$1", "$2")}
  ), latest AS (
    SELECT DISTINCT ON (a.student_id,a.quiz_id) a.student_id,a.quiz_id,a.answers
    FROM quiz_attempt a JOIN practice_quiz q ON (q.institution_id,q.id)=(a.institution_id,a.quiz_id)
    JOIN taught o ON o.id=q.offering_id
    WHERE a.institution_id=$1 AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=$1 AND r.offering_id=q.offering_id AND r.account_id=a.student_id AND r.role='student'
          AND r.ended_at IS NULL AND m.ended_at IS NULL)
      AND ${notSuspendedSql("$1", "a.student_id")}
    ORDER BY a.student_id,a.quiz_id,a.created_at DESC,a.id DESC
  ), counts AS (
    SELECT t.concept_id,count(DISTINCT a.student_id)::int AS learners,count(*)::int AS answers,
      count(*) FILTER (WHERE a.answers[p.position]=p.answer)::int AS correct,
      count(DISTINCT (p.quiz_id,p.position))::int AS questions,count(DISTINCT p.quiz_id)::int AS quizzes
    FROM latest a JOIN practice_question p ON p.institution_id=$1 AND p.quiz_id=a.quiz_id AND cardinality(a.answers)>=p.position
    JOIN practice_question_concept t ON (t.institution_id,t.quiz_id,t.position)=(p.institution_id,p.quiz_id,p.position)
    GROUP BY t.concept_id
  ) SELECT k.id AS concept_id,k.name AS concept,o.course,co.code AS outcome,
    CASE WHEN n.learners >= $4 THEN n.learners END AS learners,
    CASE WHEN n.learners >= $4 THEN n.answers END AS answers,
    CASE WHEN n.learners >= $4 THEN n.correct END AS correct,
    CASE WHEN n.learners >= $4 THEN n.questions END AS questions,
    CASE WHEN n.learners >= $4 THEN n.quizzes END AS quizzes
    FROM taught o JOIN course_outcome co ON co.institution_id=$1 AND co.course_id=o.course_id AND co.state='approved'
    JOIN course_concept k ON (k.institution_id,k.course_outcome_id)=(co.institution_id,co.id)
    LEFT JOIN counts n ON n.concept_id=k.id
    ORDER BY CASE WHEN n.learners >= $4 THEN (n.answers-n.correct)::numeric/n.answers END DESC NULLS LAST,k.name,k.id`,
  [scope.institution, scope.account, offering, CLASS_CONCEPT_MIN_LEARNERS]);
  return rows;
}

export type TopicRow = { course_id: string; course: string; outcome_id: string; code: string; statement: string; concept_id: string | null; concept: string | null };
/** Bible p15 topic tree: approved outcomes and approved concepts of the courses the student is enrolled on now. */
export async function myTopicTree(scope: Scope): Promise<TopicRow[]> {
  if (scope.role !== "student") return [];
  return (await db.query<TopicRow>(`SELECT c.id AS course_id,c.name AS course,co.id AS outcome_id,co.code,co.statement,k.id AS concept_id,k.name AS concept
    FROM course_outcome co JOIN course c ON (c.institution_id,c.id)=(co.institution_id,co.course_id)
    LEFT JOIN course_concept k ON (k.institution_id,k.course_outcome_id)=(co.institution_id,co.id) AND k.state='approved'
    WHERE co.institution_id=$1 AND co.state='approved'
      AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role='student' AND me.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND o.course_id=co.course_id)
    ORDER BY c.name,co.code,k.name LIMIT 400`, [scope.institution, scope.account])).rows;
}
