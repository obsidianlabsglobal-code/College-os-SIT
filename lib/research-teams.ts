import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { mentoringLink } from "./mentor-discovery";
import { attainedDepartments, attainedWords, courseDepartments, labReaderAllowed, linkCountsQuery, mentions, toLinkCounts, type LinkCounts } from "./outcomes";
import type { Scope } from "./scope";
import { interestWords } from "./student-life";
import { studentName } from "./student-name";

const project = z.uuid();
const input = z.discriminatedUnion("operation", [
  z.object({operation:z.literal("create"),project,title:z.string().trim().min(1).max(120),capacity:z.number().int().min(2).max(20)}),
  z.object({operation:z.literal("close"),project}),
  z.object({operation:z.literal("join"),project}),
  z.object({operation:z.literal("leave"),project}),
  z.object({operation:z.literal("invite"),project,student:z.string().min(1).max(100)}),
  z.object({operation:z.literal("accept"),project}),
  z.object({operation:z.literal("decline"),project}),
]);

// The roster role is explicit. A faculty roster or an ended student roster cannot confer student access.
const roster = (account: string, role: string) => `SELECT 1 FROM roster ro
  JOIN offering o ON (o.institution_id,o.id)=(ro.institution_id,ro.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  WHERE ro.institution_id=p.institution_id AND ro.account_id=${account} AND ro.role=${role}
    AND ro.ended_at IS NULL AND c.department_id=p.department_id
    AND EXISTS (SELECT 1 FROM department d WHERE (d.institution_id,d.id)=(p.institution_id,p.department_id) AND d.active)`;
const active = (account: string, role: string) => `SELECT 1 FROM membership WHERE institution_id=p.institution_id
  AND account_id=${account} AND role=${role} AND ended_at IS NULL`;
const manager = (lock = "") => `p.lead_id=$2 AND EXISTS (${roster("$2","'faculty'")}${lock})`;
const optedIn = (account: string) => `SELECT 1 FROM research_team_opt_in x
  WHERE x.institution_id=p.institution_id AND x.student_id=${account}`;
const unavailable = () => new WorkflowError("This research team action is unavailable.");

