import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// FC-025 / DH-016: professional development records verified by the department head.
// DH-017 / FC-021 / LE-012: departmental research projects approved by the HOD, with milestones and evidence.
const unavailable = stale;
// Departments the caller currently teaches in ($1 institution, $2 account).
const teachesIn = `SELECT DISTINCT c.department_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
  WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL`;
const hodDepartments = `SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL`;

export async function teachingDepartments(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT id,name FROM department WHERE institution_id=$1 AND id IN (${teachesIn}) ORDER BY name`,
    [scope.institution, scope.account])).rows;
}

export type DevRecord = { id: string; faculty: string; department: string; title: string; completed_on: string; hours: number; evidence: string;
  state: "submitted" | "verified" | "returned"; decision_reason: string | null; created_at: Date };
export async function developmentRecords(scope: Scope) {
  const where = scope.role === "faculty" ? "r.faculty_id=$2 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL)"
    : scope.role === "hod" ? `r.department_id IN (${hodDepartments})` : null;
  if (!where) return [];
  return (await db.query<DevRecord>(`SELECT r.id,u.name AS faculty,d.name AS department,r.title,to_char(r.completed_on,'YYYY-MM-DD') AS completed_on,
      r.hours::float8 AS hours,r.evidence,r.state,r.decision_reason,r.created_at
    FROM development_record r JOIN "user" u ON u.id=r.faculty_id JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id)
    WHERE r.institution_id=$1 AND ${where} ORDER BY (r.state='submitted') DESC,r.completed_on DESC LIMIT 200`, [scope.institution, scope.account])).rows;
}

const devInput = z.object({ department: z.uuid(), title: z.string().trim().min(1).max(160), completed: z.iso.date(),
  hours: z.coerce.number().positive().max(500), evidence: z.string().trim().min(1).max(1000), plan: z.uuid().optional() });
export function addDevelopmentRecord(scope: Scope, raw: unknown) {
  const input = devInput.parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO development_record (institution_id,faculty_id,department_id,title,completed_on,hours,evidence)
      SELECT $1,$2,$3,$4,$5,$6,$7 FROM institution i WHERE i.id=$1 AND $3::uuid IN (${teachesIn})
        AND $5::date <= (clock_timestamp() AT TIME ZONE i.timezone)::date RETURNING id`,
    [scope.institution, scope.account, input.department, input.title, input.completed, input.hours, input.evidence]);
    if (!row) throw new WorkflowError("Choose a department you teach in and a completion date that has passed.");
    if (input.plan) {
      const { rowCount } = await client.query(`UPDATE development_plan SET record_id=$4 WHERE institution_id=$1 AND id=$3 AND faculty_id=$2
        AND record_id IS NULL AND dropped_at IS NULL`, [scope.institution, scope.account, input.plan, row.id]);
      if (!rowCount) throw new WorkflowError("That plan is not open any more. Refresh and try again.");
    }
    await audit(client, scope, row.id, "development.recorded");
    return row.id;
  });
}

