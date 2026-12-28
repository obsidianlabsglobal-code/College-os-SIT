import { z } from "zod";
import type { PoolClient } from "pg";
import { audit,WorkflowError } from "./assignments";
import { clubAccess,lockClubActor } from "./clubverse";
import { db,transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

const unavailable=()=>new WorkflowError("This club record action is unavailable.");
const text=(max:number)=>z.string().trim().min(1).max(max);
const club=z.uuid(), id=z.uuid();
const stamp=z.iso.datetime({local:true,precision:-1}).refine(value=>!value.endsWith("Z"));
const operations=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("club-meeting"),club,title:text(120),starts:stamp,location:text(120),agenda:text(2000)}),
  z.object({operation:z.literal("club-minutes"),club,id,minutes:text(3000)}),
  z.object({operation:z.literal("club-meeting-cancel"),club,id}),
  z.object({operation:z.literal("archive-submit"),club,kind:z.enum(["decision","document","custody"]),title:text(140),reference:text(160),summary:text(2000)}),
  z.object({operation:z.literal("archive-review"),club,id,decision:z.enum(["approved","declined"])}),
  z.object({operation:z.literal("achievement-claim"),club,kind:z.enum(["event","project"]),source:id,title:text(140)}),
  z.object({operation:z.literal("achievement-review"),club,id,decision:z.enum(["verified","declined"])}),
]);
async function supportingEvidence(client:PoolClient,key:string[],account:string,kind:"event"|"project",source:string) {
  const values=[...key,source,account];
  const data=kind==="event" ? await client.query(`SELECT 1 FROM club_event e JOIN club_registration r ON (r.institution_id,r.event_id)=(e.institution_id,e.id)
    WHERE (e.institution_id,e.club_id,e.id)=($1,$2,$3) AND e.state='completed' AND r.account_id=$4 AND r.verified_at IS NOT NULL`,values)
    : await client.query(`SELECT 1 FROM club_project p JOIN club_project_participant m ON (m.institution_id,m.project_id)=(p.institution_id,p.id)
      WHERE (p.institution_id,p.club_id,p.id)=($1,$2,$3) AND m.account_id=$4 AND m.home_club_id=p.club_id AND m.ended_at IS NULL
      AND EXISTS (SELECT 1 FROM club_project_milestone s WHERE (s.institution_id,s.project_id)=(p.institution_id,p.id) AND s.marked_at IS NOT NULL)`,values);
  if (!data.rowCount) throw new WorkflowError("The claim needs verified attendance or a reviewed milestone from your own project.");
}

