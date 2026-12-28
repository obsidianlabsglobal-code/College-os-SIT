import { z } from "zod";
import { audit, createAssignment, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// FC-009: a teacher's versioned question bank, private or shared with a department they teach in.
// FC-008: each version names the approved course outcomes it assesses; a composed draft cites each question's version and
// outcomes, states marks per outcome, and is tagged with the outcomes of its own course so attainment (FC-014) uses it.
// FC-008 concepts: a version may also name approved concepts (finer than outcomes, each under one approved outcome); a composed draft
// lists every approved concept of its course with the marks it gives it, zero meaning not assessed, recorded with the draft.
const unavailable = stale;
const teachesIn = `SELECT DISTINCT c.department_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
  WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL`;

export type QuestionOutcome = { id: string; code: string; course_id: string; course: string };
export type QuestionConcept = { id: string; name: string; code: string; outcome_id: string; course_id: string; course: string; state: string };
export type BankQuestion = { id: string; topic: string; visibility: "private" | "department"; owner: string; mine: boolean; department: string;
  version: number; prompt: string; marks: number; difficulty: Difficulty | null; outcomes: QuestionOutcome[]; concepts: QuestionConcept[] };
// AGFT-002: the teacher's own judgement of a version's difficulty; null when not recorded.
export const difficulties = ["easy", "medium", "hard"] as const;
export type Difficulty = (typeof difficulties)[number];

/** Own questions, and department-shared questions in departments the caller currently teaches in. */
export async function bankQuestions(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<BankQuestion>(`SELECT q.id,q.topic,q.visibility,u.name AS owner,q.owner_id=$2 AS mine,d.name AS department,v.version,v.prompt,v.marks,v.difficulty,
      (SELECT coalesce(json_agg(json_build_object('id',k.id,'code',k.code,'course_id',k.course_id,'course',c.name) ORDER BY c.name,k.code),'[]')
        FROM bank_question_outcome t JOIN course_outcome k ON (k.institution_id,k.id)=(t.institution_id,t.course_outcome_id)
        JOIN course c ON (c.institution_id,c.id)=(k.institution_id,k.course_id)
        WHERE (t.institution_id,t.question_id,t.version)=(q.institution_id,q.id,v.version)) AS outcomes,
      (SELECT coalesce(json_agg(json_build_object('id',k.id,'name',k.name,'code',co.code,'outcome_id',co.id,'course_id',co.course_id,'course',c.name,'state',k.state)
          ORDER BY c.name,co.code,k.name),'[]')
        FROM bank_question_concept t JOIN course_concept k ON (k.institution_id,k.id)=(t.institution_id,t.concept_id)
        JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id)
        JOIN course c ON (c.institution_id,c.id)=(co.institution_id,co.course_id)
        WHERE (t.institution_id,t.question_id,t.version)=(q.institution_id,q.id,v.version)) AS concepts
    FROM bank_question q JOIN "user" u ON u.id=q.owner_id JOIN department d ON (d.institution_id,d.id)=(q.institution_id,q.department_id)
    JOIN LATERAL (SELECT version,prompt,marks,difficulty FROM bank_question_version x WHERE (x.institution_id,x.question_id)=(q.institution_id,q.id) ORDER BY version DESC LIMIT 1) v ON true
    WHERE q.institution_id=$1 AND q.department_id IN (${teachesIn}) AND (q.owner_id=$2 OR q.visibility='department')
    ORDER BY q.topic,q.id`, [scope.institution, scope.account])).rows;
}