export function changeResearchTeam(scope: Scope, raw: unknown) {
  const change = input.parse(raw);
  const asLead = change.operation === "create" || change.operation === "close" || change.operation === "invite";
  if (scope.role !== (asLead ? "faculty" : "student")) throw unavailable();

  return transaction(async client => {
    const { institution,account,role } = scope;
    const held = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",[institution,account,role]);
    if (!held.rowCount) throw unavailable();

    const {rows:[parent]} = await client.query<{state:string}>(`SELECT p.state FROM research_project p
      WHERE p.institution_id=$1 AND p.id=$3
      AND ($4 IN ('leave','decline') OR CASE WHEN $5='faculty' THEN ${manager(" FOR SHARE OF ro")} ELSE
        EXISTS (${roster("$2","'student'")} FOR SHARE OF ro) AND EXISTS (${active("p.lead_id","'faculty'")} FOR SHARE) END)
      FOR UPDATE OF p`,[institution,account,change.project,change.operation,role]);
    if (!parent) throw unavailable();
    const key = [institution,change.project];
    if (change.operation === "create") {
      if (parent.state !== "approved") throw unavailable();
      const created = await client.query(`INSERT INTO research_team(institution_id,project_id,title,capacity)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[...key,change.title,change.capacity]);
      if (!created.rowCount) throw new WorkflowError("This project already has a team.");
    } else if (change.operation === "close") {
      const closed = await client.query("UPDATE research_team SET closed_at=clock_timestamp() WHERE institution_id=$1 AND project_id=$2 AND closed_at IS NULL",key);
      if (!closed.rowCount) throw unavailable();
    } else if (change.operation === "invite") {
      if (parent.state !== "approved") throw unavailable();
      // The preference writer locks this same membership exclusively, so the opt-in read needs no write grant.
      if (!(await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2
        AND role='student' AND ended_at IS NULL FOR SHARE`,[institution,change.student])).rowCount) throw unavailable();
      const {rowCount} = await client.query(`INSERT INTO research_team_invitation (institution_id,project_id,student_id,invited_by)
        SELECT t.institution_id,t.project_id,$3,$4 FROM research_team t JOIN research_project p
          ON (p.institution_id,p.id)=(t.institution_id,t.project_id)
        WHERE t.institution_id=$1 AND t.project_id=$2 AND t.closed_at IS NULL
          AND EXISTS (${optedIn("$3")}) AND EXISTS (${active("$3","'student'")} FOR SHARE)
          AND EXISTS (${roster("$3","'student'")} FOR SHARE OF ro)
          AND NOT EXISTS (SELECT 1 FROM research_team_member m WHERE m.institution_id=$1 AND m.project_id=$2 AND m.student_id=$3 AND m.ended_at IS NULL)
        ON CONFLICT DO NOTHING`, [...key,change.student,account]);
      if (!rowCount) throw new WorkflowError("This student is unavailable or already invited.");
    } else if (change.operation === "decline") {
      if (!(await client.query(`UPDATE research_team_invitation SET state='declined'
        WHERE institution_id=$1 AND project_id=$2 AND student_id=$3 AND state='pending'`, [...key,account])).rowCount) throw unavailable();
    } else if (change.operation === "join" || change.operation === "accept") {
      if (parent.state !== "approved") throw unavailable();
      const {rows:[team]} = await client.query<{seats:boolean;already:boolean}>(`SELECT t.capacity >
          (SELECT count(*) FROM research_team_member m WHERE (m.institution_id,m.project_id)=(t.institution_id,t.project_id) AND m.ended_at IS NULL) AS seats,
        EXISTS (SELECT 1 FROM research_team_member m WHERE (m.institution_id,m.project_id)=(t.institution_id,t.project_id)
          AND m.student_id=$3 AND m.ended_at IS NULL) AS already
        FROM research_team t WHERE t.institution_id=$1 AND t.project_id=$2 AND t.closed_at IS NULL`,[...key,account]);
      if (!team) throw unavailable();
      if (team.already) throw new WorkflowError("You already joined this team.");
      if (!team.seats) throw new WorkflowError("This team is full.");
      if (change.operation === "accept") {
        const {rowCount} = await client.query(`UPDATE research_team_invitation v SET state='accepted'
          FROM research_project p WHERE (p.institution_id,p.id)=(v.institution_id,v.project_id)
            AND v.institution_id=$1 AND v.project_id=$2 AND v.student_id=$3 AND v.state='pending'
            AND v.invited_by=p.lead_id AND EXISTS (${optedIn("$3")})`, [...key,account]);
        if (!rowCount) throw unavailable();
      } else {
        await client.query(`UPDATE research_team_invitation SET state='accepted'
          WHERE institution_id=$1 AND project_id=$2 AND student_id=$3 AND state='pending'`, [...key,account]);
      }
      await client.query(`INSERT INTO research_team_member(institution_id,project_id,student_id) VALUES($1,$2,$3)
        ON CONFLICT(institution_id,project_id,student_id) DO UPDATE SET joined_at=clock_timestamp(),ended_at=NULL`,[...key,account]);
    } else {
      const left = await client.query(`UPDATE research_team_member SET ended_at=clock_timestamp()
        WHERE institution_id=$1 AND project_id=$2 AND student_id=$3 AND ended_at IS NULL`,[...key,account]);
      if (!left.rowCount) throw unavailable();
    }
    await audit(client,scope,change.project,`research.team_${change.operation}`);
  });
}

export type ResearchTeam = {project_id:string;title:string;capacity:number;closed:boolean;joined:boolean;size:number;members:string[]};

export async function researchTeams(scope: Scope, page = 1, projects: string[] | null = null) {
  if (!["student","faculty"].includes(scope.role) || !Number.isSafeInteger(page) || page<1 || page>10000) return [];
  if (projects?.length === 0) return [];
  const own = `EXISTS (SELECT 1 FROM research_team_member a WHERE (a.institution_id,a.project_id)=(t.institution_id,t.project_id)
    AND a.student_id=$2 AND a.ended_at IS NULL)`;
  const rows = await db.query<ResearchTeam>(`SELECT t.project_id,t.title,t.capacity,t.closed_at IS NOT NULL OR p.state<>'approved' AS closed,
      ${own} AS joined, (SELECT count(*)::int FROM research_team_member m
        WHERE (m.institution_id,m.project_id)=(t.institution_id,t.project_id) AND m.ended_at IS NULL) AS size,
      CASE WHEN $3='faculty' OR (${own} AND EXISTS (${roster("$2","'student'")})) THEN
        ARRAY(SELECT ${studentName("$1", "u.id", "u.name")} FROM research_team_member m JOIN "user" u ON u.id=m.student_id
          WHERE (m.institution_id,m.project_id)=(t.institution_id,t.project_id) AND m.ended_at IS NULL
          AND EXISTS (${active("m.student_id","'student'")}) AND EXISTS (${roster("m.student_id","'student'")})
          ORDER BY ${studentName("$1", "u.id", "u.name")},u.id)
        ELSE ARRAY[]::text[] END AS members
    FROM research_team t JOIN research_project p ON (p.institution_id,p.id)=(t.institution_id,t.project_id)
    WHERE t.institution_id=$1 AND EXISTS (${active("$2","$3")})
      AND ($4::uuid[] IS NULL OR p.id=ANY($4::uuid[]))
      AND CASE WHEN $3='faculty' THEN ${manager()}
        ELSE ${own} OR (p.state='approved' AND t.closed_at IS NULL
          AND EXISTS (${roster("$2","'student'")}) AND EXISTS (${active("p.lead_id","'faculty'")})) END
    ORDER BY t.created_at DESC,t.project_id LIMIT $5 OFFSET $6`,
  [scope.institution,scope.account,scope.role,projects,projects?.length ?? 13,(page-1)*12]);
  return rows.rows;
}