// FC-025: plans ahead of the record. Recording with a plan marks that plan done.
const planInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("plan"), department: z.uuid(), title: z.string().trim().min(1).max(160), target: z.iso.date(),
    hours: z.coerce.number().positive().max(500) }),
  z.object({ operation: z.literal("drop"), plan: z.uuid() }),
]);
export async function changeDevelopmentPlan(scope: Scope, raw: unknown) {
  const input = planInput.parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    let id: string;
    if (input.operation === "plan") {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO development_plan (institution_id,faculty_id,department_id,title,target_on,hours)
        SELECT $1,$2,$3,$4,$5,$6 FROM institution i WHERE i.id=$1 AND $3::uuid IN (${teachesIn})
          AND $5::date > (clock_timestamp() AT TIME ZONE i.timezone)::date RETURNING id`,
        [scope.institution, scope.account, input.department, input.title, input.target, input.hours]);
      if (!row) throw new WorkflowError("Choose a department you teach in and a future target date.");
      id = row.id;
    } else {
      const { rowCount } = await client.query(`UPDATE development_plan SET dropped_at=clock_timestamp() WHERE institution_id=$1 AND id=$3 AND faculty_id=$2
        AND record_id IS NULL AND dropped_at IS NULL AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL)`,
        [scope.institution, scope.account, input.plan]);
      if (!rowCount) throw unavailable();
      id = input.plan;
    }
    await audit(client, scope, id, `development.${input.operation === "plan" ? "planned" : "plan_dropped"}`);
    return id;
  });
}

// DH-016: the HOD nominates current teachers of one of their departments for a training activity, as plans on their behalf.
const nominateInput = z.object({ department: z.uuid(), title: z.string().trim().min(1).max(160), target: z.iso.date(),
  hours: z.coerce.number().positive().max(500), faculty: z.array(z.string().min(1).max(100)).min(1).max(60) });
export function nominateTraining(scope: Scope, raw: unknown) {
  const input = nominateInput.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  const faculty = [...new Set(input.faculty)];
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, input.department]);
    if (!rowCount) throw unavailable();
    const { rows } = await client.query<{ id: string; faculty_id: string }>(`INSERT INTO development_plan (institution_id,faculty_id,department_id,title,target_on,hours,nominated_by)
      SELECT $1,f.id,$3,$4,$5,$6,$2 FROM unnest($7::text[]) AS f(id) JOIN institution i ON i.id=$1
      WHERE $5::date > (clock_timestamp() AT TIME ZONE i.timezone)::date
        AND EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
          JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
          JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
          WHERE r.institution_id=$1 AND r.account_id=f.id AND r.role='faculty' AND r.ended_at IS NULL AND c.department_id=$3)
      RETURNING id,faculty_id`, [scope.institution, scope.account, input.department, input.title, input.target, input.hours, faculty]);
    if (rows.length !== faculty.length) throw new WorkflowError("Choose a future date and teachers who currently teach in this department.");
    for (const row of rows) await audit(client, scope, row.id, "development.nominated", undefined, row.faculty_id);
    return rows.map(r => r.id);
  });
}

/** Teachers an HOD may nominate, per department they head. */
export async function nominationChoices(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<{ department_id: string; department: string; id: string; name: string }>(`SELECT DISTINCT d.id AS department_id,d.name AS department,u.id,u.name
    FROM membership h JOIN department d ON (d.institution_id,d.id)=(h.institution_id,h.department_id)
    JOIN course c ON (c.institution_id,c.department_id)=(d.institution_id,d.id) JOIN offering o ON (o.institution_id,o.course_id)=(c.institution_id,c.id)
    JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='faculty' AND r.ended_at IS NULL
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
    JOIN "user" u ON u.id=r.account_id
    WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL ORDER BY d.name,u.name`, [scope.institution, scope.account])).rows;
}

export type Training = { title: string; department: string; target_on: string; nominated: number; planned: number; awaiting: number; verified: number;
  returned: number; dropped: number };
/** DH-016: each nominated training in the HOD's departments, with where its nominees are: planned, record awaiting verification, verified, returned, dropped. */
export async function trainingCoordination(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<Training>(`SELECT p.title,d.name AS department,to_char(min(p.target_on),'YYYY-MM-DD') AS target_on,count(*)::int AS nominated,
      count(*) FILTER (WHERE p.record_id IS NULL AND p.dropped_at IS NULL)::int AS planned,
      count(*) FILTER (WHERE r.state='submitted')::int AS awaiting,count(*) FILTER (WHERE r.state='verified')::int AS verified,
      count(*) FILTER (WHERE r.state='returned')::int AS returned,count(*) FILTER (WHERE p.dropped_at IS NOT NULL)::int AS dropped
    FROM development_plan p JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    LEFT JOIN development_record r ON (r.institution_id,r.id)=(p.institution_id,p.record_id)
    WHERE p.institution_id=$1 AND p.nominated_by IS NOT NULL AND p.department_id IN (${hodDepartments})
    GROUP BY p.department_id,d.name,p.title ORDER BY min(p.target_on),p.title LIMIT 100`, [scope.institution, scope.account])).rows;
}

export type DevPlan = { id: string; faculty: string; department: string; title: string; target_on: string; hours: number; state: "planned" | "done" | "dropped";
  nominated_by: string | null };
/** A teacher's own plans, or an HOD's department plans. */
export async function developmentPlans(scope: Scope) {
  const where = scope.role === "faculty" ? "p.faculty_id=$2 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL)"
    : scope.role === "hod" ? `p.department_id IN (${hodDepartments})` : null;
  if (!where) return [];
  return (await db.query<DevPlan>(`SELECT p.id,u.name AS faculty,d.name AS department,p.title,to_char(p.target_on,'YYYY-MM-DD') AS target_on,p.hours::float8 AS hours,
      CASE WHEN p.record_id IS NOT NULL THEN 'done' WHEN p.dropped_at IS NOT NULL THEN 'dropped' ELSE 'planned' END AS state,nu.name AS nominated_by
    FROM development_plan p JOIN "user" u ON u.id=p.faculty_id JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    LEFT JOIN "user" nu ON nu.id=p.nominated_by
    WHERE p.institution_id=$1 AND ${where} ORDER BY (p.record_id IS NULL AND p.dropped_at IS NULL) DESC,p.target_on LIMIT 200`, [scope.institution, scope.account])).rows;
}

const decideDev = z.object({ record: z.uuid(), decision: z.enum(["verify", "return"]), reason: z.string().trim().min(1).max(500) });
export function decideDevelopmentRecord(scope: Scope, raw: unknown) {
  const input = decideDev.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  return transaction(async client => {
    const { rowCount } = await client.query(`UPDATE development_record SET state=$4,decided_by=$2,decided_at=clock_timestamp(),decision_reason=$5
      WHERE institution_id=$1 AND id=$3 AND state='submitted' AND faculty_id<>$2 AND department_id IN (${hodDepartments})`,
    [scope.institution, scope.account, input.record, input.decision === "verify" ? "verified" : "returned", input.reason]);
    if (!rowCount) throw new WorkflowError("This record is not awaiting your decision.");
    await audit(client, scope, input.record, `development.${input.decision === "verify" ? "verified" : "returned"}`);
  });
}

export type Project = { id: string; title: string; summary: string; department: string; lead: string; lead_id: string;
  state: "proposed" | "approved" | "returned" | "completed"; disclosure: "department" | "institution"; decision_reason: string | null; created_at: Date;
  milestones: { id: string; title: string; due_on: string; done_at: string | null; evidence: string | null }[];
  references: { id: string; citation: string; link: string | null }[] };
/** Lead: own projects. Department teachers: approved projects in their departments. HOD: all in their departments.
 * Principal: approved or completed projects disclosed to the institution (LE-012). */
const projectReader = {
  faculty: `(p.lead_id=$2 OR (p.state IN ('approved','completed') AND p.department_id IN (${teachesIn})))`,
  hod: `p.department_id IN (${hodDepartments})`,
  principal: `p.state IN ('approved','completed') AND p.disclosure='institution' AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='principal' AND m.ended_at IS NULL)`,
};
export async function researchProjects(scope: Scope) {
  const visible = projectReader[scope.role as keyof typeof projectReader];
  if (!visible) return [];
  return (await db.query<Project>(`SELECT p.id,p.title,p.summary,d.name AS department,u.name AS lead,p.lead_id,p.state,p.disclosure,p.decision_reason,p.created_at,
      coalesce((SELECT json_agg(json_build_object('id',m.id,'title',m.title,'due_on',to_char(m.due_on,'YYYY-MM-DD'),'done_at',m.done_at,'evidence',m.evidence) ORDER BY m.due_on)
        FROM research_milestone m WHERE (m.institution_id,m.project_id)=(p.institution_id,p.id)),'[]') AS milestones,
      coalesce((SELECT json_agg(json_build_object('id',x.id,'citation',x.citation,'link',x.link) ORDER BY x.added_at,x.id)
        FROM research_reference x WHERE (x.institution_id,x.project_id)=(p.institution_id,p.id)),'[]') AS references
    FROM research_project p JOIN "user" u ON u.id=p.lead_id JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    WHERE p.institution_id=$1 AND ${visible} ORDER BY (p.state='proposed') DESC,p.created_at DESC LIMIT 100`, [scope.institution, scope.account])).rows;
}

export type PortfolioCell = { department_id: string; department: string; state: Project["state"]; projects: number };
/** Design Bible row 128 portfolio matrix: how many research projects each department has in each state, counted over exactly the
 * projects researchProjects shows the caller (no limit). Principal: approved or completed projects disclosed to the institution.
 * HOD: every project in their departments. Nobody else. */
export async function researchPortfolio(scope: Scope) {
  if (scope.role !== "principal" && scope.role !== "hod") return [];
  return (await db.query<PortfolioCell>(`SELECT d.id AS department_id,d.name AS department,p.state,count(*)::int AS projects
    FROM research_project p JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    WHERE p.institution_id=$1 AND ${projectReader[scope.role]} GROUP BY d.id,d.name,p.state ORDER BY d.name,d.id,p.state`,
  [scope.institution, scope.account])).rows;
}

const proposeInput = z.object({ department: z.uuid(), title: z.string().trim().min(1).max(200), summary: z.string().trim().min(1).max(2000) });
export function proposeProject(scope: Scope, raw: unknown) {
  const input = proposeInput.parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO research_project (institution_id,department_id,lead_id,title,summary)
      SELECT $1,$3,$2,$4,$5 WHERE $3::uuid IN (${teachesIn}) RETURNING id`, [scope.institution, scope.account, input.department, input.title, input.summary]);
    if (!row) throw new WorkflowError("Choose a department you teach in.");
    await audit(client, scope, row.id, "research.proposed");
    return row.id;
  });
}