export async function bankDepartments(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1 AND d.id IN (${teachesIn}) ORDER BY d.name`,
    [scope.institution, scope.account])).rows;
}

const saveInput = z.object({ question: z.uuid().optional(), department: z.uuid().optional(), topic: z.string().trim().min(1).max(120).optional(),
  visibility: z.enum(["private", "department"]).optional(), prompt: z.string().trim().min(1).max(4000), marks: z.coerce.number().int().min(1).max(100),
  difficulty: z.union([z.literal("").transform(() => undefined), z.enum(difficulties)]).optional(),
  outcomes: z.array(z.uuid()).max(10).default([]), concepts: z.array(z.uuid()).max(20).default([]) });
/** Create a question, or add a new version of one you own. Earlier versions stay as they were. */
export async function saveQuestion(scope: Scope, raw: unknown) {
  const input = saveInput.parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    let id = input.question;
    if (id) {
      const { rowCount } = await client.query(`SELECT 1 FROM bank_question WHERE institution_id=$1 AND id=$3 AND owner_id=$2 AND department_id IN (${teachesIn}) FOR UPDATE`,
        [scope.institution, scope.account, id]);
      if (!rowCount) throw unavailable();
      if (input.visibility) await client.query("UPDATE bank_question SET visibility=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, id, input.visibility]);
    } else {
      if (!input.department || !input.topic) throw new WorkflowError("Choose a department and enter a topic.");
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO bank_question (institution_id,owner_id,department_id,topic,visibility)
        SELECT $1,$2,$3,$4,$5 WHERE $3::uuid IN (${teachesIn}) RETURNING id`,
      [scope.institution, scope.account, input.department, input.topic, input.visibility ?? "private"]);
      if (!row) throw new WorkflowError("Choose a department you currently teach in.");
      id = row.id;
    }
    const { rows: [v] } = await client.query<{ version: number }>(`INSERT INTO bank_question_version (institution_id,question_id,version,prompt,marks,difficulty)
      SELECT $1,$2,coalesce(max(version),0)+1,$3,$4,$5 FROM bank_question_version WHERE institution_id=$1 AND question_id=$2 RETURNING version`,
    [scope.institution, id, input.prompt, input.marks, input.difficulty ?? null]);
    const concepts = [...new Set(input.concepts)];
    let conceptOutcomes: string[] = [];
    if (concepts.length) {
      // Approved concepts, under approved outcomes, of a course in the question's department that the author currently teaches.
      const { rowCount } = await client.query(`INSERT INTO bank_question_concept (institution_id,question_id,version,concept_id)
        SELECT k.institution_id,q.id,$4,k.id FROM bank_question q JOIN course_concept k ON k.institution_id=q.institution_id AND k.state='approved'
        JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id) AND co.state='approved'
        JOIN course c ON (c.institution_id,c.id)=(co.institution_id,co.course_id) AND c.department_id=q.department_id
        WHERE q.institution_id=$1 AND q.id=$3 AND k.id=ANY($5::uuid[]) AND EXISTS (SELECT 1 FROM offering xo
          JOIN roster xr ON (xr.institution_id,xr.offering_id)=(xo.institution_id,xo.id)
          WHERE xo.institution_id=$1 AND xo.course_id=co.course_id AND xr.account_id=$2 AND xr.role='faculty' AND xr.ended_at IS NULL)
        RETURNING concept_id`, [scope.institution, scope.account, id, v.version, concepts]);
      if (rowCount !== concepts.length) throw new WorkflowError("Choose approved concepts of a course you teach in this question’s department.");
      conceptOutcomes = (await client.query<{ outcome: string }>("SELECT DISTINCT course_outcome_id AS outcome FROM course_concept WHERE institution_id=$1 AND id=ANY($2::uuid[])",
        [scope.institution, concepts])).rows.map(r => r.outcome);
    }
    // A concept sits under one outcome, so a version that assesses a concept also assesses that outcome.
    const outcomes = [...new Set([...input.outcomes, ...conceptOutcomes])];
    if (outcomes.length) {
      // Approved outcomes of a course in the question's department that the author currently teaches.
      const { rowCount } = await client.query(`INSERT INTO bank_question_outcome (institution_id,question_id,version,course_outcome_id)
        SELECT k.institution_id,q.id,$4,k.id FROM bank_question q JOIN course_outcome k ON k.institution_id=q.institution_id AND k.state='approved'
        JOIN course c ON (c.institution_id,c.id)=(k.institution_id,k.course_id) AND c.department_id=q.department_id
        WHERE q.institution_id=$1 AND q.id=$3 AND k.id=ANY($5::uuid[]) AND EXISTS (SELECT 1 FROM offering xo
          JOIN roster xr ON (xr.institution_id,xr.offering_id)=(xo.institution_id,xo.id)
          WHERE xo.institution_id=$1 AND xo.course_id=k.course_id AND xr.account_id=$2 AND xr.role='faculty' AND xr.ended_at IS NULL)`,
      [scope.institution, scope.account, id, v.version, outcomes]);
      if (rowCount !== outcomes.length) throw new WorkflowError("Choose approved outcomes of a course you teach in this question’s department.");
    }
    await audit(client, scope, id!, "question.saved", v.version);
    return { question: id!, version: v.version };
  });
}

