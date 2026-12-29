import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db, transaction } from "../db";
import { WorkflowError } from "../assignments";
import { attendanceSummary, timetable } from "../academic-day";
import { attendancePercentage } from "../attendance-math";
import { studentAssignmentSummaries } from "../assignments";
import { publishedPolicies } from "../policies";
import { approvedPassages } from "./knowledge";
import { attendanceAnswer, isAttendanceQuestion } from "./attendance-answer";
import type { Scope } from "../scope";
import { answerFor } from "../ask/answers";
import { understand } from "../ask/understand";
import { viewerLocale, localeDateFormat } from "../locale-format";

// AI-017 / AI-011 (local, no model): a plain-language question is routed by keywords to readers that already enforce the
// asker's membership and roster, and to the latest approved policy versions the asker's role may read, quoted with a
// citation, then to published notices and current course materials (lib/aura/knowledge.ts). Nothing is generated: every line is a record or a quoted sentence, and every answer names its source.
export type AskAnswer = { heading: string; lines: string[]; source: string; path: string; action?: { label: string; path: string };
  /** The approved policy version quoted, when the answer cites one (AI-019). */
  policy?: { id: string; version: number } };
/** Bumped whenever the keyword routing or quoting rules change, so a stored run says which reader produced it. */
export const ASK_READER_VERSION = 3;

const words = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
const STOP = new Set(["a", "an", "the", "is", "are", "my", "me", "i", "do", "does", "how", "what", "when", "where", "which", "to", "of", "for", "and",
  "or", "in", "on", "at", "this", "that", "can", "get", "it", "be", "with", "about", "week", "today", "tomorrow", "please", "show", "tell", "next"]);
const topics = {
  due: ["due", "deadline", "deadlines", "assignment", "assignments", "homework", "submit", "submission", "lab3", "work"],
  where: ["where", "room", "lab", "class", "classes", "timetable", "schedule", "lecture"],
  attendance: ["attendance", "absent", "present", "shortage"],
  process: ["letter", "bonafide", "certificate", "enrollment", "enrolment", "request", "apply", "process", "policy", "rule", "rules", "leave", "fee", "fees"],
};
const matches = (tokens: string[], topic: keyof typeof topics) => tokens.some(t => (topics[topic] as readonly string[]).includes(t));

