import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { istToday, lockStudent, unavailable } from "./learning-access";
import { ATTAIN_PERCENT, myOutcomeEvidenceDetail } from "./outcomes";
import type { Scope } from "./scope";

// PL-006: revision scheduled against the student's own evidence. Suggestions come only from what NEXUS already holds about the
// caller and has released to them: their latest try of each live (published, not withdrawn) practice quiz, and their published
// marks on assessments tagged with an approved course outcome. Only courses they are still on count. A suggestion goes away
// when newer evidence reaches the line; a session planned from it then reads "Evidence improved". Nobody else reads any of it.
export const REVISION_LINE = ATTAIN_PERCENT;
const MAX_SUGGESTIONS = 20;

type Queryable = Pick<PoolClient, "query">;
const noteDate = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const below = (score: string, total: string) => `${score}*100 < ${total}*${REVISION_LINE}`;
const onCourse = (offering: string) => `EXISTS (SELECT 1 FROM roster xr JOIN membership xm USING (institution_id,account_id,role)
  WHERE xr.institution_id=$1 AND xr.offering_id=${offering} AND xr.account_id=$2 AND xr.role='student' AND xr.ended_at IS NULL AND xm.ended_at IS NULL)`;
const liveQuiz = (quiz: string) => `EXISTS (SELECT 1 FROM practice_quiz xq WHERE xq.institution_id=$1 AND xq.id=${quiz}
  AND xq.published_at IS NOT NULL AND xq.withdrawn_at IS NULL)`;

export type RevisionSuggestion = {
  key: string; kind: "quiz" | "outcome"; offering_id: string; course: string; title: string; detail: string | null;
  percent: number; evidence: string; topic: string; attempt_id: string | null; outcome_id: string | null;
  planned: { id: string; day: string; start: string }[];
};

type WeakAttempt = { attempt_id: string; quiz_id: string; title: string; offering_id: string; course: string; score: number; total: number; created_at: Date };

/** The caller's latest try of each live practice quiz on a course they are on, where that try is below the line. */
async function weakAttempts(q: Queryable, scope: Scope) {
  return (await q.query<WeakAttempt>(`WITH latest AS (
      SELECT DISTINCT ON (a.quiz_id) a.id,a.quiz_id,a.score,a.total,a.created_at FROM quiz_attempt a
      WHERE a.institution_id=$1 AND a.student_id=$2 ORDER BY a.quiz_id,a.created_at DESC,a.id DESC)
    SELECT l.id AS attempt_id,q.id AS quiz_id,q.title,q.offering_id,c.name AS course,l.score,l.total,l.created_at
    FROM latest l JOIN practice_quiz q ON (q.institution_id,q.id)=($1,l.quiz_id) AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
    JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE ${below("l.score", "l.total")} AND ${onCourse("q.offering_id")}
    ORDER BY l.score::float8/l.total,l.created_at DESC,l.id LIMIT ${MAX_SUGGESTIONS}`, [scope.institution, scope.account])).rows;
}

const quizEvidence = (a: WeakAttempt) =>
  `You missed ${a.total - a.score} of ${a.total} question${a.total === 1 ? "" : "s"} in your last try of the practice quiz "${a.title}" (${a.course}) on ${noteDate.format(a.created_at)}.`;
const outcomeEvidence = (e: { code: string; course: string; percent: number }) =>
  `Your published marks on ${e.code} in ${e.course} add up to ${e.percent}%, below the ${REVISION_LINE}% line.`;
const cut = (value: string, max: number) => value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