const composeInput = z.object({ offering: z.uuid(), title: z.string().trim().min(1).max(160), deadline: z.string(), questions: z.array(z.uuid()).min(1).max(50) });
/** FC-008 slice: a draft assignment whose instructions are the selected questions' current versions, with total marks. */
export async function composeAssessment(scope: Scope, raw: unknown) {
  const input = composeInput.parse(raw);
  const visible = new Map((await bankQuestions(scope)).map(q => [q.id, q]));
  const chosen = [...new Set(input.questions)].map(id => visible.get(id));
  if (chosen.some(q => !q)) throw new WorkflowError("Choose questions from your bank or your department’s shared bank.");
  // A department's shared questions stay in that department: they go only into offerings of a course it owns.
  const shared = chosen.filter(q => !q!.mine).map(q => q!.id);
  if (shared.length) {
    const { rowCount } = await db.query(`SELECT 1 FROM bank_question q JOIN offering o ON o.institution_id=q.institution_id AND o.id=$3
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE q.institution_id=$1 AND q.id=ANY($2::uuid[]) AND q.department_id<>c.department_id`, [scope.institution, shared, input.offering]);
    if (rowCount) throw new WorkflowError("Shared questions from another department cannot be used in this course.");
  }
  // Outcomes count only when they belong to the chosen offering's course; createAssignment re-checks they are still approved.
  const { rows: [course] } = await db.query<{ course_id: string }>("SELECT course_id FROM offering WHERE institution_id=$1 AND id=$2", [scope.institution, input.offering]);
  const own = (q: BankQuestion) => q.outcomes.filter(o => o.course_id === course?.course_id);
  // Every approved concept of the course, each with the marks the chosen questions give it (zero: not assessed).
  const { rows: courseConcepts } = await db.query<{ id: string; name: string; code: string }>(`SELECT k.id,k.name,co.code FROM course_concept k
    JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id) AND co.state='approved'
    WHERE k.institution_id=$1 AND co.course_id=$2 AND k.state='approved' ORDER BY co.code,lower(k.name),k.id`, [scope.institution, course?.course_id ?? null]);
  const conceptMarks = courseConcepts.map(k => ({ ...k, marks: chosen.filter(q => q!.concepts.some(c => c.id === k.id)).reduce((sum, q) => sum + q!.marks, 0) }));
  const covered = conceptMarks.filter(k => k.marks > 0), missed = conceptMarks.filter(k => !k.marks);
  const conceptSummary = [...covered.map(k => `${k.name} (${k.code}) ${k.marks} marks`),
    ...(missed.length ? [`not assessed: ${missed.map(k => `${k.name} (${k.code})`).join(", ")}`] : [])].join(" · ");
  const coverage = new Map<string, number>();
  for (const q of chosen) for (const o of own(q!)) coverage.set(o.code, (coverage.get(o.code) ?? 0) + q!.marks);
  const unaligned = chosen.filter(q => !own(q!).length).reduce((sum, q) => sum + q!.marks, 0);
  const summary = [...[...coverage].sort(([a], [b]) => a.localeCompare(b)).map(([code, marks]) => `${code} ${marks} marks`),
    ...(unaligned ? [`not aligned to an outcome ${unaligned} marks`] : [])].join(" · ");
  const ownConcepts = (q: BankQuestion) => q.concepts.filter(c => courseConcepts.some(k => k.id === c.id));
  const description = [...chosen.map((q, n) => `${n + 1}. ${q!.prompt} (${q!.marks} marks · bank: ${q!.topic} v${q!.version}${own(q!).length ? ` · ${own(q!).map(o => o.code).join(", ")}` : ""}${
    ownConcepts(q!).length ? ` · concepts: ${ownConcepts(q!).map(c => c.name).join(", ")}` : ""})`),
  ...(conceptMarks.length ? [`Concept coverage: ${conceptSummary}`] : []),
  `Outcome coverage: ${summary}`].join("\n\n");
  return createAssignment(scope, { offering: input.offering, title: input.title, description, deadline: input.deadline,
    marks: chosen.reduce((sum, q) => sum + q!.marks, 0), file: null, outcomes: [...new Set(chosen.flatMap(q => own(q!).map(o => o.id)))],
    concepts: conceptMarks.map(k => ({ id: k.id, marks: k.marks })) });
}

export type AssessmentConcept = { concept_id: string; concept: string; code: string; marks: number; state: string };
/** FC-008: the marks a draft gives each approved concept of its course, as recorded when it was composed, for a current teacher of it. */
export async function assessmentConcepts(scope: Scope, assignment: string): Promise<AssessmentConcept[]> {
  if (scope.role !== "faculty" || !z.uuid().safeParse(assignment).success) return [];
  return (await db.query<AssessmentConcept>(`SELECT k.id AS concept_id,k.name AS concept,co.code,t.marks,k.state FROM assessment_concept t
    JOIN assignment a ON (a.institution_id,a.id)=(t.institution_id,t.assignment_id)
    JOIN roster r ON (r.institution_id,r.offering_id)=(a.institution_id,a.offering_id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
    JOIN course_concept k ON (k.institution_id,k.id)=(t.institution_id,t.concept_id)
    JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id)
    WHERE t.institution_id=$1 AND t.assignment_id=$3 ORDER BY t.marks=0,co.code,lower(k.name),k.id`, [scope.institution, scope.account, assignment])).rows;
}

