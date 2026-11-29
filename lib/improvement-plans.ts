import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// LE-011: improvement plans. The office drafts plans for the institution or a department; a department head drafts plans
// for their own department. The principal approves the exact revision they read or returns it with a reason. Actions link
// to a goal of an approved plan, and each plan and goal is measured through its linked actions and their milestones.
// Readers: principal and office (every plan); a department head (their departments' plans and approved institution-wide
// plans); anyone else only approved plans with an action they own.
const unavailable = () => new WorkflowError("This plan is unavailable.");
export const MAX_GOALS = 8;
const member = "EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)";
const hodDepartments = "SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL";
const readable = `${member} AND ($3 IN ('principal','admin')
  OR ($3='hod' AND (p.department_id IN (${hodDepartments}) OR (p.department_id IS NULL AND p.state='approved')))
  OR (p.state='approved' AND EXISTS (SELECT 1 FROM improvement_action x WHERE (x.institution_id,x.plan_id)=(p.institution_id,p.id) AND x.owner_id=$2)))`;
const today = "(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date";

export type PlanMeasures = { actions: number; open: number; overdue: number; done: number; on_time: number; dropped: number;
  milestones: number; milestones_met: number; milestones_on_time: number; milestones_overdue: number };
export type PlanGoal = { id: string; position: number; goal: string; target: string; measures: PlanMeasures };
export type Plan = { id: string; title: string; purpose: string; department: string | null; department_id: string | null; starts_on: string; ends_on: string;
  state: "submitted" | "approved" | "returned"; revision: number; drafted_by: string; submitted_by: string; decided_by: string | null; decision_reason: string | null;
  mine: boolean; can_revise: boolean; in_period: boolean; goals: PlanGoal[]; measures: PlanMeasures };

/** Counts over the linked actions (and their milestones) matching `filter`, in the college's time zone. */
const measuresOf = (filter: string) => `(SELECT json_build_object(
    'actions',count(*) FILTER (WHERE a.state<>'dropped'),'open',count(*) FILTER (WHERE a.state='open'),
    'overdue',count(*) FILTER (WHERE a.state='open' AND a.due_on < ${today}),'done',count(*) FILTER (WHERE a.state='done'),
    'on_time',count(*) FILTER (WHERE a.state='done' AND (a.closed_at AT TIME ZONE i.timezone)::date <= a.due_on),'dropped',count(*) FILTER (WHERE a.state='dropped'),
    'milestones',coalesce(sum(ms.total),0),'milestones_met',coalesce(sum(ms.met),0),'milestones_on_time',coalesce(sum(ms.on_time),0),
    'milestones_overdue',coalesce(sum(ms.overdue) FILTER (WHERE a.state='open'),0))
  FROM improvement_action a CROSS JOIN LATERAL (SELECT count(*) AS total,count(m.done_at) AS met,
      count(*) FILTER (WHERE (m.done_at AT TIME ZONE i.timezone)::date <= m.due_on) AS on_time,
      count(*) FILTER (WHERE m.done_at IS NULL AND m.due_on < ${today}) AS overdue
    FROM improvement_milestone m WHERE (m.institution_id,m.action_id)=(a.institution_id,a.id)) ms
  WHERE a.institution_id=p.institution_id AND ${filter})`;

export async function improvementPlans(scope: Scope): Promise<Plan[]> {
  if (!["principal", "admin", "hod", "faculty"].includes(scope.role)) return [];
  return (await db.query<Plan>(`SELECT p.id,p.title,p.purpose,d.name AS department,p.department_id,to_char(p.starts_on,'YYYY-MM-DD') AS starts_on,
      to_char(p.ends_on,'YYYY-MM-DD') AS ends_on,p.state,p.revision,du.name AS drafted_by,su.name AS submitted_by,xu.name AS decided_by,p.decision_reason,
      p.drafted_by=$2 AS mine,${today} BETWEEN p.starts_on AND p.ends_on AS in_period,
      (p.state<>'approved' AND p.drafted_role=$3 AND (($3='admin') OR ($3='hod' AND p.department_id IN (${hodDepartments})))) AS can_revise,
      coalesce((SELECT json_agg(json_build_object('id',g.id,'position',g.position,'goal',g.goal,'target',g.target,
          'measures',${measuresOf("a.plan_id=p.id AND a.goal_id=g.id")}) ORDER BY g.position)
        FROM improvement_plan_goal g WHERE (g.institution_id,g.plan_id,g.revision)=(p.institution_id,p.id,p.revision)),'[]') AS goals,
      ${measuresOf("a.plan_id=p.id")} AS measures
    FROM improvement_plan p JOIN institution i ON i.id=p.institution_id JOIN "user" du ON du.id=p.drafted_by JOIN "user" su ON su.id=p.submitted_by
    LEFT JOIN "user" xu ON xu.id=p.decided_by LEFT JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    WHERE p.institution_id=$1 AND ${readable}
    ORDER BY array_position(ARRAY['submitted','returned','approved'],p.state),p.ends_on,p.title LIMIT 100`,
  [scope.institution, scope.account, scope.role])).rows;
}

