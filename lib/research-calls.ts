import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// FC-021: the department head posts research opportunities; teachers currently teaching in that department see the open ones
// and can note that they plan to apply, optionally naming one of their own projects in the department. Nothing is sent outside NEXUS.
const unavailable = () => new WorkflowError("This research opportunity is unavailable.");
const teachesIn = `SELECT DISTINCT c.department_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL`;
const today = `(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date`;
export const callKinds = { funding: "Funding call", conference: "Conference", collaboration: "Collaboration", other: "Other" } as const;

export const callFields = {
  kind: z.enum(["funding", "conference", "collaboration", "other"]), title: z.string().trim().min(1).max(160), sponsor: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(1200), deadline: z.iso.date(),
};
const callInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("post"), department: z.uuid(), ...callFields }),
  z.object({ operation: z.literal("withdraw"), call: z.uuid() }),
]);

export function changeCall(scope: Scope, raw: unknown) {
  const input = callInput.parse(raw);
  if (scope.role !== "hod") throw unavailable();
  return transaction(async client => {
    const department = input.operation === "post" ? input.department
      : (await client.query<{ department_id: string }>("SELECT department_id FROM research_call WHERE institution_id=$1 AND id=$2 AND withdrawn_at IS NULL FOR UPDATE",
        [scope.institution, input.call])).rows[0]?.department_id;
    if (!department || !(await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3
      AND ended_at IS NULL FOR SHARE`, [scope.institution, scope.account, department])).rowCount) throw unavailable();
    if (input.operation === "withdraw") {
      await client.query("UPDATE research_call SET withdrawn_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [scope.institution, input.call]);
      await audit(client, scope, input.call, "research_call.withdrawn");
      return input.call;
    }
    return insertCall(client, scope, department, input);
  });
}

export type CallFields = { kind: keyof typeof callKinds; title: string; sponsor: string; summary: string; deadline: string };
/** The one place a shared opportunity is written: the department head's own form and a reviewed feed suggestion (FC-021). */
export async function insertCall(client: PoolClient, scope: Scope, department: string, input: CallFields, sourceLink: string | null = null) {
  const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO research_call (institution_id,department_id,kind,title,sponsor,summary,deadline,posted_by,source_link)
    SELECT $1,$3,$4,$5,$6,$7,$8,$2,$9 WHERE $8::date >= ${today} RETURNING id`,
  [scope.institution, scope.account, department, input.kind, input.title, input.sponsor, input.summary, input.deadline, sourceLink]);
  if (!row) throw new WorkflowError("Choose a closing date that has not passed.");
  await audit(client, scope, row.id, "research_call.posted");
  return row.id;
}

const interestInput = z.object({ call: z.uuid(), interested: z.boolean(), project: z.uuid().optional() });
export function noteInterest(scope: Scope, raw: unknown) {
  const input = interestInput.parse(raw);
  if (scope.role !== "faculty") throw unavailable();
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [call] } = await client.query<{ department_id: string }>(`SELECT department_id FROM research_call WHERE institution_id=$1 AND id=$3
      AND withdrawn_at IS NULL AND deadline >= ${today} AND department_id IN (${teachesIn}) FOR SHARE`, [scope.institution, scope.account, input.call]);
    if (!call) throw unavailable();
    if (!input.interested) {
      const { rowCount } = await client.query("DELETE FROM research_call_interest WHERE institution_id=$1 AND call_id=$2 AND faculty_id=$3",
        [scope.institution, input.call, scope.account]);
      if (rowCount) await audit(client, scope, input.call, "research_call.interest_withdrawn");
      return;
    }
    if (input.project && !(await client.query(`SELECT 1 FROM research_project WHERE institution_id=$1 AND id=$2 AND lead_id=$3 AND department_id=$4
      AND state IN ('proposed','approved')`, [scope.institution, input.project, scope.account, call.department_id])).rowCount) {
      throw new WorkflowError("Choose one of your current projects in this department.");
    }
    await client.query(`INSERT INTO research_call_interest (institution_id,call_id,faculty_id,project_id) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id,call_id,faculty_id) DO UPDATE SET project_id=EXCLUDED.project_id,noted_at=clock_timestamp()`,
    [scope.institution, input.call, scope.account, input.project ?? null]);
    await audit(client, scope, input.call, "research_call.interest_noted");
  });
}

export type ResearchCall = { id: string; department: string; kind: keyof typeof callKinds; title: string; sponsor: string; summary: string; deadline: string;
  open: boolean; withdrawn: boolean; mine: boolean; my_project: string | null; interested: { name: string; project: string | null }[];
  /** The original notice, when the opportunity was shared from an outside feed suggestion. */
  source_link: string | null };
/** Faculty: open opportunities in departments they teach in. HOD: their departments' opportunities, with who plans to apply. */
export async function researchCalls(scope: Scope): Promise<ResearchCall[]> {
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  const visible = scope.role === "faculty"
    ? `k.department_id IN (${teachesIn}) AND k.withdrawn_at IS NULL AND k.deadline >= ${today}
       AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL)`
    : `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.department_id=k.department_id AND m.ended_at IS NULL)`;
  return (await db.query<ResearchCall>(`SELECT k.id,d.name AS department,k.kind,k.title,k.sponsor,k.summary,k.source_link,to_char(k.deadline,'YYYY-MM-DD') AS deadline,
      (k.withdrawn_at IS NULL AND k.deadline >= ${today}) AS open,k.withdrawn_at IS NOT NULL AS withdrawn,
      EXISTS (SELECT 1 FROM research_call_interest x WHERE (x.institution_id,x.call_id)=(k.institution_id,k.id) AND x.faculty_id=$2) AS mine,
      (SELECT p.title FROM research_call_interest x JOIN research_project p ON (p.institution_id,p.id)=(x.institution_id,x.project_id)
        WHERE (x.institution_id,x.call_id)=(k.institution_id,k.id) AND x.faculty_id=$2) AS my_project,
      CASE WHEN $3='hod' THEN coalesce((SELECT json_agg(json_build_object('name',u.name,'project',p.title) ORDER BY u.name)
        FROM research_call_interest x JOIN "user" u ON u.id=x.faculty_id
        LEFT JOIN research_project p ON (p.institution_id,p.id)=(x.institution_id,x.project_id)
        WHERE (x.institution_id,x.call_id)=(k.institution_id,k.id)),'[]') ELSE '[]' END AS interested
    FROM research_call k JOIN department d ON (d.institution_id,d.id)=(k.institution_id,k.department_id)
    WHERE k.institution_id=$1 AND ${visible}
    ORDER BY (k.withdrawn_at IS NULL AND k.deadline >= ${today}) DESC,k.deadline,k.id LIMIT 60`, [scope.institution, scope.account, scope.role])).rows;
}

export async function callDepartments(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d JOIN membership m ON (m.institution_id,m.department_id)=(d.institution_id,d.id)
    WHERE d.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL ORDER BY d.name`, [scope.institution, scope.account])).rows;
}