export function setResearchInvitePreference(scope:Scope, enabled:boolean) {
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    const key = [scope.institution,scope.account];
    const live = await client.query(`SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2
      AND m.role='student' AND m.ended_at IS NULL FOR UPDATE`,key);
    if (!live.rowCount) throw unavailable();
    const result = enabled ? await client.query(`INSERT INTO research_team_opt_in (institution_id,student_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,key)
      : await client.query(`DELETE FROM research_team_opt_in WHERE institution_id=$1 AND student_id=$2`,key);
    if (result.rowCount) {
      if (!enabled) await client.query(`UPDATE research_team_invitation SET state='declined'
        WHERE institution_id=$1 AND student_id=$2 AND state='pending'`,key);
      await audit(client,scope,scope.institution,enabled ? "research.invites_enabled" : "research.invites_disabled");
    }
  });
}

export async function researchInviteOptions(scope:Scope, projectId:string) {
  if (scope.role !== "faculty") return [];
  return (await db.query<{id:string;name:string}>(`SELECT choice.student_id AS id,${studentName("$1", "u.id", "u.name")} AS name FROM research_project p
    JOIN research_team t ON (t.institution_id,t.project_id)=(p.institution_id,p.id)
    JOIN research_team_opt_in choice ON choice.institution_id=p.institution_id JOIN "user" u ON u.id=choice.student_id
    WHERE p.institution_id=$1 AND p.id=$3 AND p.state='approved' AND t.closed_at IS NULL
      AND ${manager()} AND EXISTS (${active("$2","'faculty'")})
      AND EXISTS (${active("choice.student_id","'student'")}) AND EXISTS (${roster("choice.student_id","'student'")})
      AND NOT EXISTS (SELECT 1 FROM research_team_invitation i WHERE (i.institution_id,i.project_id,i.student_id)=(p.institution_id,p.id,choice.student_id))
      AND NOT EXISTS (SELECT 1 FROM research_team_member m WHERE (m.institution_id,m.project_id,m.student_id)=(p.institution_id,p.id,choice.student_id) AND m.ended_at IS NULL)
    ORDER BY name,u.id LIMIT 100`,[scope.institution,scope.account,projectId])).rows;
}

export async function researchInviteInbox(scope:Scope) {
  if (scope.role !== "student") return null;
  const key = [scope.institution,scope.account];
  const allowed = await db.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL`,key);
  if (!allowed.rowCount) return null;
  const [enabled,inbox] = await Promise.all([
    db.query("SELECT 1 FROM research_team_opt_in WHERE institution_id=$1 AND student_id=$2",key),
    db.query<{project:string;title:string;lead:string}>(`SELECT p.id AS project,t.title,u.name AS lead FROM research_team_invitation i
      JOIN research_team t ON (t.institution_id,t.project_id)=(i.institution_id,i.project_id)
      JOIN research_project p ON (p.institution_id,p.id)=(i.institution_id,i.project_id)
      JOIN "user" u ON u.id=p.lead_id
      WHERE i.institution_id=$1 AND i.student_id=$2 AND i.state='pending' AND p.lead_id=i.invited_by
        AND p.state='approved' AND t.closed_at IS NULL AND EXISTS (${optedIn("$2")})
        AND EXISTS (${active("$2","'student'")}) AND EXISTS (${roster("$2","'student'")}) AND EXISTS (${active("p.lead_id","'faculty'")})
      ORDER BY i.created_at DESC,p.id LIMIT 50`,key),
  ]);
  return {enabled:!!enabled.rowCount,invitations:inbox.rows};
}

