import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Upload } from "./files";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// CR-024 milestone outputs, CR-036 experiment records and CR-037 verified individual contributions on approved research
// projects (db/218–220). The supervising teacher is the project lead while they are a current teacher in the project's
// department; members are current students on the project's opt-in research team (lib/research-teams.ts) who still take a
// course in that department; the department head reads outputs and experiments. Nobody else reads any of it.
// Every query here binds $1 institution and $2 the caller's account, with p the research project.
const rosterIn = (who: string, role: string) => `EXISTS (SELECT 1 FROM roster xr JOIN offering xo ON (xo.institution_id,xo.id)=(xr.institution_id,xr.offering_id)
  JOIN course xc ON (xc.institution_id,xc.id)=(xo.institution_id,xo.course_id)
  WHERE xr.institution_id=p.institution_id AND xr.account_id=${who} AND xr.role='${role}' AND xr.ended_at IS NULL AND xc.department_id=p.department_id)`;
const activeAs = (who: string, role: string) => `EXISTS (SELECT 1 FROM membership xm WHERE xm.institution_id=p.institution_id
  AND xm.account_id=${who} AND xm.role='${role}' AND xm.ended_at IS NULL)`;
const supervisorIs = (who: string) => `(p.lead_id=${who} AND ${activeAs(who, "faculty")} AND ${rosterIn(who, "faculty")})`;
const memberIs = (who: string) => `(EXISTS (SELECT 1 FROM research_team_member tm WHERE tm.institution_id=p.institution_id AND tm.project_id=p.id
  AND tm.student_id=${who} AND tm.ended_at IS NULL) AND ${activeAs(who, "student")} AND ${rosterIn(who, "student")})`;
const headOf = `EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=p.institution_id AND hm.account_id=$2 AND hm.role='hod'
  AND hm.department_id=p.department_id AND hm.ended_at IS NULL)`;
/** The caller's tie to project p under their current role, as SQL. */
function tie(role: Scope["role"], writer = false) {
  if (role === "faculty") return supervisorIs("$2");
  if (role === "student") return memberIs("$2");
  return role === "hod" && !writer ? headOf : "false";
}
const unavailable = () => new WorkflowError("This research action is unavailable.");
const text = (max: number) => z.string().trim().min(1).max(max);

/** Locks the approved project the caller works on, or refuses. */
async function workOn(client: { query: typeof db.query }, scope: Scope, project: string, supervisorOnly = false) {
  if (supervisorOnly ? scope.role !== "faculty" : !["faculty", "student"].includes(scope.role)) throw unavailable();
  const { rows: [row] } = await client.query<{ state: string; lead_id: string }>(`SELECT p.state,p.lead_id FROM research_project p
    WHERE p.institution_id=$1 AND p.id=$3 AND ${tie(scope.role, true)} FOR UPDATE OF p`, [scope.institution, scope.account, project]);
  if (!row || row.state !== "approved") throw unavailable();
  return row;
}

export type Output = { id: string; author: string; mine: boolean; summary: string; file_name: string | null;
  state: "submitted" | "accepted" | "changes"; review_note: string | null; submitted_at: Date; late: boolean };
export type Milestone = { id: string; title: string; due_on: string; done: boolean; overdue: boolean; outputs: Output[] };
export type Revision = { revision: number; method: string; materials: string; observations: string; evidence: string;
  change_note: string | null; author: string; created_at: Date };
export type Experiment = { id: string; title: string; current_revision: number; locked: boolean; locked_by: string | null; revisions: Revision[] };
export type Contribution = { id: string; student: string; mine: boolean; title: string; description: string | null; file_name: string | null;
  state: "submitted" | "verified" | "declined"; withdrawn: boolean; review_note: string | null; reviewer: string; consent_at: Date; reviewed_at: Date | null };
export type Workspace = { id: string; title: string; summary: string; department: string; lead: string; state: string; timezone: string;
  relation: "supervisor" | "member" | "hod"; milestones: Milestone[]; experiments: Experiment[]; contributions: Contribution[] };

