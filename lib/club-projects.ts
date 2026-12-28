import { z } from "zod";
import type { PoolClient } from "pg";
import { audit,WorkflowError } from "./assignments";
import { clubAccess,lockClubActor } from "./clubverse";
import { db,transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

const unavailable=()=>new WorkflowError("This club project action is unavailable.");
const text=(max:number)=>z.string().trim().min(1).max(max);
const key={project:z.uuid(),club:z.uuid()};
const d=z.iso.date().or(z.literal("")).optional();
const operations=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("project-create"),club:z.uuid(),kind:z.enum(["project","research","temporary"]),title:text(120),purpose:text(1200),ends:d}),
  z.object({operation:z.literal("project-member"),...key,email:z.email().max(254)}),
  z.object({operation:z.literal("project-member-end"),...key,person:text(128)}),
  z.object({operation:z.literal("project-offer"),...key,partner:z.uuid(),responsibility:text(1000)}),
  z.object({operation:z.literal("project-offer-decision"),...key,decision:z.enum(["accepted","declined"])}),
  z.object({operation:z.literal("project-milestone"),...key,title:text(120),due:z.iso.date()}),
  z.object({operation:z.literal("project-milestone-done"),...key,id:z.uuid()}),
  z.object({operation:z.literal("project-archive"),...key}),
  z.object({operation:z.literal("research-submit"),...key,title:text(120),manuscript:text(18000)}),
  z.object({operation:z.literal("research-review"),...key,id:z.uuid(),review:text(2500)}),
]);
const audience=(role:string, value:string)=>`((${role}='student' AND ${value}<>'faculty') OR (${role}='faculty' AND ${value}<>'students'))`;

async function currentPartner(client:PoolClient,scope:Scope,project:string,club:string) {
  return !!(await client.query(`SELECT 1 FROM club_project_collaboration WHERE (institution_id,project_id,partner_club_id)=($1,$2,$3)
    AND decision='accepted'`,[scope.institution,project,club])).rowCount;
}
async function isParticipant(client:PoolClient,scope:Scope,project:string,club:string) {
  return !!(await client.query(`
    SELECT 1 FROM club_project_participant p JOIN club_member m ON (m.institution_id,m.club_id,m.account_id)=(p.institution_id,p.home_club_id,p.account_id)
    WHERE (p.institution_id,p.project_id,p.home_club_id,p.account_id)=($1,$2,$3,$4) AND p.ended_at IS NULL AND m.state='active'`,
    [scope.institution,project,club,scope.account])).rowCount;
}