async function suggestionsFor(q: Queryable, scope: Scope): Promise<Omit<RevisionSuggestion, "planned">[]> {
  const [attempts, outcomes] = await Promise.all([weakAttempts(q, scope), myOutcomeEvidenceDetail(scope)]);
  const fromMarks = outcomes.filter(e => !e.attained).map(e => ({ key: `outcome:${e.offering_id}:${e.outcome_id}`, kind: "outcome" as const,
    offering_id: e.offering_id, course: e.course, title: e.code, detail: e.statement, percent: e.percent, evidence: outcomeEvidence(e),
    topic: cut(`Revise ${e.code}: ${e.course}`, 120), attempt_id: null, outcome_id: e.outcome_id }));
  const fromQuizzes = attempts.map(a => ({ key: `quiz:${a.quiz_id}`, kind: "quiz" as const, offering_id: a.offering_id, course: a.course, title: a.title,
    detail: null, percent: Math.round(100 * a.score / a.total), evidence: quizEvidence(a), topic: cut(`Revise: ${a.title}`, 120),
    attempt_id: a.attempt_id, outcome_id: null }));
  return [...fromMarks, ...fromQuizzes].sort((x, y) => x.percent - y.percent || x.course.localeCompare(y.course) || x.title.localeCompare(y.title))
    .slice(0, MAX_SUGGESTIONS);
}

/** Student only: revision suggestions from their own released evidence, weakest first, with any sessions already planned for each. */
export async function revisionSuggestions(scope: Scope): Promise<RevisionSuggestion[]> {
  if (scope.role !== "student") return [];
  const list = await suggestionsFor(db, scope);
  if (!list.length) return [];
  const { rows } = await db.query<{ id: string; day: string; start: string; quiz_id: string | null; offering_id: string; outcome_id: string | null }>(`
    SELECT b.id,to_char(b.day,'YYYY-MM-DD') AS day,to_char(b.starts_at,'HH24:MI') AS start,a.quiz_id,b.evidence_offering_id AS offering_id,b.evidence_outcome_id AS outcome_id
    FROM study_block b LEFT JOIN quiz_attempt a ON (a.institution_id,a.student_id,a.id)=(b.institution_id,b.student_id,b.evidence_attempt_id)
    WHERE b.institution_id=$1 AND b.student_id=$2 AND b.evidence_kind IS NOT NULL AND b.removed_at IS NULL AND b.done_at IS NULL AND b.day >= ${istToday}
    ORDER BY b.day,b.starts_at,b.id`, [scope.institution, scope.account]);
  return list.map(s => ({ ...s, planned: rows.filter(b => s.kind === "quiz" ? b.quiz_id !== null && s.key === `quiz:${b.quiz_id}`
    : b.outcome_id !== null && s.key === `outcome:${b.offering_id}:${b.outcome_id}`).map(b => ({ id: b.id, day: b.day, start: b.start })) }));
}

const key = z.union([
  z.string().regex(/^quiz:/).transform(v => v.split(":")).pipe(z.tuple([z.literal("quiz"), z.uuid()])),
  z.string().regex(/^outcome:/).transform(v => v.split(":")).pipe(z.tuple([z.literal("outcome"), z.uuid(), z.uuid()])),
]);
const scheduleInput = z.object({
  evidence: key,
  day: z.iso.date(),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  minutes: z.number().int().min(15).max(240),
  topic: z.string().trim().min(1).max(120).optional(),
  goal: z.uuid().optional(),
});

/**
 * The student puts one of their current suggestions into their study plan, optionally for one of their open goals. The evidence is
 * re-read inside the transaction, so a suggestion that has gone (improved, withdrawn quiz, left course) cannot be scheduled.
 */
