import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { clubAccess, lockClubActor } from "./clubverse";
import { notSuspendedSql } from "./suspension-sql";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// DH-020: departmental associations. Only the office links or unlinks a club; the department's current HOD sees an overview.
const unavailable = stale;

export function linkClubDepartment(scope: Scope, raw: unknown) {
  const input = z.object({ club: z.uuid(), department: z.uuid().or(z.literal("")) }).parse(raw);
  return transaction(async client => {
    const office = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (scope.role !== "admin" || !office.rowCount) throw unavailable();
    if (!(await client.query("SELECT 1 FROM club WHERE institution_id=$1 AND id=$2", [scope.institution, input.club])).rowCount) throw unavailable();
    if (input.department && !(await client.query("SELECT 1 FROM department WHERE institution_id=$1 AND id=$2", [scope.institution, input.department])).rowCount)
      throw new WorkflowError("Choose a department of this college.");
    // Saving the same department keeps the link (and its coordinator); a new department starts a new link.
    await client.query("DELETE FROM club_department WHERE institution_id=$1 AND club_id=$2 AND department_id IS DISTINCT FROM $3::uuid",
      [scope.institution, input.club, input.department || null]);
    if (input.department) await client.query(`INSERT INTO club_department (institution_id,club_id,department_id,linked_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT DO NOTHING`, [scope.institution, input.club, input.department, scope.account]);
    await audit(client, scope, input.club, input.department ? "club.department_linked" : "club.department_unlinked");
  });
}

export async function clubDepartment(scope: Scope, club: string) {
  return (await db.query<{ id: string; name: string; coordinator: string | null; coordinator_id: string | null }>(`SELECT d.id,d.name,cu.name AS coordinator,cd.coordinator_id
    FROM club_department cd JOIN department d ON (d.institution_id,d.id)=(cd.institution_id,cd.department_id) LEFT JOIN "user" cu ON cu.id=cd.coordinator_id
    JOIN club c ON (c.institution_id,c.id)=(cd.institution_id,cd.club_id)
    JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id)
    WHERE cd.institution_id=$1 AND cd.club_id=$2
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$3 AND m.role=$4 AND m.ended_at IS NULL)
      AND ($4='admin' OR (c.state='active' AND (($4='student' AND p.audience<>'faculty') OR ($4='faculty' AND p.audience<>'students'))))`,
    [scope.institution,club,scope.account,scope.role])).rows[0] ?? null;
}

export type DepartmentClub = { id: string; name: string; state: string; department: string; department_id: string; members: number; upcoming: number;
  coordinator: string | null; coordinator_id: string | null };
/** For a current HOD: the clubs linked to their department(s), with active members and upcoming published events. */
export async function departmentClubs(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<DepartmentClub>(`SELECT c.id,p.name,c.state,d.name AS department,d.id AS department_id,cd.coordinator_id,cu.name AS coordinator,
      (SELECT count(*)::int FROM club_member cm WHERE (cm.institution_id,cm.club_id)=(c.institution_id,c.id) AND cm.state='active') AS members,
      (SELECT count(*)::int FROM club_event e WHERE (e.institution_id,e.club_id)=(c.institution_id,c.id) AND e.published_at IS NOT NULL
        AND e.state IN ('published','registration_open','registration_closed') AND e.starts_at > clock_timestamp()) AS upcoming
    FROM club_department cd JOIN club c ON (c.institution_id,c.id)=(cd.institution_id,cd.club_id)
    JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id)
    JOIN department d ON (d.institution_id,d.id)=(cd.institution_id,cd.department_id) LEFT JOIN "user" cu ON cu.id=cd.coordinator_id
    JOIN membership m ON m.institution_id=cd.institution_id AND m.account_id=$2 AND m.role='hod' AND m.department_id=cd.department_id AND m.ended_at IS NULL
    WHERE cd.institution_id=$1 AND d.active AND ${notSuspendedSql("$1","$2")} ORDER BY p.name LIMIT 100`, [scope.institution, scope.account])).rows;
}

/** AGST-014: department links for clubs the caller can browse (active club, audience open to their role, active membership). */
export async function visibleClubDepartments(scope: Scope, clubs: string[]) {
  if (!clubs.length) return [];
  return (await db.query<{ club_id: string; department: string }>(`SELECT cd.club_id,d.name AS department FROM club_department cd
    JOIN department d ON (d.institution_id,d.id)=(cd.institution_id,cd.department_id)
    JOIN club c ON (c.institution_id,c.id)=(cd.institution_id,cd.club_id) JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id)
    JOIN membership m ON m.institution_id=cd.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
    WHERE cd.institution_id=$1 AND cd.club_id=ANY($4::uuid[]) AND ($3='admin' OR (c.state='active'
      AND (($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students'))))
    ORDER BY cd.club_id LIMIT 100`, [scope.institution, scope.account, scope.role, clubs.slice(0, 100)])).rows;
}