/** Departments the caller may draft a plan for: any (or none) for the office, their own for a department head. */
export async function planDepartments(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "hod") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1 AND ${member}
      AND ($3='admin' OR d.id IN (${hodDepartments})) ORDER BY d.name`, [scope.institution, scope.account, scope.role])).rows;
}

/** Goals of approved plans in their period that an action the caller creates (in `department`, or institution-wide) may link to. */
export async function linkableGoals(scope: Scope) {
  if (scope.role !== "principal" && scope.role !== "hod") return [];
  return (await db.query<{ plan: string; goal: string; label: string; department_id: string | null; starts_on: string; ends_on: string }>(
    `SELECT p.id AS plan,g.id AS goal,p.title||' · Goal '||g.position||': '||g.goal AS label,p.department_id,
       to_char(p.starts_on,'YYYY-MM-DD') AS starts_on,to_char(p.ends_on,'YYYY-MM-DD') AS ends_on
     FROM improvement_plan p JOIN improvement_plan_goal g ON (g.institution_id,g.plan_id,g.revision)=(p.institution_id,p.id,p.revision)
     WHERE p.institution_id=$1 AND p.state='approved' AND p.ends_on >= ${today} AND ${member}
       AND (($3='principal' AND p.department_id IS NULL) OR ($3='hod' AND (p.department_id IS NULL OR p.department_id IN (${hodDepartments}))))
     ORDER BY p.title,g.position`, [scope.institution, scope.account, scope.role])).rows;
}

const goalSchema = z.object({ goal: z.string().trim().min(1).max(300), target: z.string().trim().min(1).max(300) });
const planFields = {
  title: z.string().trim().min(1).max(160), purpose: z.string().trim().min(1).max(1000), starts: z.iso.date(), ends: z.iso.date(),
  goals: z.array(goalSchema).min(1, { message: "Add at least one goal with its target." }).max(MAX_GOALS),
};
const draftInput = z.object({ ...planFields, department: z.uuid().optional() }).refine(v => v.starts <= v.ends, { message: "The plan must end on or after its start." });
const reviseInput = z.object({ ...planFields, plan: z.uuid(), revision: z.coerce.number().int().min(1) })
  .refine(v => v.starts <= v.ends, { message: "The plan must end on or after its start." });

async function lockMember(client: PoolClient, scope: Scope) {
  if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, scope.role])).rowCount) throw unavailable();
}
async function insertGoals(client: PoolClient, scope: Scope, plan: string, revision: number, goals: z.infer<typeof goalSchema>[]) {
  for (const [index, goal] of goals.entries()) {
    await client.query("INSERT INTO improvement_plan_goal (institution_id,plan_id,revision,position,goal,target) VALUES ($1,$2,$3,$4,$5,$6)",
      [scope.institution, plan, revision, index + 1, goal.goal, goal.target]);
  }
}

/** The office (any department or none) or a department head (their own department) drafts a plan and sends it to the principal. */
export function draftPlan(scope: Scope, raw: unknown) {
  const input = draftInput.parse(raw);
  if (scope.role !== "admin" && scope.role !== "hod") throw unavailable();
  if (scope.role === "hod" && !input.department) throw new WorkflowError("Choose your department.");
  return transaction(async client => {
    await lockMember(client, scope);
    if (input.department && !(await client.query(`SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=$4 AND ($3='admin' OR d.id IN (${hodDepartments}))`,
      [scope.institution, scope.account, scope.role, input.department])).rowCount) throw new WorkflowError(scope.role === "hod" ? "Choose your department." : "Choose a department of this college.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO improvement_plan (institution_id,department_id,title,purpose,starts_on,ends_on,drafted_by,drafted_role,submitted_by)
      SELECT $1,$4,$5,$6,$7,$8,$2,$3,$2 WHERE $8::date >= ${today} RETURNING id`,
    [scope.institution, scope.account, scope.role, input.department ?? null, input.title, input.purpose, input.starts, input.ends]);
    if (!row) throw new WorkflowError("Choose an end date from today onward.");
    await insertGoals(client, scope, row.id, 1, input.goals);
    await audit(client, scope, row.id, "improvement_plan.submitted", 1);
    return row.id;
  });
}

/** The drafting office or department head revises a plan that waits or was returned; it goes back to the principal as a new revision. */
export function revisePlan(scope: Scope, raw: unknown) {
  const input = reviseInput.parse(raw);
  if (scope.role !== "admin" && scope.role !== "hod") throw unavailable();
  return transaction(async client => {
    await lockMember(client, scope);
    const { rows: [plan] } = await client.query<{ state: string; revision: number }>(`SELECT p.state,p.revision FROM improvement_plan p
      WHERE p.institution_id=$1 AND p.id=$4 AND p.drafted_role=$3 AND ($3='admin' OR p.department_id IN (${hodDepartments})) FOR UPDATE`,
    [scope.institution, scope.account, scope.role, input.plan]);
    if (!plan) throw unavailable();
    if (plan.state === "approved") throw new WorkflowError("An approved plan cannot be changed.");
    if (plan.revision !== input.revision) throw new WorkflowError("This plan changed since you opened it. Refresh to see the current version.");
    const next = plan.revision + 1;
    const { rowCount } = await client.query(`UPDATE improvement_plan SET title=$3,purpose=$4,starts_on=$5,ends_on=$6,revision=$7,state='submitted',
        submitted_by=$8,submitted_at=clock_timestamp(),decided_by=NULL,decided_at=NULL,decision_reason=NULL
      WHERE institution_id=$1 AND id=$2 AND $6::date >= (clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date`,
    [scope.institution, input.plan, input.title, input.purpose, input.starts, input.ends, next, scope.account]);
    if (!rowCount) throw new WorkflowError("Choose an end date from today onward.");
    await insertGoals(client, scope, input.plan, next, input.goals);
    await audit(client, scope, input.plan, "improvement_plan.revised", next);
    return next;
  });
}

