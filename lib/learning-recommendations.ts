import { createHash } from "node:crypto";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { istToday, lockStudent, readableMaterial, unavailable } from "./learning-access";
import { RECOVERY_LINE, recoveryGaps } from "./learning-recovery";
import type { Scope } from "./scope";
import { localeDateFormat } from "./locale-format";

// PL-012: learning suggestions computed on every read from the student's own records, each with the reason it was made:
// an assignment due within a week and not yet submitted, an outcome below the attainment line, a practice quiz score below
// it, a planned study block not marked done, and flashcards due today. Suggestions point only to things the student can
// open now. The student corrects an input (marks a topic as already understood) or dismisses one suggestion; both can be undone.
export type SuggestionSource = "deadline" | "outcome" | "quiz" | "plan" | "deck";
export type Suggestion = { key: string; input: string; target: string; source: SuggestionSource; action: string; href: string; reason: string; can_understand: boolean };
export type Correction = { id: string; kind: "understood" | "dismissed"; label: string; created_at: Date };

const sourceLabel: Record<SuggestionSource, string> = { deadline: "Upcoming deadline", outcome: "Outcome evidence", quiz: "Practice quiz", plan: "Study plan", deck: "Flashcards" };
export const suggestionSource = (source: SuggestionSource) => sourceLabel[source];
const day = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const deckKey = (deck: string) => createHash("md5").update(deck).digest("hex");
const qs = (scope: Scope) => new URLSearchParams({ institution: scope.institution, role: scope.role }).toString();

