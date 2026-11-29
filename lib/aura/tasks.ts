import { z } from "zod";
import type { PoolClient } from "pg";
import { eventPlanner, eventPlannerLevels, withinAuthority } from "./registry";
import { audit, WorkflowError } from "../assignments";
import { clubAccess, eventSchedule, lockClubActor, saveEventDraft } from "../clubverse";
import { db, transaction } from "../db";
import type { Scope } from "../scope";

const unavailable = () => new WorkflowError("This AURA task is unavailable.");

function requireSupportedRole(scope: Scope) {
  if (!(eventPlanner.roles as readonly string[]).includes(scope.role)) throw unavailable();
  if (!Object.values(eventPlannerLevels).every(level => withinAuthority(level, scope.role))) throw unavailable();
}

async function logTool(client: PoolClient, scope: Scope, task: string, sequence: number, tool: string, started: number) {
  await client.query(
    "INSERT INTO aura_invocation (institution_id,task_id,sequence,tool,duration_ms) VALUES ($1,$2,$3,$4,$5)",
    [scope.institution,task,sequence,tool,Math.max(0,Math.round(performance.now()-started))],
  );
}

export async function prepareEventPlan(scope: Scope, raw: unknown, request?:string, retryOf?:string) {
  requireSupportedRole(scope);
  const input = eventPlanner.input.parse(raw);
  return transaction(async client => {
    await lockClubActor(client,scope);
    const access = await clubAccess(client,scope,input.club);
    if (access.state !== "active" || !access.officer) throw unavailable();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`aura-budget:${scope.institution}`]);
    const { rows: [budget] } = await client.query<{ total:number; personal:number }>(
      `SELECT count(*)::int AS total,count(*) FILTER (WHERE actor_id=$2)::int AS personal
       FROM aura_task WHERE institution_id=$1 AND created_at > clock_timestamp()-interval '1 hour'`,[scope.institution,scope.account],
    );
    if (budget.total >= eventPlanner.limits.institutionPerHour || budget.personal >= eventPlanner.limits.actorPerHour) throw new WorkflowError("The event planning limit has been reached for this hour.");
    const started = performance.now();
    const plan = eventPlanner.output.parse(await eventPlanner.provider.prepare(input,AbortSignal.timeout(eventPlanner.timeoutMs)));
    if (plan.club !== input.club) throw unavailable();
    await eventSchedule(client,scope.institution,plan);
    const { rows: [task] } = await client.query<{ id:string }>(
      `INSERT INTO aura_task (institution_id,club_id,actor_id,actor_role,agent,agent_version,provider,payload,retry_of)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [scope.institution,plan.club,scope.account,scope.role,eventPlanner.id,eventPlanner.version,eventPlanner.provider.id,plan,retryOf ?? null],
    );
    await logTool(client,scope,task.id,1,eventPlanner.tools.prepare,started);
    await audit(client,scope,task.id,"aura.event_preview_created");
    if (request) {
      const linked=await client.query(`UPDATE aura_request SET state='awaiting_confirmation',task_id=$4,tool_calls=tool_calls+1
        WHERE institution_id=$1 AND actor_id=$2 AND id=$3 AND actor_role=$5 AND state='prepared'
          AND result->>'clubId'=$6`,[scope.institution,scope.account,request,task.id,scope.role,input.club]);
      if (!linked.rowCount) throw unavailable();
    }
    return task.id;
  });
}

type Task = {
  id: string; club_id: string; event_id: string | null; state: string; payload: unknown;
  expires_at: Date; expired: boolean; agent_version: number; provider: string; tools?: string[]; retried_by?: string | null;
};

// Prepares a closed (expired or cancelled) preview again from its saved plan. prepareEventPlan rechecks the officer
// grant, schedule and hourly limit; a repeated retry returns the preview already made.
export async function retryEventPlan(scope: Scope, id: string) {
  requireSupportedRole(scope);
  const key = [scope.institution,id,scope.account,scope.role,eventPlanner.id];
  const owned = `(t.institution_id,t.retry_of,t.actor_id)=($1,$2,$3)`;
  const { rows: [task] } = await db.query<Task>(
    `SELECT s.*,clock_timestamp() >= s.expires_at AS expired,(SELECT t.id FROM aura_task t WHERE ${owned}) AS retried_by
     FROM aura_task s WHERE (s.institution_id,s.id,s.actor_id,s.actor_role,s.agent)=($1,$2,$3,$4,$5)
     AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$3,$4) AND m.ended_at IS NULL)`,key,
  );
  if (!task || !(task.state === "cancelled" || (task.state === "awaiting_approval" && task.expired))) throw unavailable();
  if (task.retried_by) return task.retried_by;
  try {
    return await prepareEventPlan(scope,task.payload,undefined,id);
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
    const { rows: [retry] } = await db.query<{ id:string }>(`SELECT t.id FROM aura_task t WHERE ${owned}`,[scope.institution,id,scope.account]);
    if (!retry) throw unavailable();
    return retry.id;
  }
}

// Counts of owned AURA work that needs the owner: open previews, closed previews that can be prepared again,
// and requests that could not complete in the last 30 days.
export async function auraAttention(scope: Scope) {
  requireSupportedRole(scope);
  const { rows: [row] } = await db.query<{ awaiting:number; retryable:number; failed:number }>(
    `SELECT
       count(*) FILTER (WHERE t.state='awaiting_approval' AND t.expires_at > clock_timestamp())::int AS awaiting,
       count(*) FILTER (WHERE (t.state='cancelled' OR (t.state='awaiting_approval' AND t.expires_at <= clock_timestamp()))
         AND NOT EXISTS (SELECT 1 FROM aura_task r WHERE (r.institution_id,r.retry_of)=(t.institution_id,t.id)))::int AS retryable,
       (SELECT count(*)::int FROM aura_request q WHERE (q.institution_id,q.actor_id,q.actor_role)=($1,$2,$3) AND q.state='failed'
         AND q.created_at > clock_timestamp()-interval '30 days') AS failed
     FROM aura_task t WHERE (t.institution_id,t.actor_id,t.actor_role,t.agent)=($1,$2,$3,$4)
       AND t.created_at > clock_timestamp()-interval '30 days'
       AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL)`,
    [scope.institution,scope.account,scope.role,eventPlanner.id],
  );
  return row;
}

export async function decideEventPlan(scope: Scope, id: string, decision: "confirmed" | "cancelled") {
  requireSupportedRole(scope);
  return transaction(async client => {
    await lockClubActor(client,scope);
    const key = [scope.institution,id,scope.account,scope.role,eventPlanner.id];
    const { rows: [task] } = await client.query<Task>(
      `SELECT *,clock_timestamp() >= expires_at AS expired FROM aura_task
       WHERE (institution_id,id,actor_id,actor_role,agent)=($1,$2,$3,$4,$5) FOR UPDATE`,key,
    );
    if (!task) throw unavailable();
    if (task.state === "succeeded" && decision === "confirmed") {
      const access = await clubAccess(client,scope,task.club_id);
      if (access.state !== "active" || !access.officer) throw unavailable();
      return task.event_id;
    }
    if (task.state !== "awaiting_approval") throw unavailable();
    if (decision === "confirmed" && (task.expired || task.agent_version !== eventPlanner.version)) {
      throw new WorkflowError("This preview has expired. Prepare a new plan.");
    }
    let event: string | null = null;
    if (decision === "confirmed") {
      const input = eventPlanner.input.parse(task.payload);
      if (input.club !== task.club_id) throw unavailable();
      const access = await clubAccess(client,scope,task.club_id);
      if (access.state !== "active" || !access.officer) throw unavailable();
      const deadline = await client.query("SELECT 1 FROM aura_task WHERE (institution_id,id)=($1,$2) AND expires_at>clock_timestamp()",[scope.institution,id]);
      if (!deadline.rowCount) throw new WorkflowError("This preview has expired. Prepare a new plan.");
      const started = performance.now();
      event = await saveEventDraft(client,scope,input);
      await logTool(client,scope,id,eventPlanner.maxToolCalls,eventPlanner.tools.execute,started);
    }
    await client.query("INSERT INTO aura_approval (institution_id,task_id,decided_by,decision) VALUES ($1,$2,$3,$4)",[scope.institution,id,scope.account,decision]);
    await client.query(
      "UPDATE aura_task SET state=$3,event_id=$4,finished_at=clock_timestamp() WHERE (institution_id,id)=($1,$2)",
      [scope.institution,id,event ? "succeeded" : "cancelled",event],
    );
    // A chat request that produced this preview finishes with the same truthful outcome, in the same transaction.
    await client.query(
      `UPDATE aura_request SET state=$3,result=COALESCE(result,'{}'::jsonb) || jsonb_build_object('eventId',$4::uuid),finished_at=clock_timestamp()
       WHERE (institution_id,task_id,actor_id)=($1,$2,$5) AND state='awaiting_confirmation'`,
      [scope.institution,id,event ? "succeeded" : "cancelled",event,scope.account],
    );
    await audit(client,scope,id,event ? "aura.event_draft_created" : "aura.event_preview_cancelled");
    return event;
  });
}

export async function eventPlans(scope: Scope) {
  requireSupportedRole(scope);
  return (await db.query<Task>(
    `SELECT t.id,t.club_id,t.event_id,t.state,t.payload,t.expires_at,t.agent_version,t.provider,clock_timestamp() >= t.expires_at AS expired,
       (SELECT r.id FROM aura_task r WHERE (r.institution_id,r.retry_of)=(t.institution_id,t.id)) AS retried_by,
       ARRAY(SELECT i.tool FROM aura_invocation i WHERE (i.institution_id,i.task_id)=(t.institution_id,t.id) ORDER BY i.sequence) AS tools
     FROM aura_task t WHERE (t.institution_id,t.actor_id,t.actor_role,t.agent)=($1,$2,$3,$4)
     AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL)
     ORDER BY t.created_at DESC LIMIT 30`,[scope.institution,scope.account,scope.role,eventPlanner.id],
  )).rows;
}

// INV-015: the event planner's approval-gated tasks and AURA chat requests, measured for the office and the principal.
// Counts only: never who asked, which club or what was planned.
const taskWindow = z.object({ from: z.iso.date(), to: z.iso.date() }).strict()
  .refine(w => w.from <= w.to && (Date.parse(w.to) - Date.parse(w.from)) / 86400000 <= 366, "Choose a period of at most one year.");
export type EventPlanSummary = { tasks: number; succeeded: number; cancelled: number; expired: number; waiting: number; approvals: number;
  invocations: number; max_invocations: number; requests: number; refused: number; refused_with_task: number };
export async function eventPlanSummary(scope: Scope, raw: unknown): Promise<EventPlanSummary | null> {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const window = taskWindow.parse(raw);
  const { rows: [row] } = await db.query<EventPlanSummary>(`WITH win AS (SELECT ($4::date)::timestamp AT TIME ZONE i.timezone AS lo,
        ($5::date+1)::timestamp AT TIME ZONE i.timezone AS hi FROM institution i WHERE i.id=$1
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.role IN ('admin','principal') AND m.ended_at IS NULL)),
      task AS (SELECT t.*,(SELECT count(*)::int FROM aura_invocation v WHERE (v.institution_id,v.task_id)=(t.institution_id,t.id)) AS calls
        FROM aura_task t,win WHERE t.institution_id=$1 AND t.created_at >= win.lo AND t.created_at < win.hi),
      request AS (SELECT q.* FROM aura_request q,win WHERE q.institution_id=$1 AND q.created_at >= win.lo AND q.created_at < win.hi)
    SELECT (SELECT count(*)::int FROM task) AS tasks,(SELECT count(*)::int FROM task WHERE state='succeeded') AS succeeded,
      (SELECT count(*)::int FROM task WHERE state='cancelled') AS cancelled,
      (SELECT count(*)::int FROM task WHERE state='awaiting_approval' AND expires_at <= clock_timestamp()) AS expired,
      (SELECT count(*)::int FROM task WHERE state='awaiting_approval' AND expires_at > clock_timestamp()) AS waiting,
      (SELECT count(*)::int FROM aura_approval a JOIN task ON (task.institution_id,task.id)=(a.institution_id,a.task_id)) AS approvals,
      (SELECT coalesce(sum(calls),0)::int FROM task) AS invocations,(SELECT coalesce(max(calls),0)::int FROM task) AS max_invocations,
      (SELECT count(*)::int FROM request) AS requests,
      (SELECT count(*)::int FROM request WHERE route IN ('unsupported','unavailable') OR state='failed') AS refused,
      (SELECT count(*)::int FROM request WHERE (route IN ('unsupported','unavailable') OR state='failed') AND task_id IS NOT NULL) AS refused_with_task
    FROM win`, [scope.institution, scope.account, scope.role, window.from, window.to]);
  return row ?? null;
}