// DH-020: the current HOD of the linked department coordinates the club within that link only.
const upcomingStates = ["pending_approval", "approved", "published", "registration_open", "registration_closed"];
/** A current teacher of a department: an active faculty membership and a current teaching roster in one of its courses. */
const teacherOf = (account: string, dept: string) => `EXISTS (SELECT 1 FROM roster tr
  JOIN offering tof ON (tof.institution_id,tof.id)=(tr.institution_id,tr.offering_id) JOIN course tc ON (tc.institution_id,tc.id)=(tof.institution_id,tof.course_id)
  JOIN membership tm ON tm.institution_id=tr.institution_id AND tm.account_id=tr.account_id AND tm.role='faculty' AND tm.ended_at IS NULL
  WHERE tr.institution_id=$1 AND tr.account_id=${account} AND tr.role='faculty' AND tr.ended_at IS NULL AND tc.department_id=${dept})`;

/** Locks the club's department link for a current HOD of that department; refuses every other caller. */
async function lockHodLink(client: PoolClient, scope: Scope, club: string) {
  if (scope.role !== "hod") throw onlyFor("hod");
  const { rows: [link] } = await client.query<{ department_id: string; state: string }>(`SELECT cd.department_id,c.state FROM club_department cd
    JOIN club c ON (c.institution_id,c.id)=(cd.institution_id,cd.club_id)
    JOIN membership m ON m.institution_id=cd.institution_id AND m.account_id=$3 AND m.role='hod' AND m.department_id=cd.department_id AND m.ended_at IS NULL
    WHERE cd.institution_id=$1 AND cd.club_id=$2 FOR UPDATE OF cd FOR SHARE OF m`, [scope.institution, club, scope.account]);
  if (!link) throw unavailable();
  if (link.state !== "active") throw new WorkflowError("This club is not active, so the department cannot coordinate it now.");
  return link.department_id;
}

/** Names (or clears, with an empty teacher) the faculty coordinator of a linked club. */
export async function nameClubCoordinator(scope: Scope, raw: unknown) {
  const input = z.object({ club: z.uuid(), teacher: z.string().max(100) }).parse(raw);
  return transaction(async client => {
    const department = await lockHodLink(client, scope, input.club);
    if (input.teacher) {
      const { rowCount } = await client.query(`SELECT 1 WHERE ${teacherOf("$2", "$3")}`, [scope.institution, input.teacher, department]);
      if (!rowCount) throw new WorkflowError("Choose a current teacher of your department as coordinator.");
    }
    await client.query(`UPDATE club_department SET coordinator_id=$3::text,coordinator_named_by=CASE WHEN $3::text IS NULL THEN NULL ELSE $4 END,
      coordinator_named_at=CASE WHEN $3::text IS NULL THEN NULL ELSE clock_timestamp() END WHERE institution_id=$1 AND club_id=$2`,
    [scope.institution, input.club, input.teacher || null, scope.account]);
    await audit(client, scope, input.club, input.teacher ? "club.coordinator_named" : "club.coordinator_cleared", undefined, input.teacher || undefined);
  });
}

const endorsementInput = z.object({ club: z.uuid(), event: z.uuid(), decision: z.enum(["endorsed", "returned"]), reason: z.string().trim().max(500).optional() });
/** Endorses or returns (with a reason) an upcoming event of a linked club. The event's own state and approvals are unchanged. */
export async function decideClubEventEndorsement(scope: Scope, raw: unknown) {
  const input = endorsementInput.parse(raw);
  const reason = input.reason || null;
  if (input.decision === "returned" && !reason) throw new WorkflowError("Give the club a reason for returning the event.");
  return transaction(async client => {
    const department = await lockHodLink(client, scope, input.club);
    const { rows: [event] } = await client.query<{ revision: number; upcoming: boolean }>(`SELECT revision,(state=ANY($3) AND starts_at > clock_timestamp()) AS upcoming
      FROM club_event WHERE institution_id=$1 AND club_id=$4 AND id=$2 FOR SHARE`, [scope.institution, input.event, upcomingStates, input.club]);
    if (!event) throw unavailable();
    if (!event.upcoming) throw new WorkflowError("Only an upcoming event can be endorsed or returned.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO club_event_endorsement (institution_id,event_id,department_id,decision,reason,event_revision,decided_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.event, department, input.decision, reason, event.revision, scope.account]);
    await audit(client, scope, input.event, input.decision === "endorsed" ? "club.event_endorsed" : "club.event_returned", event.revision);
    return row.id;
  });
}

/** A short note or request from the department to the club's leads. */
export async function sendClubDepartmentNote(scope: Scope, raw: unknown) {
  const input = z.object({ club: z.uuid(), kind: z.enum(["note", "request"]), body: z.string().trim().min(1).max(1000) }).parse(raw);
  return transaction(async client => {
    const department = await lockHodLink(client, scope, input.club);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO club_department_note (institution_id,club_id,department_id,author_id,kind,body)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.club, department, scope.account, input.kind, input.body]);
    await audit(client, scope, row.id, input.kind === "request" ? "club.department_request_sent" : "club.department_note_sent");
    return row.id;
  });
}