/** Every suggestion before corrections, plus a plain label for each input (used to describe a correction). */
async function candidates(scope: Scope) {
  const args = [scope.institution, scope.account];
  const member = "EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)";
  const roster = `SELECT r.offering_id FROM roster r WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND ${member}`;
  const [gaps, deadlines, quizzes, materials, tagged, plan, decks] = await Promise.all([
    recoveryGaps(scope),
    db.query<{ id: string; title: string; deadline: Date; offering_id: string; course: string }>(`SELECT a.id,a.title,a.deadline,a.offering_id,c.name AS course
      FROM assignment a JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE a.institution_id=$1 AND a.offering_id IN (${roster}) AND a.published_at IS NOT NULL
        AND a.deadline BETWEEN clock_timestamp() AND clock_timestamp() + interval '7 days'
        AND NOT EXISTS (SELECT 1 FROM submission s WHERE (s.institution_id,s.assignment_id)=(a.institution_id,a.id) AND s.student_id=$2)
      ORDER BY a.deadline,a.id LIMIT 20`, args),
    db.query<{ id: string; title: string; offering_id: string; course: string; score: number; total: number }>(`SELECT q.id,q.title,q.offering_id,c.name AS course,a.score,a.total
      FROM practice_quiz q JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN LATERAL (SELECT x.score,x.total FROM quiz_attempt x WHERE (x.institution_id,x.quiz_id)=(q.institution_id,q.id) AND x.student_id=$2
        ORDER BY x.created_at DESC,x.id LIMIT 1) a ON true
      WHERE q.institution_id=$1 AND q.offering_id IN (${roster}) AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
        AND a.score*100 < a.total*${RECOVERY_LINE}
      ORDER BY c.name,q.title,q.id LIMIT 20`, args),
    db.query<{ id: string; title: string; offering_id: string }>(`SELECT cr.id,cr.title,cr.offering_id FROM course_resource cr
      WHERE cr.institution_id=$1 AND ${readableMaterial("cr.id")} ORDER BY cr.created_at DESC,cr.id LIMIT 200`, args),
    db.query<{ id: string; title: string; offering_id: string; outcome_id: string }>(`SELECT q.id,q.title,q.offering_id,t.course_outcome_id AS outcome_id
      FROM practice_quiz q JOIN practice_quiz_outcome t ON (t.institution_id,t.quiz_id)=(q.institution_id,q.id)
      WHERE q.institution_id=$1 AND q.offering_id IN (${roster}) AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL ORDER BY q.title,q.id`, args),
    db.query<{ id: string; day: string; topic: string }>(`SELECT id,to_char(day,'YYYY-MM-DD') AS day,topic FROM study_block
      WHERE institution_id=$1 AND student_id=$2 AND ${member} AND done_at IS NULL AND removed_at IS NULL AND day BETWEEN ${istToday} - 14 AND ${istToday} - 1
      ORDER BY day DESC,starts_at LIMIT 10`, args),
    db.query<{ deck: string; due: number }>(`SELECT deck,count(*)::int AS due FROM flashcard WHERE institution_id=$1 AND student_id=$2 AND ${member} AND due_on <= ${istToday}
      GROUP BY deck ORDER BY count(*) DESC,deck LIMIT 10`, args),
  ]);
  const query = qs(scope);
  const out: Suggestion[] = [];
  const labels = new Map<string, string>();
  const add = (s: Omit<Suggestion, "key">) => out.push({ ...s, key: `${s.input}|${s.target}` });
  const courseMaterials = (offering: string) => materials.rows.filter(m => m.offering_id === offering).slice(0, 2);

  for (const a of deadlines.rows) {
    const input = `deadline:${a.id}`;
    labels.set(input, `${a.title} · ${a.course}`);
    const reason = `“${a.title}” in ${a.course} is due on ${day.format(a.deadline)} and you have not submitted it yet.`;
    const mats = courseMaterials(a.offering_id);
    if (!mats.length) add({ input, target: `course:${a.offering_id}`, source: "deadline", action: `Open ${a.course}`, href: `/courses/${a.offering_id}?${query}`, reason, can_understand: false });
    for (const m of mats) add({ input, target: `material:${m.id}`, source: "deadline", action: `Read “${m.title}”`, href: `/resources/${m.id}?${query}`, reason, can_understand: false });
  }
  for (const g of gaps) {
    const input = `outcome:${g.outcome_id}`;
    labels.set(input, `${g.course} · ${g.code}`);
    const reason = g.source === "assessment"
      ? `Your published marks on assessments tagged ${g.code} (${g.statement}) are ${g.before}%, below the ${RECOVERY_LINE}% needed to attain it.`
      : `Your latest practice on quizzes for ${g.code} (${g.statement}) is ${g.before}%, below ${RECOVERY_LINE}%.`;
    if (g.open) add({ input, target: `recovery:${g.open}`, source: "outcome", action: `Continue recovery practice for ${g.code}`, href: `/learning/recovery/${g.open}?${query}`, reason, can_understand: true });
    else if (g.pool >= 2) add({ input, target: `recovery:${g.outcome_id}`, source: "outcome", action: `Start recovery practice for ${g.code}`, href: `/learning/recovery?${query}#gap-${g.outcome_id}`, reason, can_understand: true });
    for (const q of tagged.rows.filter(t => t.outcome_id === g.outcome_id && t.offering_id === g.offering_id))
      add({ input, target: `quiz:${q.id}`, source: "outcome", action: `Practise “${q.title}”`, href: `/courses/${q.offering_id}/quizzes/${q.id}?${query}`, reason, can_understand: true });
    for (const m of courseMaterials(g.offering_id))
      add({ input, target: `material:${m.id}`, source: "outcome", action: `Read “${m.title}”`, href: `/resources/${m.id}?${query}`, reason, can_understand: true });
  }
  for (const q of quizzes.rows) {
    const input = `quiz:${q.id}`;
    labels.set(input, `${q.title} · ${q.course}`);
    add({ input, target: `quiz:${q.id}`, source: "quiz", action: `Try “${q.title}” again`, href: `/courses/${q.offering_id}/quizzes/${q.id}?${query}`,
      reason: `Your latest score on “${q.title}” in ${q.course} is ${q.score} of ${q.total}.`, can_understand: true });
  }
  for (const b of plan.rows) {
    const input = `plan:${b.id}`;
    labels.set(input, b.topic);
    add({ input, target: `plan:${b.id}`, source: "plan", action: `Plan “${b.topic}” again`, href: `/learning?${query}#plan-title`,
      reason: `You planned “${b.topic}” for ${day.format(new Date(`${b.day}T00:00:00+05:30`))} and did not mark it done.`, can_understand: false });
  }
  for (const d of decks.rows) {
    const input = `deck:${deckKey(d.deck)}`;
    labels.set(input, `${d.deck} flashcards`);
    add({ input, target: input, source: "deck", action: `Review your ${d.deck} cards`, href: `/learning?${query}#cards-title`,
      reason: `${d.due} card${d.due === 1 ? " is" : "s are"} in ${d.deck} due today.`, can_understand: false });
  }
  return { suggestions: out, labels };
}