export type LadderQuestion = { id: string; department_id: string; topic: string; version: number; prompt: string; marks: number };
/**
 * Invention lab (INV-004): current versions of bank questions released for use. Faculty see what bankQuestions shows them
 * (their own and their departments' shared questions); a head of department sees the shared questions of departments
 * they head; the office and principal see every shared question. Authors are not returned.
 */
export async function bankLadderQuestions(scope: Scope) {
  if (!["faculty", "hod", "admin", "principal"].includes(scope.role)) return [];
  return (await db.query<LadderQuestion>(`SELECT q.id,q.department_id,q.topic,v.version,v.prompt,v.marks FROM bank_question q
    JOIN LATERAL (SELECT version,prompt,marks,difficulty FROM bank_question_version x WHERE (x.institution_id,x.question_id)=(q.institution_id,q.id) ORDER BY version DESC LIMIT 1) v ON true
    JOIN membership me ON me.institution_id=q.institution_id AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL
    WHERE q.institution_id=$1 AND (
      ($3='faculty' AND q.department_id IN (${teachesIn}) AND (q.owner_id=$2 OR q.visibility='department'))
      OR ($3='hod' AND q.visibility='department' AND q.department_id=me.department_id)
      OR ($3 IN ('admin','principal') AND q.visibility='department'))
    GROUP BY q.id,q.department_id,q.topic,v.version,v.prompt,v.marks
    ORDER BY q.department_id,q.topic,v.marks,q.id`, [scope.institution, scope.account, scope.role])).rows;
}

const topicLink = z.object({ quiz: z.uuid(), position: z.coerce.number().int().min(1).max(30), topic: z.string().trim().max(120) }).strict();
/**
 * AGFT-005: a current teacher of the quiz's course links one practice question to a topic of a bank question they can read
 * (their own or shared in a department they teach in), or clears the link with an empty topic.
 */
export async function linkQuizTopic(scope: Scope, raw: unknown) {
  const input = topicLink.parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    const { rowCount } = await client.query(`SELECT 1 FROM practice_question p
      JOIN practice_quiz q ON (q.institution_id,q.id)=(p.institution_id,p.quiz_id)
      JOIN roster r ON (r.institution_id,r.offering_id)=(q.institution_id,q.offering_id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
      JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
      WHERE p.institution_id=$1 AND p.quiz_id=$3 AND p.position=$4 FOR SHARE OF r,m`, [scope.institution, scope.account, input.quiz, input.position]);
    if (!rowCount) throw unavailable();
    if (!input.topic) await client.query("DELETE FROM practice_question_topic WHERE institution_id=$1 AND quiz_id=$2 AND position=$3", [scope.institution, input.quiz, input.position]);
    else {
      const { rows: [bank] } = await client.query<{ topic: string }>(`SELECT q.topic FROM bank_question q WHERE q.institution_id=$1 AND lower(q.topic)=lower($3)
        AND q.department_id IN (${teachesIn}) AND (q.owner_id=$2 OR q.visibility='department') ORDER BY q.topic LIMIT 1`, [scope.institution, scope.account, input.topic]);
      if (!bank) throw new WorkflowError("Choose a topic from your question bank.");
      await client.query(`INSERT INTO practice_question_topic (institution_id,quiz_id,position,topic,tagged_by) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (institution_id,quiz_id,position) DO UPDATE SET topic=EXCLUDED.topic,tagged_by=EXCLUDED.tagged_by,tagged_at=clock_timestamp()`,
      [scope.institution, input.quiz, input.position, bank.topic, scope.account]);
    }
    await audit(client, scope, input.quiz, input.topic ? "quiz.topic_linked" : "quiz.topic_unlinked", input.position);
  });
}

/** AGFT-005: the bank topic linked to each question of a quiz, for a current teacher of its course. */
export async function quizTopics(scope: Scope, quiz: string) {
  if (scope.role !== "faculty") return new Map<number, string>();
  const { rows } = await db.query<{ position: number; topic: string }>(`SELECT t.position,t.topic FROM practice_question_topic t
    JOIN practice_quiz q ON (q.institution_id,q.id)=(t.institution_id,t.quiz_id)
    JOIN roster r ON (r.institution_id,r.offering_id)=(q.institution_id,q.offering_id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
    WHERE t.institution_id=$1 AND t.quiz_id=$3`, [scope.institution, scope.account, quiz]);
  return new Map(rows.map(row => [row.position, row.topic]));
}