const decideProjectInput = z.object({ project: z.uuid(), decision: z.enum(["approve", "return"]), reason: z.string().trim().min(1).max(500),
  disclosure: z.enum(["department", "institution"]).default("department") });
export function decideProject(scope: Scope, raw: unknown) {
  const input = decideProjectInput.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  return transaction(async client => {
    const { rowCount } = await client.query(`UPDATE research_project SET state=$4,disclosure=$5,decided_by=$2,decision_reason=$6
      WHERE institution_id=$1 AND id=$3 AND state='proposed' AND department_id IN (${hodDepartments})`,
    [scope.institution, scope.account, input.project, input.decision === "approve" ? "approved" : "returned", input.disclosure, input.reason]);
    if (!rowCount) throw new WorkflowError("This project is not awaiting your decision.");
    await audit(client, scope, input.project, `research.${input.decision === "approve" ? "approved" : "returned"}`);
  });
}

async function leadOf(scope: Scope, project: string, client: { query: typeof db.query }) {
  const { rows: [p] } = await client.query<{ state: string }>(`SELECT p.state FROM research_project p WHERE p.institution_id=$1 AND p.id=$3 AND p.lead_id=$2
    AND p.department_id IN (${teachesIn}) FOR UPDATE`, [scope.institution, scope.account, project]);
  if (scope.role !== "faculty" || p?.state !== "approved") throw unavailable();
}

