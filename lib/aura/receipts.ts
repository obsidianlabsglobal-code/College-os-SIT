import { twelveHourFormat } from "../time-format";
import { z } from "zod";
import { db } from "../db";
import type { Scope } from "../scope";
import { submissions } from "../assignments";
import { meetings } from "../meetings";
import { inSavedOrder, portfolioCandidates } from "../student-life";
import type { AgentDraft } from "./catalog/types";

// Read-only views over what AURA already recorded, for the Design Bible timelines and the approval diff (rows 58, 283, 284).
// Nothing here runs an agent, changes a draft or decides anything: it reads the owner's own requests, runs and tool log under
// the same owner-and-active-membership rule as lib/aura/assistant.ts and lib/aura/catalog/runtime.ts, and, for the diff, the
// current record through the same access-checked readers the agents use.

const own = `(r.institution_id,r.actor_id,r.actor_role)=($1,$2,$3)
  AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL)`;
const ids = (values: readonly string[]) => values.filter(id => z.uuid().safeParse(id).success).slice(0, 30);

export type ToolCall = { sequence: number; tool: string; records: number; duration_ms: number; occurred_at: Date };

/** Row 58: the tool log of the owner's own agent runs, in the order the agent made the calls. */
export async function agentRunCalls(scope: Scope, runs: readonly string[]) {
  const wanted = ids(runs);
  const out = new Map<string, ToolCall[]>();
  if (!wanted.length) return out;
  const { rows } = await db.query<ToolCall & { run_id: string }>(`SELECT c.run_id,c.sequence,c.tool,c.records,c.duration_ms,c.occurred_at
    FROM aura_agent_run r JOIN aura_agent_tool_call c ON (c.institution_id,c.run_id)=(r.institution_id,r.id)
    WHERE ${own} AND r.id=ANY($4::uuid[]) ORDER BY c.run_id,c.sequence`, [scope.institution, scope.account, scope.role, wanted]);
  for (const row of rows) out.set(row.run_id, [...(out.get(row.run_id) ?? []), row]);
  return out;
}

export type RequestMoments = {
  created_at: Date; finished_at: Date | null;
  model: { started: Date; finished: Date | null; status: string }[];
  task: { created_at: Date; expires_at: Date; finished_at: Date | null; decision: string | null; decided_at: Date | null } | null;
};

/** Row 283: the recorded moments of the owner's own AURA requests (asked, model calls, preview, decision, finished). */
export async function requestMoments(scope: Scope, requests: readonly string[]) {
  const wanted = ids(requests);
  const out = new Map<string, RequestMoments>();
  if (!wanted.length || (scope.role !== "student" && scope.role !== "faculty")) return out;
  const { rows } = await db.query<RequestMoments & { id: string }>(`SELECT r.id,r.created_at,r.finished_at,
      coalesce((SELECT json_agg(json_build_object('started',c.created_at,'finished',c.finished_at,'status',c.status) ORDER BY c.sequence)
        FROM aura_model_call c WHERE (c.institution_id,c.request_id)=(r.institution_id,r.id)),'[]') AS model,
      CASE WHEN t.id IS NULL THEN NULL ELSE json_build_object('created_at',t.created_at,'expires_at',t.expires_at,'finished_at',t.finished_at,
        'decision',a.decision,'decided_at',a.decided_at) END AS task
    FROM aura_request r LEFT JOIN aura_task t ON (t.institution_id,t.id)=(r.institution_id,r.task_id)
    LEFT JOIN aura_approval a ON (a.institution_id,a.task_id)=(t.institution_id,t.id)
    WHERE ${own} AND r.id=ANY($4::uuid[])`, [scope.institution, scope.account, scope.role, wanted]);
  const date = (value: unknown) => value === null || value === undefined ? null : new Date(value as string);
  for (const row of rows) out.set(row.id, {
    created_at: row.created_at, finished_at: row.finished_at,
    model: row.model.map(call => ({ started: new Date(call.started), finished: date(call.finished), status: call.status })),
    task: row.task ? { created_at: new Date(row.task.created_at), expires_at: new Date(row.task.expires_at), finished_at: date(row.task.finished_at),
      decision: row.task.decision, decided_at: date(row.task.decided_at) } : null,
  });
  return out;
}

export type DiffRow = { label: string; before: string; after: string };

const wall = (value: Date, timezone: string) => twelveHourFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(value);
// A typed draft time is already college wall-clock time ("2026-12-14T10:30"); it is shown in the same style without converting it.
const typed = (value: string) => {
  const at = new Date(`${value}:00Z`);
  return Number.isNaN(at.getTime()) ? value.replace("T", " ") : wall(at, "UTC");
};

/** Row 284: what an agent draft that edits an existing record changes, read now from the record itself. Returns null for
 *  drafts that create a new record (nothing to compare), and leaves a row out when the current value cannot be read. */
export async function approvalDiff(scope: Scope, agent: string | null, draft: AgentDraft | null, timezone: string): Promise<DiffRow[] | null> {
  if (!draft || !agent) return null;
  const fields = draft.fields, hidden = draft.hidden ?? {};
  if (agent === "faculty-scheduling" && hidden.kind === "meeting" && typeof fields.start === "string" && typeof fields.end === "string") {
    const meeting = (await meetings(scope)).find(item => item.id === hidden.meeting && item.organizer_id === scope.account);
    if (!meeting) return null;
    const starts = new Date(meeting.starts_at);
    const ends = new Date(starts.getTime() + meeting.duration_minutes * 60_000);
    return [
      { label: "Starts", before: wall(starts, timezone), after: typed(fields.start) },
      { label: "Ends", before: wall(ends, timezone), after: typed(fields.end) },
    ];
  }
  if (agent === "feedback-drafting" && typeof fields.assignment === "string" && typeof fields.submission === "string" && typeof fields.feedback === "string") {
    const [submission] = await submissions(scope, fields.assignment, fields.submission);
    const draftGrade = submission?.draft as { feedback?: string | null; revision?: number } | null | undefined;
    if (!submission || !draftGrade) return null;
    return [{ label: "Feedback on the unpublished grade draft", before: draftGrade.feedback?.trim() || "No feedback yet", after: fields.feedback }];
  }
  if (agent === "personal-portfolio" && typeof fields.order === "string") {
    const records = await portfolioCandidates(scope);
    const titles = new Map(records.map(row => [`${row.source}:${row.source_id}`, row.title]));
    const now = inSavedOrder(records).map((row, index) => `${index + 1}. ${row.title}`);
    const next = fields.order.split(",").map((key, index) => `${index + 1}. ${titles.get(key) ?? "An entry no longer in your portfolio"}`);
    return [{ label: "Portfolio order", before: now.join("\n") || "Nothing in your portfolio", after: next.join("\n") }];
  }
  if (agent === "request-routing" && typeof hidden.preview === "string") {
    // The preview the office confirmed names the person; the item it assigns is, by the agent's own rule, unassigned now.
    const preview = JSON.parse(hidden.preview) as { sections?: { items?: { title?: string; detail?: string }[] }[] };
    const first = preview.sections?.[0]?.items?.[0];
    if (!first?.title?.startsWith("Assign to ")) return null;
    return [{ label: `Owner of ${first.detail?.split(" · ")[0] ?? "the chosen item"}`, before: "Nobody (unassigned)", after: first.title.slice("Assign to ".length) }];
  }
  return null;
}