const decideInput = z.object({ plan: z.uuid(), revision: z.coerce.number().int().min(1), decision: z.enum(["approve", "return"]),
  reason: z.string().trim().max(500).optional().transform(v => v || undefined) })
  .refine(v => v.decision === "approve" || v.reason, { message: "Give a reason for returning the plan." });
/** The principal approves or returns the revision they read; a plan revised in the meantime is refused. */
export function decidePlan(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  if (scope.role !== "principal") throw unavailable();
  return transaction(async client => {
    await lockMember(client, scope);
    const { rows: [plan] } = await client.query<{ state: string; revision: number; goals: number }>(`SELECT p.state,p.revision,
        (SELECT count(*)::int FROM improvement_plan_goal g WHERE (g.institution_id,g.plan_id,g.revision)=(p.institution_id,p.id,p.revision)) AS goals
      FROM improvement_plan p WHERE p.institution_id=$1 AND p.id=$2 FOR UPDATE`, [scope.institution, input.plan]);
    if (!plan) throw unavailable();
    if (plan.state !== "submitted") throw new WorkflowError("This plan is not awaiting your decision.");
    if (plan.revision !== input.revision) throw new WorkflowError("This plan changed since you opened it. Refresh to see the current version.");
    if (!plan.goals) throw new WorkflowError("This plan has no goals to approve.");
    await client.query("UPDATE improvement_plan SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.plan, input.decision === "approve" ? "approved" : "returned", scope.account, input.reason ?? null]);
    await audit(client, scope, input.plan, `improvement_plan.${input.decision === "approve" ? "approved" : "returned"}`, plan.revision);
  });
}

/**
 * Inside an action write: checks that `goal` belongs to an approved plan still in its period, that the action's level fits the
 * plan (an institution action links to an institution-wide plan; a department action to its department's or an
 * institution-wide plan) and that the action is due within the plan's period.
 */
export async function checkGoalLink(client: PoolClient, scope: Scope, link: { plan: string; goal: string }, action: { department: string | null; due: string }) {
  const { rows: [row] } = await client.query<{ fits: boolean }>(`SELECT $6::date BETWEEN p.starts_on AND p.ends_on AS fits
    FROM improvement_plan p JOIN improvement_plan_goal g ON (g.institution_id,g.plan_id,g.revision)=(p.institution_id,p.id,p.revision)
    WHERE p.institution_id=$1 AND p.id=$2 AND g.id=$3 AND p.state='approved' AND p.ends_on >= ${today}
      AND (p.department_id IS NULL OR p.department_id IS NOT DISTINCT FROM $4::uuid) AND ($4::uuid IS NOT NULL OR p.department_id IS NULL)
      AND ($5 <> 'hod' OR p.department_id IS NULL OR p.department_id IN (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$7 AND role='hod' AND ended_at IS NULL))
    FOR SHARE OF p`, [scope.institution, link.plan, link.goal, action.department, scope.role, action.due, scope.account]);
  if (!row) throw new WorkflowError("Choose a goal of an approved plan that fits this action.");
  if (!row.fits) throw new WorkflowError("The action must be due within the plan's period.");
}

const linkInput = z.object({ action: z.uuid(), plan: z.uuid(), goal: z.uuid() });
/** The creator of an open action that has no plan yet links it to a goal of an approved plan. */
export function linkActionToPlan(scope: Scope, raw: unknown) {
  const input = linkInput.parse(raw);
  if (scope.role !== "principal" && scope.role !== "hod") throw unavailable();
  return transaction(async client => {
    await lockMember(client, scope);
    const { rows: [action] } = await client.query<{ department_id: string | null; due_on: string }>(`SELECT department_id,to_char(due_on,'YYYY-MM-DD') AS due_on
      FROM improvement_action WHERE institution_id=$1 AND id=$2 AND created_by=$3 AND state='open' AND plan_id IS NULL FOR UPDATE`,
    [scope.institution, input.action, scope.account]);
    if (!action) throw new WorkflowError("Only the creator of an open action without a plan can link it.");
    await checkGoalLink(client, scope, input, { department: action.department_id, due: action.due_on });
    await client.query("UPDATE improvement_action SET plan_id=$3,goal_id=$4 WHERE institution_id=$1 AND id=$2", [scope.institution, input.action, input.plan, input.goal]);
    await audit(client, scope, input.action, "improvement.linked_to_plan");
  });
}