export type Endorsement = { decision: "endorsed" | "returned"; reason: string | null; decided_at: string; decided_by: string };
export type CoordinationEvent = { id: string; club_id: string; title: string; location: string; starts_at: Date; ends_at: Date; state: string;
  endorsement: Endorsement | null };
export type DepartmentReply = { id:string; body:string; author:string; created_at:string };
export type DepartmentNote = { replies:DepartmentReply[]; id: string; club_id: string; kind: "note" | "request"; body: string; author: string; created_at: Date };

export const departmentReplyPage = z.object({note:z.uuid().optional(),replyPage:z.coerce.number().int().min(1).max(10000).default(1)});
export type DepartmentReplyPage = z.infer<typeof departmentReplyPage>;
const noteReplies = (note:string,page:string) => `(SELECT coalesce(json_agg(r ORDER BY r.created_at DESC,r.id DESC),'[]') FROM
  (SELECT r.id,r.body,${studentName("$1", "u.id", "u.name")} AS author,r.created_at FROM club_department_reply r JOIN "user" u ON u.id=r.author_id
   WHERE (r.institution_id,r.note_id)=(n.institution_id,n.id) ORDER BY r.created_at DESC,r.id DESC LIMIT 11 OFFSET CASE WHEN n.id=${note}::uuid THEN (${page}::integer-1)*10 ELSE 0 END) r)`;
const latestEndorsement = `(SELECT json_build_object('decision',x.decision,'reason',x.reason,'decided_at',x.decided_at,'decided_by',xu.name)
  FROM club_event_endorsement x JOIN "user" xu ON xu.id=x.decided_by
  WHERE (x.institution_id,x.event_id)=(e.institution_id,e.id) AND x.department_id=cd.department_id ORDER BY x.decided_at DESC,x.id LIMIT 1)`;
const hodLink = `JOIN membership hm ON hm.institution_id=cd.institution_id AND hm.account_id=$2 AND hm.role='hod' AND hm.department_id=cd.department_id AND hm.ended_at IS NULL AND ${notSuspendedSql("$1","$2")} AND EXISTS (SELECT 1 FROM department d WHERE d.institution_id=cd.institution_id AND d.id=cd.department_id AND d.active)`;

/** The HOD's coordination workspace: linked clubs, their upcoming events with the department's position, notes sent and teacher choices. */
export async function departmentClubCoordination(scope: Scope, rawPage:unknown={}) {
  const page=departmentReplyPage.parse(rawPage);
  const clubs = await departmentClubs(scope);
  if (!clubs.length) return { clubs, events: [] as CoordinationEvent[], notes: [] as DepartmentNote[], teachers: [] as { department_id: string; id: string; name: string }[] };
  const key = [scope.institution, scope.account];
  const [events, notes, teachers] = await Promise.all([
    db.query<CoordinationEvent>(`SELECT e.id,e.club_id,e.title,e.location,e.starts_at,e.ends_at,e.state,${latestEndorsement} AS endorsement
      FROM club_event e JOIN club_department cd ON (cd.institution_id,cd.club_id)=(e.institution_id,e.club_id) ${hodLink}
      WHERE e.institution_id=$1 AND e.state=ANY($3) AND e.starts_at > clock_timestamp() ORDER BY e.starts_at,e.id LIMIT 200`, [...key, upcomingStates]),
    db.query<DepartmentNote>(`SELECT n.id,n.club_id,n.kind,n.body,${studentName("$1", "u.id", "u.name")} AS author,n.created_at,${noteReplies("$3","$4")} AS replies FROM club_department_note n
      JOIN club_department cd ON (cd.institution_id,cd.club_id,cd.department_id)=(n.institution_id,n.club_id,n.department_id) ${hodLink}
      JOIN "user" u ON u.id=n.author_id WHERE n.institution_id=$1 ORDER BY n.created_at DESC LIMIT 100`, [...key,page.note??null,page.replyPage]),
    db.query<{ department_id: string; id: string; name: string }>(`SELECT DISTINCT hm.department_id,u.id,u.name FROM membership hm
      JOIN membership fm ON fm.institution_id=hm.institution_id AND fm.role='faculty' AND fm.ended_at IS NULL JOIN "user" u ON u.id=fm.account_id
      WHERE hm.institution_id=$1 AND hm.account_id=$2 AND hm.role='hod' AND hm.ended_at IS NULL AND ${teacherOf("u.id", "hm.department_id")}
      ORDER BY u.name LIMIT 200`, key),
  ]);
  return { clubs, events: events.rows, notes: notes.rows, teachers: teachers.rows };
}

