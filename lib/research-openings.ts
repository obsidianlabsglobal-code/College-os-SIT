import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

const project = z.uuid();
const expected = z.number().int().nonnegative();
const schema = z.discriminatedUnion("operation", [
  z.object({operation:z.literal("publish"),project,expected,
    title:z.string().trim().min(1).max(160),summary:z.string().trim().min(1).max(1200),deadline:z.iso.date(),room:z.uuid().optional()}),
  z.object({operation:z.literal("withdraw"),project,expected}),
]);

export function changeOpening(scope: Scope, raw: unknown) {
  const input = schema.parse(raw);
  const denied = () => new WorkflowError("This approved project or opening is unavailable in your department.");
  if (scope.role !== "hod") throw denied();
  return transaction(async client => {
    const values = [scope.institution,scope.account,input.project];
    const eligible = await client.query(`SELECT 1 FROM research_project p JOIN membership m
      ON (m.institution_id,m.department_id)=(p.institution_id,p.department_id)
      WHERE p.institution_id=$1 AND m.account_id=$2 AND p.id=$3 AND m.role='hod'
      AND m.ended_at IS NULL AND EXISTS (SELECT 1 FROM department d
        WHERE (d.institution_id,d.id)=(p.institution_id,p.department_id) AND d.active)
      AND ($4='withdraw' OR p.state='approved') FOR UPDATE OF p FOR SHARE OF m`,[...values,input.operation]);
    if (!eligible.rowCount) throw denied();
    const { rows:[current] } = await client.query<{revision:number;withdrawn_at:Date|null}>(`SELECT revision,withdrawn_at FROM research_opening
      WHERE institution_id=$1 AND project_id=$2 FOR UPDATE`,[scope.institution,input.project]);
    if ((current?.revision ?? 0) !== input.expected) throw new WorkflowError("This opening changed. Refresh before trying again.");
    const revision = input.expected+1;
    if (input.operation === "withdraw") {
      if (!current || current.withdrawn_at) throw denied();
      await client.query(`UPDATE research_opening SET revision=$3,withdrawn_at=clock_timestamp()
        WHERE institution_id=$1 AND project_id=$2`,[scope.institution,input.project,revision]);
    } else {
      if (input.room && !(await client.query("SELECT 1 FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='room'",
        [scope.institution,input.room])).rowCount) throw new WorkflowError("Choose a campus room from this institution.");
      const saved = await client.query(`INSERT INTO research_opening(institution_id,project_id,public_title,public_summary,deadline,revision,published_by,room_id)
        SELECT id,$2,$3,$4,$5,$6,$7,$8 FROM institution
        WHERE id=$1 AND $5::date >= (clock_timestamp() AT TIME ZONE timezone)::date
        ON CONFLICT (institution_id,project_id) DO UPDATE SET public_title=EXCLUDED.public_title,
          public_summary=EXCLUDED.public_summary,deadline=EXCLUDED.deadline,revision=EXCLUDED.revision,
          published_by=EXCLUDED.published_by,published_at=clock_timestamp(),withdrawn_at=NULL,room_id=EXCLUDED.room_id`,
        [scope.institution,input.project,input.title,input.summary,input.deadline,revision,scope.account,input.room ?? null]);
      if (!saved.rowCount) throw new WorkflowError("Choose a closing date that has not passed.");
    }
    await audit(client,scope,input.project,`research.opening_${input.operation}`,revision);
  });
}

export async function departmentOpenings(scope: Scope, projectIds: string[]) {
  if (scope.role !== "hod" || !projectIds.length) return [];
  return (await db.query<{project_id:string;title:string;summary:string;deadline:string;revision:number;withdrawn:boolean;room_id:string|null}>(`
    SELECT r.project_id,r.public_title AS title,r.public_summary AS summary,to_char(r.deadline,'YYYY-MM-DD') AS deadline,
      r.revision,r.room_id,r.withdrawn_at IS NOT NULL AS withdrawn
    FROM research_opening r JOIN research_project p ON (p.institution_id,p.id)=(r.institution_id,r.project_id)
    WHERE r.institution_id=$1 AND r.project_id=ANY($3::uuid[]) AND EXISTS (
      SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod'
      AND m.department_id=p.department_id AND m.ended_at IS NULL)`,[scope.institution,scope.account,projectIds])).rows;
}