/** The project workspace for its supervisor, a current team member or the department head; null for anyone else. */
export async function projectWorkspace(scope: Scope, project: string): Promise<Workspace | null> {
  if (!z.uuid().safeParse(project).success || !["faculty", "student", "hod"].includes(scope.role)) return null;
  const values = [scope.institution, scope.account, project];
  const { rows: [head] } = await db.query<Omit<Workspace, "relation" | "milestones" | "experiments" | "contributions">>(`SELECT p.id,p.title,p.summary,
      d.name AS department,u.name AS lead,p.state,i.timezone
    FROM research_project p JOIN institution i ON i.id=p.institution_id JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id) JOIN "user" u ON u.id=p.lead_id
    WHERE p.institution_id=$1 AND p.id=$3 AND p.state IN ('approved','completed') AND ${tie(scope.role)}`, values);
  if (!head) return null;
  const relation = scope.role === "faculty" ? "supervisor" : scope.role === "student" ? "member" : "hod";
  const [milestones, experiments, contributions] = await Promise.all([
    db.query<Milestone>(`SELECT m.id,m.title,to_char(m.due_on,'YYYY-MM-DD') AS due_on,m.done_at IS NOT NULL AS done,
        m.done_at IS NULL AND m.due_on < (clock_timestamp() AT TIME ZONE i.timezone)::date AS overdue,
        coalesce((SELECT json_agg(json_build_object('id',o.id,'author',${studentName("$1", "a.id", "a.name")},'mine',o.submitted_by=$2,'summary',o.summary,'file_name',o.file_name,
          'state',o.state,'review_note',o.review_note,'submitted_at',o.submitted_at,
          'late',(o.submitted_at AT TIME ZONE i.timezone)::date > m.due_on) ORDER BY o.submitted_at DESC)
          FROM research_output o JOIN "user" a ON a.id=o.submitted_by WHERE (o.institution_id,o.milestone_id)=(m.institution_id,m.id)),'[]') AS outputs
      FROM research_milestone m JOIN institution i ON i.id=m.institution_id
      WHERE m.institution_id=$1 AND m.project_id=$3 ORDER BY m.due_on,m.title,m.id`, values),
    db.query<Experiment>(`SELECT e.id,e.title,e.current_revision,e.locked_revision IS NOT NULL AS locked,l.name AS locked_by,
        coalesce((SELECT json_agg(json_build_object('revision',r.revision,'method',r.method,'materials',r.materials,'observations',r.observations,
          'evidence',r.evidence,'change_note',r.change_note,'author',${studentName("$1", "a.id", "a.name")},'created_at',r.created_at) ORDER BY r.revision DESC)
          FROM research_experiment_revision r JOIN "user" a ON a.id=r.author_id WHERE (r.institution_id,r.experiment_id)=(e.institution_id,e.id)),'[]') AS revisions
      FROM research_experiment e LEFT JOIN "user" l ON l.id=e.locked_by
      WHERE e.institution_id=$1 AND e.project_id=$2 ORDER BY e.created_at,e.id`, [scope.institution, project]),
    // Contributions: the student sees their own; the named reviewer sees those sent to them, without the content once consent is withdrawn.
    scope.role === "hod" ? { rows: [] as Contribution[] } : db.query<Contribution>(`SELECT c.id,${studentName("$1", "s.id", "s.name")} AS student,c.student_id=$2 AS mine,c.title,
        CASE WHEN c.withdrawn_at IS NULL THEN c.description END AS description,CASE WHEN c.withdrawn_at IS NULL THEN c.file_name END AS file_name,
        c.state,c.withdrawn_at IS NOT NULL AS withdrawn,c.review_note,r.name AS reviewer,c.consent_at,c.reviewed_at
      FROM research_contribution c JOIN "user" s ON s.id=c.student_id JOIN "user" r ON r.id=c.reviewer_id
      WHERE c.institution_id=$1 AND c.project_id=$3 AND ${scope.role === "student" ? "c.student_id=$2" : "c.reviewer_id=$2"}
      ORDER BY (c.state='submitted' AND c.withdrawn_at IS NULL) DESC,c.consent_at DESC,c.id`, values),
  ]);
  return { ...head, relation, milestones: milestones.rows, experiments: experiments.rows, contributions: contributions.rows };
}

/** The research projects whose workspace the caller can open (for links from Careers and Development and research). */
export async function workspaceProjects(scope: Scope) {
  if (!["faculty", "student", "hod"].includes(scope.role)) return [];
  return (await db.query<{ id: string; title: string }>(`SELECT p.id,p.title FROM research_project p
    WHERE p.institution_id=$1 AND p.state IN ('approved','completed') AND ${tie(scope.role)} ORDER BY p.created_at DESC,p.id LIMIT 50`,
  [scope.institution, scope.account])).rows;
}

