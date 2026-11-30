import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// PL-003: guided (Socratic) questions. A teacher on the course writes a sequence of guiding questions for a topic; each
// step lists the key points a good answer covers and the phrases that count as covering each one. A student on the course
// answers one step at a time and sees, after each answer, which key points it covered and which it missed (a reasoning
// gap), with the teacher's hint. Checking is phrase matching, not judgement: a phrase counts only when no negation ("not",
// "no", "never", "without", "isn't" ...) stands in the three words before it, and a paraphrase the teacher did not list is not
// recognized, so the teacher's key points and hints carry the teaching. Answers stay private to the student; teachers see counts.

const unavailable = () => new WorkflowError("This action is unavailable.");
const text = (max: number) => z.string().trim().min(1).max(max);
const point = z.object({ label: text(200), phrases: z.array(text(60)).min(1).max(8) });
const step = z.object({ prompt: text(1000), hint: text(1000), points: z.array(point).min(1).max(6) });
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), offering: z.uuid(), topic: text(160), intro: z.string().trim().max(1000).optional(), steps: z.array(step).min(1).max(12) }),
  z.object({ operation: z.literal("publish"), set: z.uuid() }),
  z.object({ operation: z.literal("withdraw"), set: z.uuid() }),
  z.object({ operation: z.literal("start"), set: z.uuid() }),
  z.object({ operation: z.literal("answer"), attempt: z.uuid(), position: z.number().int().min(1).max(12), answer: text(2000) }),
]);