export async function studentOpenings(scope: Scope,page: number,query = "") {
  if (scope.role !== "student" || !Number.isSafeInteger(page) || page < 1 || page > 10000) return [];
  return (await db.query<{id:string;title:string;summary:string;deadline:string;lead:string;department:string;mentor:string|null;room:string|null;location:string|null}>(`
    SELECT r.project_id AS id,r.public_title AS title,r.public_summary AS summary,to_char(r.deadline,'YYYY-MM-DD') AS deadline,
      u.name AS lead,d.name AS department,ml.expertise AS mentor,b.name AS room,b.location
    FROM research_opening r JOIN research_project p ON (p.institution_id,p.id)=(r.institution_id,r.project_id)
    JOIN institution i ON i.id=r.institution_id
    JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    JOIN "user" u ON u.id=p.lead_id
    LEFT JOIN mentor_listing ml ON ml.institution_id=p.institution_id AND ml.faculty_id=p.lead_id AND ml.state='published'
    LEFT JOIN campus_resource b ON (b.institution_id,b.id)=(r.institution_id,r.room_id) AND b.kind='room'
    WHERE r.institution_id=$1 AND r.withdrawn_at IS NULL AND p.state='approved'
      AND d.active AND strpos(lower(concat_ws(' ', r.public_title, r.public_summary)), lower($4)) > 0
      AND r.deadline >= (clock_timestamp() AT TIME ZONE i.timezone)::date
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=p.lead_id AND m.role='faculty' AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership m JOIN roster ro USING (institution_id,account_id,role)
        JOIN offering o ON (o.institution_id,o.id)=(ro.institution_id,ro.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL AND ro.ended_at IS NULL
        AND c.department_id=p.department_id)
    ORDER BY r.deadline,r.project_id LIMIT 13 OFFSET $3`,[scope.institution,scope.account,(page-1)*12,query])).rows;
}

export async function researchRoomChoices(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<{ id:string; name:string; location:string }>(`SELECT r.id,r.name,r.location FROM campus_resource r
    WHERE r.institution_id=$1 AND r.kind='room' AND EXISTS (SELECT 1 FROM membership m JOIN department d
      ON (d.institution_id,d.id)=(m.institution_id,m.department_id)
      WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL AND d.active)
    ORDER BY r.name,r.id LIMIT 100`,[scope.institution,scope.account])).rows;
}

/** AGEX-006: current openings on approved projects disclosed to the institution, for the principal, soonest deadline first. */
export async function institutionOpenings(scope: Scope) {
  if (scope.role !== "principal") return [];
  return (await db.query<{project_id:string;title:string;summary:string;deadline:string;lead:string;department:string}>(`
    SELECT r.project_id,r.public_title AS title,r.public_summary AS summary,to_char(r.deadline,'YYYY-MM-DD') AS deadline,
      u.name AS lead,d.name AS department
    FROM research_opening r JOIN research_project p ON (p.institution_id,p.id)=(r.institution_id,r.project_id)
    JOIN institution i ON i.id=r.institution_id
    JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    JOIN "user" u ON u.id=p.lead_id
    WHERE r.institution_id=$1 AND r.withdrawn_at IS NULL AND p.state='approved' AND p.disclosure='institution'
      AND r.deadline >= (clock_timestamp() AT TIME ZONE i.timezone)::date
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='principal' AND m.ended_at IS NULL)
    ORDER BY r.deadline,r.project_id LIMIT 50`,[scope.institution,scope.account])).rows;
}

/** AGFT-010: current openings on approved projects in departments the teacher teaches in, soonest deadline first. */
export async function facultyOpenings(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<{project_id:string;title:string;summary:string;deadline:string;lead:string;department:string}>(`
    SELECT r.project_id,r.public_title AS title,r.public_summary AS summary,to_char(r.deadline,'YYYY-MM-DD') AS deadline,
      u.name AS lead,d.name AS department
    FROM research_opening r JOIN research_project p ON (p.institution_id,p.id)=(r.institution_id,r.project_id)
    JOIN institution i ON i.id=r.institution_id
    JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
    JOIN "user" u ON u.id=p.lead_id
    WHERE r.institution_id=$1 AND r.withdrawn_at IS NULL AND p.state='approved' AND d.active
      AND r.deadline >= (clock_timestamp() AT TIME ZONE i.timezone)::date
      AND p.department_id IN (SELECT c.department_id FROM roster ro JOIN offering o ON (o.institution_id,o.id)=(ro.institution_id,ro.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        JOIN membership m ON m.institution_id=ro.institution_id AND m.account_id=ro.account_id AND m.role='faculty' AND m.ended_at IS NULL
        WHERE ro.institution_id=$1 AND ro.account_id=$2 AND ro.role='faculty' AND ro.ended_at IS NULL)
    ORDER BY r.deadline,r.project_id LIMIT 50`,[scope.institution,scope.account])).rows;
}