// ---- CR-024: milestone outputs --------------------------------------------------------------------------------------
const outputInput = z.object({ milestone: z.uuid(), summary: text(2000) });
export async function submitOutput(scope: Scope, raw: unknown, file: Upload | null = null) {
  const input = outputInput.parse(raw);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    const { rows: [m] } = await client.query<{ project_id: string; done: boolean; accepted: boolean }>(`SELECT m.project_id,m.done_at IS NOT NULL AS done,
        EXISTS (SELECT 1 FROM research_output o WHERE (o.institution_id,o.milestone_id)=(m.institution_id,m.id) AND o.state='accepted') AS accepted
      FROM research_milestone m WHERE m.institution_id=$1 AND m.id=$2`, [scope.institution, input.milestone]);
    if (!m) throw unavailable();
    await workOn(client, scope, m.project_id);
    if (m.done || m.accepted) throw new WorkflowError("This milestone already has an accepted outcome.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO research_output (institution_id,milestone_id,submitted_by,summary,file_name,file_mime,file_bytes)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.milestone, scope.account, input.summary, file?.filename ?? null, file?.mime ?? null, file?.bytes ?? null]);
      await audit(client, scope, row.id, "research.output_submitted");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("An output for this milestone is already waiting for review.");
      throw error;
    }
  });
}

const reviewOutputInput = z.object({ output: z.uuid(), decision: z.enum(["accept", "changes"]), note: z.string().trim().max(1000) })
  .refine(value => value.decision === "accept" || value.note.length > 0, { message: "Say what needs to change." });
export async function reviewOutput(scope: Scope, raw: unknown) {
  const input = reviewOutputInput.parse(raw);
  if (scope.role !== "faculty") throw unavailable();
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ project_id: string }>(`UPDATE research_output o SET state=$4,reviewed_by=$2,reviewed_at=clock_timestamp(),review_note=$5
      FROM research_milestone m JOIN research_project p ON (p.institution_id,p.id)=(m.institution_id,m.project_id)
      WHERE o.institution_id=$1 AND o.id=$3 AND (m.institution_id,m.id)=(o.institution_id,o.milestone_id) AND o.state='submitted'
        AND p.state='approved' AND ${supervisorIs("$2")} RETURNING p.id AS project_id`,
    [scope.institution, scope.account, input.output, input.decision === "accept" ? "accepted" : "changes", input.note || null]);
    if (!row) throw new WorkflowError("This output is not waiting for your review.");
    await audit(client, scope, input.output, `research.output_${input.decision === "accept" ? "accepted" : "changes_requested"}`);
  });
}