export function updateClubProject(scope:Scope,raw:unknown) {
  const input=operations.parse(raw);
  return transaction(async client=>{
    await lockClubActor(client,scope);
    const club=await clubAccess(client,scope,input.club);
    if (club.state!=="active") throw unavailable();
    if (input.operation==="project-create") {
      if (!club.officer || (input.kind==="research" && (scope.role!=="faculty" || club.category_id!=="academic"))) throw unavailable();
      const {rows:[record]}=await client.query<{id:string}>(`
        INSERT INTO club_project (institution_id,club_id,created_by,kind,title,purpose,ends_on)
        SELECT i.id,$2,$3,$4,$5,$6,$7 FROM institution i WHERE i.id=$1
        AND (($7::date IS NULL AND $4<>'temporary') OR $7::date>=(clock_timestamp() AT TIME ZONE i.timezone)::date)
        RETURNING id`,[scope.institution,input.club,scope.account,input.kind,input.title,input.purpose,input.ends||null]);
      if (!record) throw new WorkflowError("A temporary team requires a current or future end date.");
      await client.query(`INSERT INTO club_project_participant (institution_id,project_id,account_id,home_club_id,added_by)
        VALUES ($1,$2,$3,$4,$3)`,[scope.institution,record.id,scope.account,input.club]);
      await audit(client,scope,record.id,"club.project_created");
      return record.id;
    }
    const projectKey=[scope.institution,input.project];
    const {rows:[project]}=await client.query<{club_id:string;created_by:string;kind:string;open:boolean;archived:boolean}>(`
      SELECT p.club_id,p.created_by,p.kind,p.archived_at IS NOT NULL AS archived,p.archived_at IS NULL
        AND (p.ends_on IS NULL OR p.ends_on>=(clock_timestamp() AT TIME ZONE i.timezone)::date) AS open
      FROM club_project p JOIN institution i ON i.id=p.institution_id
      JOIN club o ON (o.institution_id,o.id)=(p.institution_id,p.club_id) AND o.state='active'
      WHERE (p.institution_id,p.id)=($1,$2) FOR UPDATE OF p`,projectKey);
    // An expired temporary team is read-only, but its managers can still archive it to close out responsibilities.
    if (!project || project.archived || (!project.open && input.operation!=="project-archive")) throw unavailable();
    const origin=project.club_id===input.club;
    const participant=club.member && await isParticipant(client,scope,input.project,input.club);
    const manager=origin && participant && club.officer;
    const partnerManager=!origin && club.lead && await currentPartner(client,scope,input.project,input.club);
    if (input.operation==="project-offer-decision") {
      if (origin || !club.lead || project.kind==="research") throw unavailable();
      const changed=await client.query(`UPDATE club_project_collaboration SET decided_by=$4,decided_at=clock_timestamp(),decision=$5
        WHERE (institution_id,project_id,partner_club_id)=($1,$2,$3) AND decision IS NULL AND offered_by<>$4`,
        [...projectKey,input.club,scope.account,input.decision]);
      if (!changed.rowCount) throw unavailable();
    } else if (input.operation==="research-submit") {
      if (!origin || !participant || project.kind!=="research") throw unavailable();
      const {rows:[record]}=await client.query<{id:string}>(`
        INSERT INTO club_research_submission (institution_id,project_id,submitted_by,title,manuscript)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`,[...projectKey,scope.account,input.title,input.manuscript]);
      await audit(client,scope,input.project,"club.research_manuscript_submitted");
      return record.id;
    } else if (input.operation==="research-review") {
      if (!manager || project.created_by!==scope.account || scope.role!=="faculty" || project.kind!=="research") throw unavailable();
      const changed=await client.query(`UPDATE club_research_submission SET reviewed_by=$4,reviewed_at=clock_timestamp(),review=$5
        WHERE (institution_id,project_id,id)=($1,$2,$3) AND reviewed_at IS NULL AND submitted_by<>$4`,
        [...projectKey,input.id,scope.account,input.review]);
      if (!changed.rowCount) throw unavailable();
    } else if (input.operation==="project-member" || input.operation==="project-member-end") {
      if (!manager && !partnerManager) throw unavailable();
      if (input.operation==="project-member") {
        const inserted=await client.query(`
          INSERT INTO club_project_participant (institution_id,project_id,account_id,home_club_id,added_by)
          SELECT $1,$2,cm.account_id,$3,$4 FROM club_member cm JOIN "user" u ON u.id=cm.account_id
          JOIN club_proposal p ON (p.institution_id,p.id)=(cm.institution_id,cm.club_id)
          WHERE (cm.institution_id,cm.club_id)=($1,$3) AND cm.state='active' AND lower(u.email)=lower($5)
          AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id)=(cm.institution_id,cm.account_id)
            AND m.ended_at IS NULL AND ${audience("m.role","p.audience")}) ON CONFLICT DO NOTHING`,
          [...projectKey,input.club,scope.account,input.email]);
        if (!inserted.rowCount) throw new WorkflowError("Choose an eligible member of your club who is not on this project.");
      } else {
        if (input.person===project.created_by) throw unavailable();
        const changed=await client.query(`UPDATE club_project_participant SET ended_at=clock_timestamp()
          WHERE (institution_id,project_id,home_club_id,account_id)=($1,$2,$3,$4) AND ended_at IS NULL`,
          [...projectKey,input.club,input.person]);
        if (!changed.rowCount) throw unavailable();
      }
    } else {
      if (!manager) throw unavailable();
      if (input.operation==="project-offer") {
        if (input.partner===input.club || project.kind==="research") throw unavailable();
        const inserted=await client.query(`INSERT INTO club_project_collaboration (institution_id,project_id,partner_club_id,responsibility,offered_by)
          SELECT $1,$2,c.id,$4,$5 FROM club c WHERE (c.institution_id,c.id)=($1,$3) AND c.state='active'
          ON CONFLICT DO NOTHING`,[...projectKey,input.partner,input.responsibility,scope.account]);
        if (!inserted.rowCount) throw unavailable();
      } else if (input.operation==="project-milestone") {
        const inserted=await client.query(`
          INSERT INTO club_project_milestone (institution_id,project_id,title,due_on)
          SELECT p.institution_id,p.id,$3,$4 FROM club_project p JOIN institution i ON i.id=p.institution_id
          WHERE (p.institution_id,p.id)=($1,$2) AND $4::date>=(clock_timestamp() AT TIME ZONE i.timezone)::date
          AND (p.ends_on IS NULL OR $4::date<=p.ends_on)`,[...projectKey,input.title,input.due]);
        if (!inserted.rowCount) throw new WorkflowError("Choose a milestone deadline within the active project dates.");
      } else if (input.operation==="project-milestone-done") {
        const updated=await client.query(`UPDATE club_project_milestone SET marked_at=clock_timestamp(),reviewed_by=$4
          WHERE (institution_id,project_id,id)=($1,$2,$3) AND marked_at IS NULL`,[...projectKey,input.id,scope.account]);
        if (!updated.rowCount) throw unavailable();
      } else {
        const archived=await client.query("UPDATE club_project SET archived_at=clock_timestamp() WHERE (institution_id,id)=($1,$2) AND archived_at IS NULL",projectKey);
        if (!archived.rowCount) throw unavailable();
      }
    }
    await audit(client,scope,input.project,`club.${input.operation.replaceAll("-","_")}`);
    return input.project;
  });
}