const stem = (word: string) => word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
/** Lower-case words with accents and punctuation removed and a plural "s" dropped, so "Base cases" matches "base case". */
export function words(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/n['\u2019]t\b/g, " not").replace(/\bcannot\b/g, "can not")
    .split(/[^a-z0-9+#]+/).filter(Boolean).map(stem);
}
const negations = new Set(["not", "no", "never", "without", "neither", "nor", "none"]);
/** True when the phrase's words appear together, in order, in the answer, with no negation in the three words before them. */
export function covers(answer: string[], phrase: string) {
  const p = words(phrase);
  if (!p.length) return false;
  for (let i = 0; i + p.length <= answer.length; i++)
    if (p.every((w, j) => answer[i + j] === w) && !answer.slice(Math.max(0, i - 3), i).some(w => negations.has(w))) return true;
  return false;
}
/** Key points covered and missed by an answer, by point number. */
export function checkAnswer(answer: string, points: { point: number; phrases: string[] }[]) {
  const tokens = words(answer);
  const covered = points.filter(p => p.phrases.some(phrase => covers(tokens, phrase))).map(p => p.point);
  return { covered, missed: points.map(p => p.point).filter(n => !covered.includes(n)) };
}

async function onRoster(client: PoolClient, scope: Scope, offering: string, role: "faculty" | "student") {
  if (scope.role !== role) throw unavailable();
  const { rowCount } = await client.query(`SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.account_id=$3 AND r.role=$4 AND r.ended_at IS NULL AND m.ended_at IS NULL
    FOR SHARE OF r,m`, [scope.institution, offering, scope.account, role]);
  if (!rowCount) throw unavailable();
}
async function setFor(client: PoolClient, scope: Scope, set: string) {
  const { rows: [row] } = await client.query<{ offering_id: string; steps: number; published_at: Date | null; withdrawn_at: Date | null }>(
    "SELECT offering_id,steps,published_at,withdrawn_at FROM guided_set WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, set]);
  if (!row) throw unavailable();
  return row;
}

export type GuidedResult = { id: string; covered?: number[]; missed?: number[]; finished?: boolean };

export async function changeGuidedSet(scope: Scope, raw: unknown): Promise<GuidedResult> {
  const x = input.parse(raw);
  return transaction(async client => {
    let result: GuidedResult;
    if (x.operation === "create") {
      await onRoster(client, scope, x.offering, "faculty");
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO guided_set (institution_id,offering_id,author_id,topic,intro,steps)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, x.offering, scope.account, x.topic, x.intro || null, x.steps.length]);
      for (const [i, s] of x.steps.entries()) {
        await client.query("INSERT INTO guided_step (institution_id,set_id,position,prompt,hint) VALUES ($1,$2,$3,$4,$5)", [scope.institution, row.id, i + 1, s.prompt, s.hint]);
        for (const [j, p] of s.points.entries())
          await client.query("INSERT INTO guided_key_point (institution_id,set_id,position,point,label,phrases) VALUES ($1,$2,$3,$4,$5,$6)",
            [scope.institution, row.id, i + 1, j + 1, p.label, p.phrases]);
      }
      result = { id: row.id };
    } else if (x.operation === "publish" || x.operation === "withdraw") {
      const set = await setFor(client, scope, x.set);
      await onRoster(client, scope, set.offering_id, "faculty");
      if (x.operation === "publish" ? set.published_at || set.withdrawn_at : !set.published_at || set.withdrawn_at)
        throw new WorkflowError(x.operation === "publish" ? "These guided questions are already published." : "Only published guided questions can be withdrawn.");
      await client.query(`UPDATE guided_set SET ${x.operation === "publish" ? "published_at" : "withdrawn_at"}=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
        [scope.institution, x.set]);
      result = { id: x.set };
    } else if (x.operation === "start") {
      const set = await setFor(client, scope, x.set);
      await onRoster(client, scope, set.offering_id, "student");
      if (!set.published_at || set.withdrawn_at) throw unavailable();
      const { rows: [open] } = await client.query<{ id: string }>(`SELECT id FROM guided_attempt WHERE institution_id=$1 AND set_id=$2 AND student_id=$3 AND finished_at IS NULL`,
        [scope.institution, x.set, scope.account]);
      // Starting again while an attempt is open continues that attempt; nothing new is recorded.
      if (open) return { id: open.id };
      result = { id: (await client.query<{ id: string }>("INSERT INTO guided_attempt (institution_id,set_id,student_id) VALUES ($1,$2,$3) RETURNING id",
        [scope.institution, x.set, scope.account])).rows[0].id };
    } else {
      const { rows: [attempt] } = await client.query<{ set_id: string; answered: number; finished_at: Date | null }>(
        "SELECT set_id,answered,finished_at FROM guided_attempt WHERE institution_id=$1 AND id=$2 AND student_id=$3 FOR UPDATE",
        [scope.institution, x.attempt, scope.account]);
      if (!attempt) throw unavailable();
      const set = await setFor(client, scope, attempt.set_id);
      await onRoster(client, scope, set.offering_id, "student");
      if (!set.published_at || set.withdrawn_at) throw unavailable();
      if (attempt.finished_at) throw new WorkflowError("This attempt is finished. Start again to answer the questions afresh.");
      if (x.position !== attempt.answered + 1) throw new WorkflowError("This step was already answered or is not open yet. Refresh to see the current step.");
      const { rows: points } = await client.query<{ point: number; phrases: string[] }>(
        "SELECT point,phrases FROM guided_key_point WHERE institution_id=$1 AND set_id=$2 AND position=$3 ORDER BY point", [scope.institution, attempt.set_id, x.position]);
      const { covered, missed } = checkAnswer(x.answer, points);
      await client.query("INSERT INTO guided_response (institution_id,attempt_id,position,answer,covered,missed) VALUES ($1,$2,$3,$4,$5,$6)",
        [scope.institution, x.attempt, x.position, x.answer, covered, missed]);
      const finished = x.position === set.steps;
      await client.query(`UPDATE guided_attempt SET answered=$3,finished_at=CASE WHEN $4 THEN clock_timestamp() END WHERE institution_id=$1 AND id=$2`,
        [scope.institution, x.attempt, x.position, finished]);
      result = { id: x.attempt, covered, missed, finished };
    }
    await audit(client, scope, result.id, `guided.${x.operation}`, x.operation === "answer" ? x.position : undefined);
    return result;
  });
}

const rostered = `EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
  WHERE r.institution_id=g.institution_id AND r.offering_id=g.offering_id AND r.account_id=$2 AND r.role=$3 AND $3 IN ('student','faculty')
    AND r.ended_at IS NULL AND m.ended_at IS NULL)`;

export type GuidedSummary = { id: string; topic: string; steps: number; published_at: Date | null; withdrawn_at: Date | null;
  students: number; finished: number; mine: "not started" | "in progress" | "finished" };

/** Guided question sets of one course: all for its teachers (with counts), live ones for its students (with their own progress). */
export async function guidedSets(scope: Scope, offering: string): Promise<GuidedSummary[]> {
  if (scope.role !== "faculty" && scope.role !== "student") return [];
  return (await db.query<GuidedSummary>(`SELECT g.id,g.topic,g.steps,g.published_at,g.withdrawn_at,
      CASE WHEN $3='faculty' THEN (SELECT count(DISTINCT a.student_id)::int FROM guided_attempt a WHERE (a.institution_id,a.set_id)=(g.institution_id,g.id)) ELSE 0 END AS students,
      CASE WHEN $3='faculty' THEN (SELECT count(*)::int FROM guided_attempt a WHERE (a.institution_id,a.set_id)=(g.institution_id,g.id) AND a.finished_at IS NOT NULL) ELSE 0 END AS finished,
      CASE WHEN EXISTS (SELECT 1 FROM guided_attempt a WHERE (a.institution_id,a.set_id)=(g.institution_id,g.id) AND a.student_id=$2 AND a.finished_at IS NULL) THEN 'in progress'
        WHEN EXISTS (SELECT 1 FROM guided_attempt a WHERE (a.institution_id,a.set_id)=(g.institution_id,g.id) AND a.student_id=$2) THEN 'finished' ELSE 'not started' END AS mine
    FROM guided_set g WHERE g.institution_id=$1 AND g.offering_id=$4 AND ${rostered}
      AND ($3='faculty' OR (g.published_at IS NOT NULL AND g.withdrawn_at IS NULL))
    ORDER BY (g.withdrawn_at IS NOT NULL),g.created_at DESC,g.id`, [scope.institution, scope.account, scope.role, offering])).rows;
}

export type GuidedPoint = { point: number; label: string; phrases: string[] | null; state: "covered" | "missed" | null; missedBy: number | null };
export type GuidedStep = { position: number; prompt: string; hint: string | null; answer: string | null; points: GuidedPoint[] };
export type GuidedDetail = { id: string; topic: string; intro: string | null; offering_id: string; course: string; steps: number;
  published_at: Date | null; withdrawn_at: Date | null; attempt: { id: string; answered: number; finished: boolean } | null;
  shown: GuidedStep[]; gaps: { position: number; label: string }[]; attempts: { id: string; started_at: Date; finished: boolean; gaps: number }[];
  responses: number };

/**
 * One guided set. Teachers on the course see every step with its key points, phrases and hints, and for each key point how
 * many answers missed it (counts only). A student sees answered steps with their own answers, the covered and missed key
 * points and the hint where something was missed, and the next open step's question only; later steps stay hidden.
 */
export async function guidedSetDetail(scope: Scope, set: string, attemptId?: string): Promise<GuidedDetail | null> {
  if (scope.role !== "faculty" && scope.role !== "student") return null;
  const { rows: [head] } = await db.query<Omit<GuidedDetail, "attempt" | "shown" | "gaps" | "attempts" | "responses">>(`SELECT g.id,g.topic,g.intro,g.offering_id,c.name AS course,
      g.steps,g.published_at,g.withdrawn_at FROM guided_set g JOIN offering o ON (o.institution_id,o.id)=(g.institution_id,g.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE g.institution_id=$1 AND g.id=$4 AND ${rostered} AND ($3='faculty' OR (g.published_at IS NOT NULL AND g.withdrawn_at IS NULL))`,
  [scope.institution, scope.account, scope.role, set]);
  if (!head) return null;
  const { rows: steps } = await db.query<{ position: number; prompt: string; hint: string }>(
    "SELECT position,prompt,hint FROM guided_step WHERE institution_id=$1 AND set_id=$2 ORDER BY position", [scope.institution, set]);
  const { rows: points } = await db.query<{ position: number; point: number; label: string; phrases: string[]; missed_by: number; responses: number }>(`SELECT k.position,k.point,k.label,k.phrases,
      (SELECT count(*)::int FROM guided_response r JOIN guided_attempt a ON (a.institution_id,a.id)=(r.institution_id,r.attempt_id)
        WHERE a.institution_id=k.institution_id AND a.set_id=k.set_id AND r.position=k.position AND k.point=ANY(r.missed)) AS missed_by,
      (SELECT count(*)::int FROM guided_response r JOIN guided_attempt a ON (a.institution_id,a.id)=(r.institution_id,r.attempt_id)
        WHERE a.institution_id=k.institution_id AND a.set_id=k.set_id AND r.position=k.position) AS responses
    FROM guided_key_point k WHERE k.institution_id=$1 AND k.set_id=$2 ORDER BY k.position,k.point`, [scope.institution, set]);
  if (scope.role === "faculty") return { ...head, attempt: null, gaps: [], attempts: [],
    responses: points.filter(p => p.point === 1).reduce((sum, p) => sum + p.responses, 0),
    shown: steps.map(s => ({ position: s.position, prompt: s.prompt, hint: s.hint, answer: null,
      points: points.filter(p => p.position === s.position).map(p => ({ point: p.point, label: p.label, phrases: p.phrases, state: null, missedBy: p.missed_by })) })) };

  const { rows: attempts } = await db.query<{ id: string; answered: number; started_at: Date; finished_at: Date | null; gaps: number }>(`SELECT a.id,a.answered,a.started_at,a.finished_at,
      (SELECT coalesce(sum(cardinality(r.missed)),0)::int FROM guided_response r WHERE (r.institution_id,r.attempt_id)=(a.institution_id,a.id)) AS gaps
    FROM guided_attempt a WHERE a.institution_id=$1 AND a.set_id=$2 AND a.student_id=$3 ORDER BY a.started_at DESC,a.id LIMIT 10`, [scope.institution, set, scope.account]);
  const chosen = attemptId ? attempts.find(a => a.id === attemptId) ?? null : attempts.find(a => !a.finished_at) ?? null;
  const { rows: responses } = chosen ? await db.query<{ position: number; answer: string; covered: number[]; missed: number[] }>(
    "SELECT position,answer,covered,missed FROM guided_response WHERE institution_id=$1 AND attempt_id=$2 ORDER BY position", [scope.institution, chosen.id]) : { rows: [] };
  const answered = new Map(responses.map(r => [r.position, r]));
  const shown: GuidedStep[] = [];
  for (const s of steps) {
    const response = answered.get(s.position);
    if (!response) {
      // Only the next open step is shown, without its key points.
      if (chosen && !chosen.finished_at && s.position === chosen.answered + 1) shown.push({ position: s.position, prompt: s.prompt, hint: null, answer: null, points: [] });
      break;
    }
    shown.push({ position: s.position, prompt: s.prompt, hint: response.missed.length ? s.hint : null, answer: response.answer,
      points: points.filter(p => p.position === s.position).map(p => ({ point: p.point, label: p.label, phrases: null,
        state: response.covered.includes(p.point) ? "covered" : "missed", missedBy: null })) });
  }
  const gaps = shown.flatMap(s => s.points.filter(p => p.state === "missed").map(p => ({ position: s.position, label: p.label })));
  return { ...head, shown, gaps, responses: 0,
    attempt: chosen ? { id: chosen.id, answered: chosen.answered, finished: !!chosen.finished_at } : null,
    attempts: attempts.map(a => ({ id: a.id, started_at: a.started_at, finished: !!a.finished_at, gaps: a.gaps })) };
}