export function addResearchMilestone(scope: Scope, raw: unknown) {
  const input = z.object({ project: z.uuid(), title: z.string().trim().min(1).max(160), due: z.iso.date() }).parse(raw);
  return transaction(async client => {
    await leadOf(scope, input.project, client);
    await client.query("INSERT INTO research_milestone (institution_id,project_id,title,due_on) VALUES ($1,$2,$3,$4)", [scope.institution, input.project, input.title, input.due]);
    await audit(client, scope, input.project, "research.milestone_set");
  });
}

export function completeResearchMilestone(scope: Scope, raw: unknown) {
  const input = z.object({ milestone: z.uuid(), evidence: z.string().trim().min(1).max(1000) }).parse(raw);
  return transaction(async client => {
    const { rows: [m] } = await client.query<{ project_id: string }>(
      "SELECT project_id FROM research_milestone WHERE institution_id=$1 AND id=$2 AND done_at IS NULL", [scope.institution, input.milestone]);
    if (!m) throw unavailable();
    await leadOf(scope, m.project_id, client);
    await client.query("UPDATE research_milestone SET done_at=clock_timestamp(),evidence=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.milestone, input.evidence]);
    const { rows: [left] } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM research_milestone WHERE institution_id=$1 AND project_id=$2 AND done_at IS NULL",
      [scope.institution, m.project_id]);
    if (left.n === 0) await client.query("UPDATE research_project SET state='completed' WHERE institution_id=$1 AND id=$2", [scope.institution, m.project_id]);
    await audit(client, scope, m.project_id, left.n === 0 ? "research.completed" : "research.milestone_done");
  });
}

// AGFT-010: the lead keeps the project's reference list while the project is not returned. Metadata-only audit.
const referenceInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("add"), project: z.uuid(), citation: z.string().trim().min(1).max(500),
    link: z.union([z.literal("").transform(() => undefined), z.url({ protocol: /^https$/ }).max(500)]).optional() }).strict(),
  z.object({ operation: z.literal("remove"), reference: z.uuid() }).strict(),
]);
export async function changeResearchReference(scope: Scope, raw: unknown) {
  const input = referenceInput.parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    const project = input.operation === "add" ? input.project : (await client.query<{ project_id: string }>(
      "SELECT project_id FROM research_reference WHERE institution_id=$1 AND id=$2", [scope.institution, input.reference])).rows[0]?.project_id;
    if (!project) throw unavailable();
    const { rowCount: member } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
    if (!member) throw unavailable();
    const { rowCount } = await client.query(`SELECT 1 FROM research_project p WHERE p.institution_id=$1 AND p.id=$3 AND p.lead_id=$2
      AND p.state<>'returned' AND p.department_id IN (${teachesIn}) FOR UPDATE`, [scope.institution, scope.account, project]);
    if (!rowCount) throw unavailable();
    if (input.operation === "add") {
      const { rows: [count] } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM research_reference WHERE institution_id=$1 AND project_id=$2", [scope.institution, project]);
      if (count.n >= 100) throw new WorkflowError("A project keeps at most 100 references. Remove one first.");
      const { rows: [row] } = await client.query<{ id: string }>("INSERT INTO research_reference (institution_id,project_id,citation,link,added_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
        [scope.institution, project, input.citation, input.link ?? null, scope.account]);
      await audit(client, scope, project, "research.reference_added");
      return row.id;
    }
    await client.query("DELETE FROM research_reference WHERE institution_id=$1 AND id=$2", [scope.institution, input.reference]);
    await audit(client, scope, project, "research.reference_removed");
    return input.reference;
  });
}