// ---- INV-001 / INV-014: aggregate research links for opted-in students (counts only) ----
/** Per opted-in student and approved project with a team or a published opening (current lead): keyword (profile interests in
 * the public opening or team title), graph (the lead teaches the student's course, or the project's department is one where the
 * student attained an outcome), chain (the lead mentors the student: assigned mentor or accepted contact), directory (listed to
 * the student today: an open opening or open team in a department of their courses), relevant (shared outcome department or
 * outcome word) and verified (current team member). For an active admin or principal, or the department's head. */
export async function researchLinks(scope: Scope, students: string[], department: string | null = null): Promise<LinkCounts | null> {
  if (!(await labReaderAllowed(scope, department))) return null;
  const visible = "coalesce(o.public_title||' '||o.public_summary,'')||' '||coalesce(t.title,'')";
  const { rows: [row] } = await db.query(linkCountsQuery(`SELECT s.student,p.id,
      ${mentions(interestWords("s.student"), visible)} AS keyword,
      (EXISTS (SELECT 1 FROM roster tf JOIN roster ts ON (ts.institution_id,ts.offering_id)=(tf.institution_id,tf.offering_id)
          WHERE tf.institution_id=$1 AND tf.account_id=p.lead_id AND tf.role='faculty' AND tf.ended_at IS NULL
            AND ts.account_id=s.student AND ts.role='student' AND ts.ended_at IS NULL)
        OR p.department_id IN (${attainedDepartments("s.student")})) AS graph,
      ${mentoringLink("p.lead_id", "s.student")} AS chain,
      (p.department_id IN (${courseDepartments("s.student")}) AND ((o.project_id IS NOT NULL AND o.withdrawn_at IS NULL
        AND o.deadline >= (clock_timestamp() AT TIME ZONE i.timezone)::date) OR (t.project_id IS NOT NULL AND t.closed_at IS NULL))) AS directory,
      (p.department_id IN (${attainedDepartments("s.student")}) OR ${mentions(attainedWords("s.student"), visible)}) AS relevant,
      EXISTS (SELECT 1 FROM research_team_member vm WHERE vm.institution_id=$1 AND vm.project_id=p.id AND vm.student_id=s.student AND vm.ended_at IS NULL) AS verified
    FROM students s CROSS JOIN research_project p JOIN institution i ON i.id=p.institution_id
    LEFT JOIN research_team t ON (t.institution_id,t.project_id)=(p.institution_id,p.id)
    LEFT JOIN research_opening o ON (o.institution_id,o.project_id)=(p.institution_id,p.id)
    WHERE p.institution_id=$1 AND p.state='approved' AND (t.project_id IS NOT NULL OR o.project_id IS NOT NULL)
      AND EXISTS (${active("p.lead_id", "'faculty'")})`), [scope.institution, scope.account, scope.role, department, students]);
  return toLinkCounts(row);
}

export type DepartmentResearchTeam = { project_id: string; title: string; capacity: number; lead: string; members: string[] };
/** AGHD-006: research teams on projects in the HOD's departments. Names and roles only (the project lead and current
 * student members); no contact details, interests or invitations. */
export async function departmentResearchTeams(scope: Scope, projects: string[]) {
  if (scope.role !== "hod" || !projects.length) return [];
  return (await db.query<DepartmentResearchTeam>(`SELECT t.project_id,t.title,t.capacity,lu.name AS lead,
      ARRAY(SELECT ${studentName("$1", "u.id", "u.name")} FROM research_team_member m JOIN "user" u ON u.id=m.student_id
        WHERE (m.institution_id,m.project_id)=(t.institution_id,t.project_id) AND m.ended_at IS NULL AND EXISTS (${active("m.student_id","'student'")})
        ORDER BY ${studentName("$1", "u.id", "u.name")},u.id) AS members
    FROM research_team t JOIN research_project p ON (p.institution_id,p.id)=(t.institution_id,t.project_id) JOIN "user" lu ON lu.id=p.lead_id
    WHERE t.institution_id=$1 AND p.id=ANY($3::uuid[])
      AND p.department_id IN (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL)
    ORDER BY t.created_at,t.project_id LIMIT 100`, [scope.institution, scope.account, projects.slice(0, 100)])).rows;
}