export async function clubProjects(scope:Scope,club:string) {
  type Project={id:string;title:string;kind:string;purpose:string;ends_on:string|null;open:boolean;archived:boolean;manager:boolean;reviewer:boolean;origin:boolean;participant:boolean};
  type Milestone={project_id:string;id:string;title:string;due_on:string;done:boolean};
  type Participant={project_id:string;account_id:string;name:string;ours:boolean};
  type Submission={project_id:string;id:string;title:string;manuscript:string;author:string;mine:boolean;review:string|null};
  type Offer={project_id:string;title:string;peer:string;peer_id:string;partner:string;responsibility:string;decision:string|null;incoming:boolean};
  const access=`
    WITH local_club AS (
      SELECT c.institution_id,c.id,
        COALESCE(cm.state='active',false) AS member,
        COALESCE(cm.state='active',false) AND EXISTS(SELECT 1 FROM club_grant g WHERE (g.institution_id,g.club_id,g.account_id)=(c.institution_id,c.id,$2)
          AND g.kind='lead' AND g.ended_at IS NULL) AS lead,
        COALESCE(cm.state='active',false) AND EXISTS(SELECT 1 FROM club_grant g WHERE (g.institution_id,g.club_id,g.account_id)=(c.institution_id,c.id,$2)
          AND g.kind IN ('lead','officer') AND g.ended_at IS NULL AND g.valid_from<=clock_timestamp()
          AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp())) AS officer
      FROM club c JOIN club_proposal q USING (institution_id,id)
      LEFT JOIN club_member cm ON (cm.institution_id,cm.club_id,cm.account_id)=(c.institution_id,c.id,$2)
      WHERE c.institution_id=$1 AND c.id=$4 AND c.state='active' AND ${audience("$3","q.audience")}
        AND EXISTS(SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ), permitted AS (
      SELECT p.*,p.ends_on::text AS ends,p.club_id=c.id AS origin, mine.account_id IS NOT NULL AS participant,
        p.archived_at IS NULL AND (p.ends_on IS NULL OR p.ends_on>=(clock_timestamp() AT TIME ZONE i.timezone)::date) AS open,
        (p.club_id=c.id AND c.officer AND mine.account_id IS NOT NULL) OR (p.club_id<>c.id AND c.lead AND incoming.decision='accepted') AS manager,
        p.club_id=c.id AND c.officer AND mine.account_id IS NOT NULL AND p.created_by=$2 AND $3='faculty' AS reviewer
      FROM club_project p JOIN local_club c ON p.institution_id=c.institution_id
      JOIN club owner ON (owner.institution_id,owner.id)=(p.institution_id,p.club_id) AND owner.state='active'
      JOIN institution i ON i.id=p.institution_id
      LEFT JOIN club_project_participant mine ON (mine.institution_id,mine.project_id,mine.home_club_id,mine.account_id)=(p.institution_id,p.id,c.id,$2)
        AND mine.ended_at IS NULL AND c.member
      LEFT JOIN club_project_collaboration incoming ON (incoming.institution_id,incoming.project_id,incoming.partner_club_id)=(p.institution_id,p.id,c.id)
      WHERE (p.club_id=c.id AND mine.account_id IS NOT NULL) OR (p.club_id<>c.id AND incoming.decision='accepted' AND (c.lead OR mine.account_id IS NOT NULL))
      ORDER BY p.created_at DESC LIMIT 30
    )`;
  const params=[scope.institution,scope.account,scope.role,club];
  const [projects,milestones,people,submissions,offers]=await Promise.all([
    db.query<Project>(`${access} SELECT id,title,kind,purpose,ends AS ends_on,open,archived_at IS NOT NULL AS archived,manager,reviewer,origin,participant FROM permitted`,params),
    db.query<Milestone>(`${access} SELECT m.project_id,m.id,m.title,m.due_on::text,m.marked_at IS NOT NULL AS done
      FROM permitted p JOIN club_project_milestone m ON (m.institution_id,m.project_id)=(p.institution_id,p.id)
      WHERE p.participant OR p.origin ORDER BY m.due_on,m.id LIMIT 150`,params),
    db.query<Participant>(`${access} SELECT m.project_id,m.account_id,${studentName("$1", "u.id", "u.name")} AS name,m.home_club_id=$4 AS ours
      FROM permitted p JOIN club_project_participant m ON (m.institution_id,m.project_id)=(p.institution_id,p.id) JOIN "user" u ON u.id=m.account_id
      JOIN club_member cm ON (cm.institution_id,cm.club_id,cm.account_id)=(m.institution_id,m.home_club_id,m.account_id) AND cm.state='active'
      WHERE m.ended_at IS NULL AND (p.participant OR m.home_club_id=$4) ORDER BY name LIMIT 150`,params),
    db.query<Submission>(`${access} SELECT s.project_id,s.id,s.title,s.manuscript,${studentName("$1", "u.id", "u.name")} AS author,s.submitted_by=$2 AS mine,s.review
      FROM permitted p JOIN club_research_submission s ON (s.institution_id,s.project_id)=(p.institution_id,p.id)
      JOIN "user" u ON u.id=s.submitted_by WHERE p.kind='research' AND (p.reviewer OR s.submitted_by=$2)
      ORDER BY s.submitted_at DESC LIMIT 20`,params),
    db.query<Offer>(`${access} SELECT p.id AS project_id,p.title,peer.name AS peer,peer.id AS peer_id,o.partner_club_id AS partner,
      o.responsibility,o.decision,o.partner_club_id=$4 AS incoming
      FROM local_club c JOIN club_project_collaboration o ON o.institution_id=c.institution_id
      JOIN club_project p ON (p.institution_id,p.id)=(o.institution_id,o.project_id)
      JOIN club_proposal peer ON (peer.institution_id,peer.id)=(p.institution_id,CASE WHEN p.club_id=$4 THEN o.partner_club_id ELSE p.club_id END)
      WHERE (o.partner_club_id=$4 AND c.lead) OR (p.club_id=$4 AND EXISTS(SELECT 1 FROM permitted a WHERE a.id=p.id AND a.manager))
      ORDER BY p.created_at DESC LIMIT 30`,params)
  ]);
  return {projects:projects.rows,milestones:milestones.rows,people:people.rows,submissions:submissions.rows,offers:offers.rows};
}