export function updateClubRecords(scope:Scope,raw:unknown) {
  const input=operations.parse(raw);
  return transaction(async client=>{
    await lockClubActor(client,scope);
    const access=await clubAccess(client,scope,input.club);
    const key=[scope.institution,input.club];
    if (input.operation==="archive-review") {
      if (scope.role!=="admin") throw unavailable();
      const changed=await client.query(`UPDATE club_archive_record SET reviewed_by=$4,reviewed_at=clock_timestamp(),decision=$5
        WHERE (institution_id,club_id,id)=($1,$2,$3) AND submitted_by<>$4 AND decision IS NULL`,
        [...key,input.id,scope.account,input.decision]);
      if (!changed.rowCount) throw unavailable();
      await audit(client,scope,input.id,"club.archive_reviewed");
      return input.id;
    }
    if (access.state!=="active") throw unavailable();
    if (input.operation==="achievement-claim") {
      if (!access.member) throw unavailable();
      await supportingEvidence(client,key,scope.account,input.kind,input.source);
      const event=input.kind==="event"?input.source:null, project=input.kind==="project"?input.source:null;
      const {rows:[record]}=await client.query<{id:string}>(`INSERT INTO club_achievement
        (institution_id,club_id,account_id,event_id,project_id,title) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT DO NOTHING RETURNING id`,[...key,scope.account,event,project,input.title]);
      if (!record) throw new WorkflowError("You already claimed this source.");
      await audit(client,scope,record.id,"club.achievement_claimed");
      return record.id;
    }
    if (input.operation==="achievement-review") {
      if (!access.officer && scope.role!=="admin") throw unavailable();
      const {rows:[record]}=await client.query<{account_id:string;event_id:string|null;project_id:string|null}>(`
        SELECT account_id,event_id,project_id FROM club_achievement WHERE (institution_id,club_id,id)=($1,$2,$3)
        AND decision IS NULL AND account_id<>$4 FOR UPDATE`,[...key,input.id,scope.account]);
      if (!record) throw unavailable();
      if (input.decision==="verified") await supportingEvidence(client,key,record.account_id,record.event_id?"event":"project",
        (record.event_id??record.project_id)!);
      await client.query(`UPDATE club_achievement SET checked_by=$4,checked_at=clock_timestamp(),decision=$5
        WHERE (institution_id,club_id,id)=($1,$2,$3)`,[...key,input.id,scope.account,input.decision]);
      await audit(client,scope,input.id,"club.achievement_reviewed");
      return input.id;
    }
    if (!access.officer) throw unavailable();
    if (input.operation==="club-meeting") {
      const {rows:[record]}=await client.query<{id:string}>(`
        INSERT INTO club_meeting (institution_id,club_id,title,starts_at,location,agenda,created_by)
        SELECT i.id,$2,$3,$4::timestamp AT TIME ZONE i.timezone,$5,$6,$7 FROM institution i WHERE i.id=$1
        AND $4::timestamp AT TIME ZONE i.timezone>clock_timestamp() RETURNING id`,
        [...key,input.title,input.starts,input.location,input.agenda,scope.account]);
      if (!record) throw new WorkflowError("Schedule the meeting in the future.");
      await audit(client,scope,record.id,"club.meeting_scheduled");
      return record.id;
    }
    if (input.operation==="archive-submit") {
      const {rows:[record]}=await client.query<{id:string}>(`
        INSERT INTO club_archive_record (institution_id,club_id,title,kind,reference,summary,submitted_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[...key,input.title,input.kind,input.reference,input.summary,scope.account]);
      await audit(client,scope,record.id,"club.archive_submitted");
      return record.id;
    }
    const recordKey=[...key,input.id];
    const changed=input.operation==="club-minutes"
      ? await client.query(`UPDATE club_meeting SET minutes=$5,minutes_by=$4,recorded_at=clock_timestamp()
        WHERE (institution_id,club_id,id)=($1,$2,$3) AND starts_at<=clock_timestamp() AND cancelled_at IS NULL AND minutes IS NULL`,
        [...recordKey,scope.account,input.minutes])
      : await client.query(`UPDATE club_meeting SET cancelled_at=clock_timestamp()
        WHERE (institution_id,club_id,id)=($1,$2,$3) AND cancelled_at IS NULL AND minutes IS NULL`,recordKey);
    if (!changed.rowCount) throw new WorkflowError("Minutes can be recorded once, after an uncancelled meeting has started.");
    await audit(client,scope,input.id,input.operation==="club-minutes"?"club.meeting_minutes_recorded":"club.meeting_cancelled");
    return input.id;
  });
}

export async function clubRecords(scope:Scope,clubId:string) {
  const access=`WITH permitted AS (
      SELECT c.institution_id,c.id,c.state,$3='admin' AS office,COALESCE(cm.state='active',false) AS member,
       COALESCE(cm.state='active',false) AND EXISTS (SELECT 1 FROM club_grant g WHERE (g.institution_id,g.club_id,g.account_id)=(c.institution_id,c.id,$2)
        AND g.kind IN ('lead','officer') AND g.ended_at IS NULL AND g.valid_from<=clock_timestamp()
        AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp())) AS officer
      FROM club c JOIN club_proposal p USING (institution_id,id)
      LEFT JOIN club_member cm ON (cm.institution_id,cm.club_id,cm.account_id)=(c.institution_id,c.id,$2)
      WHERE c.institution_id=$1 AND c.id=$4 AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)
      AND ($3='admin' OR (cm.state='active' AND c.state='active' AND (($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students'))))
    )`;
  const params=[scope.institution,scope.account,scope.role,clubId];
  const [meetings,archive,achievements,sources]=await Promise.all([
    db.query<{id:string;title:string;starts_at:Date;agenda:string;location:string;minutes:string|null;cancelled_at:Date|null;day:string}>(`
      ${access} SELECT m.id,m.title,m.starts_at,m.agenda,m.location,m.minutes,m.cancelled_at,
      (m.starts_at AT TIME ZONE i.timezone)::date::text AS day
      FROM permitted p JOIN club_meeting m ON (m.institution_id,m.club_id)=(p.institution_id,p.id) JOIN institution i ON i.id=m.institution_id
      WHERE p.member OR p.office ORDER BY m.starts_at DESC LIMIT 40`,params),
    db.query<{id:string;title:string;kind:string;reference:string;summary:string;decision:string|null}>(`
      ${access} SELECT a.id,a.title,a.kind,a.reference,a.summary,a.decision FROM permitted p
      JOIN club_archive_record a ON (a.institution_id,a.club_id)=(p.institution_id,p.id)
      WHERE p.office OR p.officer OR (p.member AND a.decision='approved') ORDER BY a.submitted_at DESC LIMIT 50`,params),
    db.query<{id:string;title:string;source:string;source_id:string;requester:string;mine:boolean;decision:string|null}>(`
      ${access} SELECT a.id,a.title,COALESCE(e.title,w.title) AS source,COALESCE(a.event_id,a.project_id) AS source_id,${studentName("$1", "u.id", "u.name")} AS requester,
      a.account_id=$2 AS mine,a.decision
      FROM permitted p JOIN club_achievement a ON (a.institution_id,a.club_id)=(p.institution_id,p.id)
      LEFT JOIN club_event e ON (e.institution_id,e.id)=(a.institution_id,a.event_id)
      LEFT JOIN club_project w ON (w.institution_id,w.id)=(a.institution_id,a.project_id) JOIN "user" u ON u.id=a.account_id
      WHERE p.office OR p.officer OR a.account_id=$2 ORDER BY a.claimed_at DESC LIMIT 50`,params),
    db.query<{id:string;title:string;kind:"event"|"project"}>(`
      ${access} SELECT e.id,e.title,'event' AS kind FROM permitted p JOIN club_event e ON (e.institution_id,e.club_id)=(p.institution_id,p.id)
      JOIN club_registration r ON (r.institution_id,r.event_id)=(e.institution_id,e.id) AND r.account_id=$2 AND r.verified_at IS NOT NULL
      WHERE p.member AND p.state='active' AND e.state='completed'
      UNION ALL SELECT w.id,w.title,'project' FROM permitted p JOIN club_project w ON (w.institution_id,w.club_id)=(p.institution_id,p.id)
      JOIN club_project_participant m ON (m.institution_id,m.project_id,m.home_club_id)=(w.institution_id,w.id,w.club_id)
        AND m.account_id=$2 AND m.ended_at IS NULL WHERE p.member AND p.state='active'
        AND EXISTS (SELECT 1 FROM club_project_milestone s WHERE (s.institution_id,s.project_id)=(w.institution_id,w.id) AND s.marked_at IS NOT NULL)
      LIMIT 70`,params)
  ]);
  return {meetings:meetings.rows,archive:archive.rows,achievements:achievements.rows,sources:sources.rows};
}