/** `asked` is when the question was typed: a saved question opened again keeps its "tomorrow" but reads today's records. */
export async function askAura(scope: Scope, raw: string, timezone = "Asia/Kolkata", asked = new Date()): Promise<AskAnswer[]> {
  const question = z.string().trim().min(2).max(200).parse(raw);
  // "Can I miss this class?" is worked out by the same reader as in the AURA composer.
  if (await isAttendanceQuestion(scope, question)) {
    const answer = await attendanceAnswer(scope, "", question, asked);
    return [{ heading: "Your attendance", source: answer.source, path: "/academics", lines: [answer.summary, ...answer.items.map(item => `${item.title} · ${item.detail}`), ...answer.notes] }];
  }
  // The next exam, the bus and library books are read by the ask box's own readers (lib/ask), so both say the same.
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short" }).format(new Date());
  const understood = understand(question, { role: scope.role, today, attendance: false }), [choice] = understood.choices;
  if (understood.sure && ["answer:next_exam", "answer:bus", "answer:library_due"].includes(choice.key)) {
    const answer = await answerFor(scope, choice, { timezone, today, now: new Date(), words: question, subjects: [] });
    if (answer) return [{ heading: answer.title, lines: [answer.summary, ...answer.items.map(item => `${item.title} · ${item.detail}`), ...answer.notes], source: answer.source, path: answer.link.path.split("#")[0] }];
  }
  const tokens = words(question);
  const format = localeDateFormat({ timeZone: timezone, dateStyle: "medium", timeStyle: "short" });
  const answers: AskAnswer[] = [];
  const now = Date.now(), week = now + 7 * 86400000;

  if (matches(tokens, "due") && scope.role === "student") {
    const due = (await studentAssignmentSummaries(scope)).filter(a => a.accepting && !a.submitted && +a.deadline >= now && +a.deadline <= week);
    answers.push({ heading: "Due in the next seven days", source: "Your published assignments", path: "/assignments",
      lines: due.length ? due.map(a => `${a.title} · ${a.course} · due ${format.format(a.deadline)}`) : ["Nothing unsubmitted is due in the next seven days."] });
  }
  if (matches(tokens, "where") && (scope.role === "student" || scope.role === "faculty")) {
    const day = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short" }).format(new Date());
    const upcoming = (await timetable(scope, day, 7)).filter(s => +s.finish >= now && s.state !== "cancelled").slice(0, 3);
    answers.push({ heading: "Your next classes and rooms", source: "Your published timetable", path: "/timetable",
      lines: upcoming.length ? upcoming.map(s => `${format.format(s.start)} · ${s.course} · ${s.room}`) : ["No published classes in the next seven days."] });
  }
  if (matches(tokens, "attendance") && scope.role === "student") {
    const rows = await attendanceSummary(scope);
    answers.push({ heading: "Your recorded attendance", source: "Your attendance records", path: "/timetable",
      lines: rows.length ? rows.map(r => `${r.course} · ${r.present} of ${r.recorded} (${attendancePercentage(r.present, r.recorded)}%)`) : ["No attendance has been recorded yet."] });
  }
  if (matches(tokens, "process") || !answers.length) {
    const terms = tokens.filter(t => !STOP.has(t) && t.length > 2);
    const cited = (await publishedPolicies(scope)).map(p => {
      const sentences = p.body.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
      const hits = sentences.filter(s => terms.some(t => s.toLowerCase().includes(t)));
      const titleHit = terms.some(t => p.title.toLowerCase().includes(t));
      return { p, hits: hits.length ? hits : titleHit ? sentences.slice(0, 2) : [] };
    }).filter(x => x.hits.length).slice(0, 2);
    for (const { p, hits } of cited) answers.push({ heading: p.title, lines: hits.slice(0, 3), path: "/policies", policy: { id: p.id, version: p.version },
      source: `${p.title}, version ${p.version}, approved ${new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: timezone }).format(p.approved_at)}`,
      action: /letter|bonafide|enrol|certificate/.test(question.toLowerCase()) && scope.role === "student" ? { label: "Ask for a bonafide certificate", path: "/requests" } : undefined });
    // AI-011: published notices and the latest published course materials the asker can open, cited the same way.
    const others = await approvedPassages(scope, question, { kinds: ["notice", "material"], limit: 2, timezone });
    for (const item of others) answers.push({ heading: item.title, lines: item.lines.slice(0, 3), path: item.href, source: item.citation });
    if (!cited.length && !others.length && matches(tokens, "process"))
      answers.push({ heading: "No approved guidance found", source: "Published policies you can read", path: "/policies",
        lines: ["No approved policy you can read answers this. The office handles requests and letters."],
        action: scope.role === "student" ? { label: "Open service requests", path: "/requests" } : undefined });
  }
  if (!answers.length) answers.push({ heading: "I could not match that", source: "AURA local lookup", path: "/aura",
    // A page that fits is offered, never opened.
    action: choice && choice.type !== "answer" && !/[?#]/.test(choice.path) ? { label: `Open ${choice.label}`, path: choice.path } : undefined,
    lines: ["Try “what is due this week”, “where is my next class”, “my attendance” or “how do I get a bonafide certificate”."] });
  return answers;
}

export type AskRun = { id: string; question: string; reader_version: number; answers: AskAnswer[]; created_at: Date };

// AI-019: an Ask AURA answer is stored as a run with the reader version and every policy version it cited. The answer is
// computed by the readers above (which check the asker's access) before the asker's membership is locked for the write.
// `id` is the form's own number: the same form arriving twice keeps one run.
export async function recordAsk(scope: Scope, raw: string, timezone = "Asia/Kolkata", id: string = randomUUID()): Promise<AskRun> {
  const question = z.string().trim().min(2).max(200).parse(raw);
  const answers = await askAura(scope, question, timezone);
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role])).rowCount) throw new WorkflowError("AURA is unavailable for this workspace.");
    const { rows: [run] } = await client.query<{ id: string; created_at: Date }>(`INSERT INTO aura_ask_run (institution_id,actor_id,actor_role,question,reader_version,answers,id)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (institution_id,id) DO NOTHING RETURNING id,created_at`, [scope.institution, scope.account, scope.role, question, ASK_READER_VERSION, JSON.stringify(answers), z.uuid().parse(id)]);
    if (!run) {
      const { rows: [saved] } = await client.query<AskRun>(`SELECT ${askColumns} FROM aura_ask_run r WHERE (r.institution_id,r.actor_id,r.actor_role)=($1,$2,$3) AND r.id=$4`, [scope.institution, scope.account, scope.role, id]);
      if (!saved) throw new WorkflowError("AURA is unavailable for this workspace.");
      return saved;
    }
    const cited = [...new Map(answers.filter(a => a.policy).map(a => [a.policy!.id, a.policy!])).values()];
    for (const policy of cited) await client.query("INSERT INTO aura_ask_citation (institution_id,run_id,policy_id,version) VALUES ($1,$2,$3,$4)",
      [scope.institution, run.id, policy.id, policy.version]);
    return { id: run.id, question, reader_version: ASK_READER_VERSION, answers, created_at: run.created_at };
  });
}

const askColumns = "r.id,r.question,r.reader_version,r.answers,r.created_at";
const ownAsk = `(r.institution_id,r.actor_id,r.actor_role)=($1,$2,$3)
  AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL)`;

/** One of the asker's own runs. The page shows its question answered again from current records, never the stored copy. */
export async function askRun(scope: Scope, id: string): Promise<AskRun | null> {
  if (!z.uuid().safeParse(id).success) return null;
  return (await db.query<AskRun>(`SELECT ${askColumns} FROM aura_ask_run r WHERE ${ownAsk} AND r.id=$4`, [scope.institution, scope.account, scope.role, id])).rows[0] ?? null;
}

/** The asker's own recent runs, in the role they asked in, while that membership is active. */
export async function askRuns(scope: Scope, limit = 10): Promise<AskRun[]> {
  return (await db.query<AskRun>(`SELECT ${askColumns} FROM aura_ask_run r WHERE ${ownAsk}
    ORDER BY r.created_at DESC,r.id LIMIT $4`, [scope.institution, scope.account, scope.role, limit])).rows;
}