// ---- CR-036: experiment records ---------------------------------------------------------------------------------------
const body = { method: text(4000), materials: text(2000), observations: text(4000), evidence: text(2000) };
const startInput = z.object({ project: z.uuid(), title: text(160), ...body });
export async function startExperiment(scope: Scope, raw: unknown) {
  const input = startInput.parse(raw);
  return transaction(async client => {
    await workOn(client, scope, input.project);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO research_experiment (institution_id,project_id,title,created_by)
      VALUES ($1,$2,$3,$4) RETURNING id`, [scope.institution, input.project, input.title, scope.account]);
    await client.query(`INSERT INTO research_experiment_revision (institution_id,experiment_id,revision,method,materials,observations,evidence,author_id)
      VALUES ($1,$2,1,$3,$4,$5,$6,$7)`, [scope.institution, row.id, input.method, input.materials, input.observations, input.evidence, scope.account]);
    await audit(client, scope, row.id, "research.experiment_started", 1);
    return row.id;
  });
}

async function experimentFor(client: { query: typeof db.query }, scope: Scope, experiment: string) {
  const { rows: [e] } = await client.query<{ project_id: string; current_revision: number; locked: boolean }>(`SELECT e.project_id,e.current_revision,
      e.locked_revision IS NOT NULL AS locked FROM research_experiment e WHERE e.institution_id=$1 AND e.id=$2 FOR UPDATE`, [scope.institution, experiment]);
  if (!e) throw unavailable();
  return e;
}

const reviseInput = z.object({ experiment: z.uuid(), expected: z.number().int().positive(), note: text(500), ...body });
export async function reviseExperiment(scope: Scope, raw: unknown) {
  const input = reviseInput.parse(raw);
  return transaction(async client => {
    const e = await experimentFor(client, scope, input.experiment);
    await workOn(client, scope, e.project_id);
    if (e.locked) throw new WorkflowError("The supervisor locked this experiment record. It can no longer be edited.");
    if (e.current_revision !== input.expected) throw new WorkflowError("Someone saved a newer revision. Refresh before editing.");
    const revision = input.expected + 1;
    await client.query(`INSERT INTO research_experiment_revision (institution_id,experiment_id,revision,method,materials,observations,evidence,change_note,author_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [scope.institution, input.experiment, revision, input.method, input.materials, input.observations, input.evidence, input.note, scope.account]);
    await client.query("UPDATE research_experiment SET current_revision=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.experiment, revision]);
    await audit(client, scope, input.experiment, "research.experiment_revised", revision);
    return revision;
  });
}

export async function lockExperiment(scope: Scope, raw: unknown) {
  const input = z.object({ experiment: z.uuid(), expected: z.number().int().positive() }).parse(raw);
  return transaction(async client => {
    const e = await experimentFor(client, scope, input.experiment);
    await workOn(client, scope, e.project_id, true);
    if (e.locked) throw new WorkflowError("This experiment record is already locked.");
    if (e.current_revision !== input.expected) throw new WorkflowError("Someone saved a newer revision. Refresh before locking.");
    await client.query(`UPDATE research_experiment SET locked_revision=current_revision,locked_by=$3,locked_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.experiment, scope.account]);
    await audit(client, scope, input.experiment, "research.experiment_locked", input.expected);
  });
}

// ---- CR-037: verified individual contributions -----------------------------------------------------------------------
const contributionInput = z.object({ project: z.uuid(), title: text(160), description: text(2000), consent: z.literal("on") });
export async function submitContribution(scope: Scope, raw: unknown, file: Upload | null = null) {
  const input = contributionInput.parse(raw);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    const project = await workOn(client, scope, input.project);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO research_contribution
        (institution_id,project_id,student_id,reviewer_id,title,description,file_name,file_mime,file_bytes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [scope.institution, input.project, scope.account, project.lead_id, input.title, input.description,
      file?.filename ?? null, file?.mime ?? null, file?.bytes ?? null]);
    await audit(client, scope, row.id, "research.contribution_submitted");
    return row.id;
  });
}

const reviewContributionInput = z.object({ contribution: z.uuid(), decision: z.enum(["verify", "decline"]), note: z.string().trim().max(1000) })
  .refine(value => value.decision === "verify" || value.note.length > 0, { message: "Give a reason for declining." });
export async function reviewContribution(scope: Scope, raw: unknown) {
  const input = reviewContributionInput.parse(raw);
  if (scope.role !== "faculty") throw unavailable();
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ project_id: string }>(`UPDATE research_contribution c SET state=$4,reviewed_at=clock_timestamp(),review_note=$5
      FROM research_project p WHERE c.institution_id=$1 AND c.id=$3 AND (p.institution_id,p.id)=(c.institution_id,c.project_id)
        AND c.reviewer_id=$2 AND c.state='submitted' AND c.withdrawn_at IS NULL AND p.state IN ('approved','completed') AND ${supervisorIs("$2")}
      RETURNING p.id AS project_id`, [scope.institution, scope.account, input.contribution, input.decision === "verify" ? "verified" : "declined", input.note || null]);
    if (!row) throw new WorkflowError("This contribution is not waiting for your review.");
    await audit(client, scope, input.contribution, `research.contribution_${input.decision === "verify" ? "verified" : "declined"}`);
  });
}

/** Withdraws consent: the contribution leaves the portfolio and the reviewer's view of its content at once. */
export async function withdrawContribution(scope: Scope, raw: unknown) {
  const input = z.object({ contribution: z.uuid() }).parse(raw);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ project_id: string }>(`UPDATE research_contribution SET withdrawn_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$3 AND student_id=$2 AND withdrawn_at IS NULL RETURNING project_id`, [scope.institution, scope.account, input.contribution]);
    if (!row) throw new WorkflowError("This contribution is already withdrawn or is not yours.");
    await audit(client, scope, input.contribution, "research.contribution_withdrawn");
  });
}

// ---- Private files ----------------------------------------------------------------------------------------------------
export async function researchFile(scope: Scope, kind: "output" | "contribution", id: string) {
  if (!z.uuid().safeParse(id).success || !["faculty", "student", "hod"].includes(scope.role)) return null;
  const sql = kind === "output"
    ? `SELECT o.file_name AS filename,o.file_mime AS mime,o.file_bytes AS bytes FROM research_output o
        JOIN research_milestone m ON (m.institution_id,m.id)=(o.institution_id,o.milestone_id)
        JOIN research_project p ON (p.institution_id,p.id)=(m.institution_id,m.project_id)
        WHERE o.institution_id=$1 AND o.id=$3 AND o.file_bytes IS NOT NULL AND p.state IN ('approved','completed') AND ${tie(scope.role)}`
    : `SELECT c.file_name AS filename,c.file_mime AS mime,c.file_bytes AS bytes FROM research_contribution c
        JOIN research_project p ON (p.institution_id,p.id)=(c.institution_id,c.project_id)
        WHERE c.institution_id=$1 AND c.id=$3 AND c.file_bytes IS NOT NULL AND c.withdrawn_at IS NULL
          AND ((c.student_id=$2 AND ${activeAs("$2", "student")} AND $4='student') OR (c.reviewer_id=$2 AND $4='faculty' AND ${supervisorIs("$2")}))`;
  const values: unknown[] = [scope.institution, scope.account, id];
  if (kind === "contribution") values.push(scope.role);
  return (await db.query<{ filename: string; mime: string; bytes: Buffer }>(sql, values)).rows[0] ?? null;
}