/** On the club page: the department's notes and event positions, for the club's leads and officers, its coordinator and the office. */
export async function clubDepartmentRecords(scope: Scope, club: string, eventIds: string[],rawPage:unknown={}) {
  const page=departmentReplyPage.parse(rawPage);
  const { rows: [link] } = await db.query<{ department_id: string }>(`SELECT cd.department_id FROM club_department cd
    JOIN club c ON (c.institution_id,c.id)=(cd.institution_id,cd.club_id) JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id)
    JOIN membership m ON m.institution_id=cd.institution_id AND m.account_id=$3 AND m.role=$4 AND m.ended_at IS NULL
    WHERE cd.institution_id=$1 AND cd.club_id=$2 AND ${notSuspendedSql("$1","$3")} AND EXISTS (SELECT 1 FROM department d WHERE d.institution_id=cd.institution_id AND d.id=cd.department_id AND d.active) AND ($4='admin' OR (c.state='active' AND (
      ($4='faculty' AND cd.coordinator_id=$3 AND ${teacherOf("$3","cd.department_id")})
      OR ((($4='student' AND p.audience<>'faculty') OR ($4='faculty' AND p.audience<>'students'))
        AND EXISTS (SELECT 1 FROM club_member cm JOIN club_grant g ON (g.institution_id,g.club_id,g.account_id)=(cm.institution_id,cm.club_id,cm.account_id)
          AND g.kind IN ('lead','officer') AND g.ended_at IS NULL AND g.valid_from<=clock_timestamp() AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp())
          WHERE (cm.institution_id,cm.club_id,cm.account_id)=(c.institution_id,c.id,$3) AND cm.state='active')))))`,
  [scope.institution, club, scope.account, scope.role]);
  if (!link) return null;
  const [notes, endorsements] = await Promise.all([
    db.query<DepartmentNote>(`SELECT n.id,n.club_id,n.kind,n.body,${studentName("$1", "u.id", "u.name")} AS author,n.created_at,${noteReplies("$4","$5")} AS replies FROM club_department_note n JOIN "user" u ON u.id=n.author_id
      WHERE n.institution_id=$1 AND n.club_id=$2 AND n.department_id=$3 ORDER BY n.created_at DESC LIMIT 20`, [scope.institution, club, link.department_id,page.note??null,page.replyPage]),
    db.query<{ id: string; endorsement: Endorsement | null }>(`SELECT e.id,${latestEndorsement} AS endorsement FROM club_event e
      JOIN club_department cd ON (cd.institution_id,cd.club_id)=(e.institution_id,e.club_id)
      WHERE e.institution_id=$1 AND e.club_id=$2 AND e.id=ANY($3::uuid[])`, [scope.institution, club, eventIds.slice(0, 100)]),
  ]);
  return { notes: notes.rows, endorsements: new Map(endorsements.rows.flatMap(row => row.endorsement ? [[row.id, row.endorsement] as const] : [])) };
}

/** Club officers reply to their department's current note. Replies never change club or event approval. */
export async function replyToDepartmentNote(scope:Scope,raw:unknown) {
  const input=z.object({club:z.uuid(),note:z.uuid(),body:z.string().trim().min(1).max(1000)}).parse(raw);
  if(!["student","faculty"].includes(scope.role))throw unavailable();
  return transaction(async client=>{
    await lockClubActor(client,scope);
    const club=await clubAccess(client,scope,input.club);
    if(club.state!=="active"||!club.officer)throw unavailable();
    const {rows:[note]}=await client.query<{id:string}>(`SELECT n.id FROM club_department_note n
      JOIN club_department cd ON (cd.institution_id,cd.club_id,cd.department_id)=(n.institution_id,n.club_id,n.department_id)
      JOIN department d ON (d.institution_id,d.id)=(cd.institution_id,cd.department_id) AND d.active
      WHERE n.institution_id=$1 AND n.club_id=$2 AND n.id=$3 AND ${notSuspendedSql("$1","$4")} FOR SHARE OF cd,d`,
      [scope.institution,input.club,input.note,scope.account]);
    if(!note)throw unavailable();
    const {rows:[saved]}=await client.query<{id:string}>(`INSERT INTO club_department_reply (institution_id,note_id,author_id,body)
      VALUES ($1,$2,$3,$4) RETURNING id`,[scope.institution,note.id,scope.account,input.body]);
    await audit(client,scope,saved.id,"club.department_reply_sent");return saved.id;
  });
}