export async function scheduleRevision(scope: Scope, raw: unknown) {
  const x = scheduleInput.parse(raw);
  if (scope.role !== "student") throw unavailable();
  const wanted = x.evidence.join(":");
  return transaction(async client => {
    await lockStudent(client, scope);
    const found = (await suggestionsFor(client, scope)).find(s => s.key === wanted);
    if (!found) throw new WorkflowError("This suggestion is no longer in your results. Refresh to see your current suggestions.");
    const args = [scope.institution, scope.account];
    // Hold the course place (and the quiz's release) for the rest of the transaction.
    const { rowCount } = await client.query(`SELECT 1 FROM roster WHERE institution_id=$1 AND account_id=$2 AND offering_id=$3 AND role='student' AND ended_at IS NULL FOR SHARE`,
      [...args, found.offering_id]);
    if (!rowCount) throw unavailable();
    if (found.kind === "quiz") {
      const { rowCount: live } = await client.query(`SELECT 1 FROM practice_quiz WHERE institution_id=$1 AND id=$2 AND published_at IS NOT NULL AND withdrawn_at IS NULL FOR SHARE`,
        [scope.institution, x.evidence[1]]);
      if (!live) throw unavailable();
    }
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO study_block (institution_id,student_id,day,starts_at,minutes,topic,goal_id,
        evidence_kind,evidence_offering_id,evidence_attempt_id,evidence_outcome_id,evidence_percent,evidence_note)
      SELECT $1,$2,$3::date,$4::time,$5,$6,$7::uuid,$8,$9,$10,$11,$12,$13 WHERE $3::date BETWEEN ${istToday} AND ${istToday} + 60
        AND ($7::uuid IS NULL OR EXISTS (SELECT 1 FROM learning_goal WHERE institution_id=$1 AND student_id=$2 AND id=$7 AND done_at IS NULL FOR SHARE))
      RETURNING id`, [...args, x.day, x.start, x.minutes, x.topic ?? found.topic, x.goal ?? null,
      found.kind, found.offering_id, found.attempt_id, found.outcome_id, found.percent, found.evidence]);
    if (!row) throw new WorkflowError("Choose today or a day in the next 60 days, and an open goal of yours.");
    await audit(client, scope, row.id, "learning.plan-revision");
    return row.id;
  });
}

export type BlockEvidence = { note: string; improved: boolean; latest: string | null };

/**
 * Student only: why each of the given planned sessions was scheduled, for sessions planned from evidence. Evidence on a course
 * the student has left, or that is no longer released to them (quiz withdrawn, marks unpublished), is left out.
 */
export async function blockEvidence(scope: Scope, blocks: string[]): Promise<Map<string, BlockEvidence>> {
  const out = new Map<string, BlockEvidence>();
  if (scope.role !== "student" || !blocks.length) return out;
  const [{ rows }, outcomes] = await Promise.all([db.query<{ id: string; kind: "quiz" | "outcome"; note: string; offering_id: string; outcome_id: string | null;
    later_score: number | null; later_total: number | null; later_at: Date | null }>(`
    SELECT b.id,b.evidence_kind AS kind,b.evidence_note AS note,b.evidence_offering_id AS offering_id,b.evidence_outcome_id AS outcome_id,
      l.score AS later_score,l.total AS later_total,l.created_at AS later_at
    FROM study_block b
    LEFT JOIN quiz_attempt a ON (a.institution_id,a.student_id,a.id)=(b.institution_id,b.student_id,b.evidence_attempt_id)
    LEFT JOIN LATERAL (SELECT n.score,n.total,n.created_at FROM quiz_attempt n WHERE n.institution_id=$1 AND n.student_id=$2 AND n.quiz_id=a.quiz_id
      AND (n.created_at,n.id) > (a.created_at,a.id) ORDER BY n.created_at DESC,n.id DESC LIMIT 1) l ON true
    WHERE b.institution_id=$1 AND b.student_id=$2 AND b.id=ANY($3::uuid[]) AND b.evidence_kind IS NOT NULL
      AND ${onCourse("b.evidence_offering_id")}
      AND (b.evidence_kind='outcome' OR (${liveQuiz("a.quiz_id")} AND EXISTS (SELECT 1 FROM practice_quiz xq WHERE xq.institution_id=$1 AND xq.id=a.quiz_id AND xq.offering_id=b.evidence_offering_id)))`,
  [scope.institution, scope.account, blocks]), myOutcomeEvidenceDetail(scope)]);
  for (const r of rows) {
    if (r.kind === "quiz") {
      const improved = r.later_total !== null && r.later_score! * 100 >= r.later_total * REVISION_LINE;
      out.set(r.id, { note: r.note, improved, latest: r.later_total === null ? null : `Your latest try on ${noteDate.format(r.later_at!)}: ${r.later_score} of ${r.later_total} right.` });
    } else {
      const now = outcomes.find(e => e.offering_id === r.offering_id && e.outcome_id === r.outcome_id);
      if (!now) continue;
      out.set(r.id, { note: r.note, improved: now.attained, latest: `Your published marks on this outcome now add up to ${now.percent}%.` });
    }
  }
  return out;
}