/** Student only: suggestions with their reasons, after the student's own corrections, and the corrections themselves. */
export async function learningSuggestions(scope: Scope) {
  if (scope.role !== "student") return null;
  const { rowCount } = await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL", [scope.institution, scope.account]);
  if (!rowCount) return null;
  const [{ suggestions, labels }, { rows }] = await Promise.all([candidates(scope), db.query<{ id: string; kind: "understood" | "dismissed"; input_key: string; target_key: string | null; created_at: Date }>(
    `SELECT id,kind,input_key,target_key,created_at FROM recommendation_correction WHERE institution_id=$1 AND student_id=$2 AND undone_at IS NULL ORDER BY created_at DESC,id LIMIT 100`,
    [scope.institution, scope.account])]);
  const understood = new Set(rows.filter(r => r.kind === "understood").map(r => r.input_key));
  const dismissed = new Set(rows.filter(r => r.kind === "dismissed").map(r => `${r.input_key}|${r.target_key}`));
  const actions = new Map(suggestions.map(s => [s.key, s.action]));
  return {
    suggestions: suggestions.filter(s => !understood.has(s.input) && !dismissed.has(s.key)),
    corrections: rows.map<Correction>(r => ({ id: r.id, kind: r.kind, created_at: r.created_at,
      label: r.kind === "understood" ? `Already understood: ${labels.get(r.input_key) ?? "a topic that no longer has a suggestion"}`
        : `Dismissed: ${actions.get(`${r.input_key}|${r.target_key}`) ?? "a suggestion that no longer applies"}` })),
  };
}

const key = z.string().regex(/^(outcome|quiz|deadline|plan|deck):[0-9a-f-]{32,36}$/);
const target = z.string().regex(/^(material|quiz|deck|plan|recovery|course):[0-9a-f-]{32,36}$/);
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("understood"), input: key }),
  z.object({ operation: z.literal("dismiss"), input: key, target }),
  z.object({ operation: z.literal("undo"), correction: z.uuid() }),
]);
export type SuggestionChange = z.input<typeof input>;

export async function correctSuggestions(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "student") throw unavailable();
  // A correction must name something the student is currently being shown.
  const current = x.operation === "undo" ? null : (await candidates(scope)).suggestions;
  return transaction(async client => {
    await lockStudent(client, scope);
    let id: string;
    if (x.operation === "undo") {
      const { rows: [row] } = await client.query<{ id: string }>(`UPDATE recommendation_correction SET undone_at=clock_timestamp()
        WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND undone_at IS NULL RETURNING id`, [scope.institution, scope.account, x.correction]);
      if (!row) throw unavailable();
      id = row.id;
    } else {
      const match = x.operation === "understood" ? current!.find(s => s.input === x.input && s.can_understand) : current!.find(s => s.input === x.input && s.target === x.target);
      if (!match) throw new WorkflowError("This suggestion is no longer shown to you.");
      try {
        id = (await client.query<{ id: string }>(`INSERT INTO recommendation_correction (institution_id,student_id,kind,input_key,target_key) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [scope.institution, scope.account, x.operation === "understood" ? "understood" : "dismissed", x.input, x.operation === "dismiss" ? x.target : null])).rows[0].id;
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError("You have already made this correction.");
        throw error;
      }
    }
    await audit(client, scope, id, `suggestion.${x.operation}`);
    return id;
  });
}
