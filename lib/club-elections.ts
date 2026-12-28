import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { clubAccess, lockClubActor } from "./clubverse";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

const denied=()=>new WorkflowError("This election action is unavailable.");
const ids={club:z.uuid(), election:z.uuid()};
const stamp=z.iso.datetime({local:true,precision:-1}).refine(value=>!value.endsWith("Z"));
const operations=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("propose-election"),club:z.uuid(),title:z.string().trim().min(1).max(120),
    opens:stamp, closes:stamp, first:z.string().min(1).max(128), second:z.string().min(1).max(128)}),
  z.object({operation:z.literal("approve-election"),...ids}),
  z.object({operation:z.literal("vote-election"),...ids,candidate:z.string().min(1).max(128)}),
  z.object({operation:z.literal("close-election"),...ids}),
]);

export function updateClubElection(scope:Scope,raw:unknown) {
  const input=operations.parse(raw);
  return transaction(async client=>{
    await lockClubActor(client,scope);
    const access=await clubAccess(client,scope,input.club);
    if (access.state!=="active") throw denied();
    const key=[scope.institution,input.club];
    if (input.operation==="propose-election") {
      if (!access.lead) throw denied();
      const result=await client.query<{id:string}>(`
        WITH latest_policy AS (
          SELECT revision,elections_allowed FROM club_recognition_policy WHERE institution_id=$1 ORDER BY revision DESC LIMIT 1
        ), schedule AS (
          SELECT $4::timestamp AT TIME ZONE timezone AS opens,$5::timestamp AT TIME ZONE timezone AS closes FROM institution WHERE id=$1
        )
        INSERT INTO club_election (institution_id,club_id,policy_revision,proposed_by,title,opens_at,closes_at)
        SELECT $1,$2,p.revision,$3,$6,s.opens,s.closes FROM latest_policy p CROSS JOIN schedule s
        WHERE p.elections_allowed AND s.opens>clock_timestamp() AND s.closes>s.opens
        AND NOT EXISTS (SELECT 1 FROM club_election WHERE institution_id=$1 AND club_id=$2 AND closed_at IS NULL)
        RETURNING id`,[...key,scope.account,input.opens,input.closes,input.title]);
      const election=result.rows[0]?.id;
      if (!election) throw new WorkflowError("An approved election policy, a valid future voting window, and no unfinished election are required.");
      const roster=await client.query(`
        SELECT cm.account_id FROM club_member cm JOIN club_proposal p ON (p.institution_id,p.id)=(cm.institution_id,cm.club_id)
        WHERE cm.institution_id=$1 AND cm.club_id=$2 AND cm.account_id=ANY($3::text[]) AND cm.state='active'
        AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id)=(cm.institution_id,cm.account_id)
          AND m.ended_at IS NULL AND ((m.role='student' AND p.audience<>'faculty') OR (m.role='faculty' AND p.audience<>'students'))) FOR SHARE OF cm`,
        [...key,[input.first,input.second]]);
      if (roster.rowCount!==2) throw new WorkflowError("Choose two different active and eligible club members.");
      await client.query("INSERT INTO club_election_candidate (institution_id,election_id,account_id) VALUES ($1,$2,$3),($1,$2,$4)",
        [scope.institution,election,input.first,input.second]);
      await audit(client,scope,election,"club.election_proposed");
      return election;
    }
    const {rows:[existing]}=await client.query<{
      proposed_by:string; approved_at:Date|null; closed_at:Date|null; before_close:boolean; voting_open:boolean;
    }>(`SELECT proposed_by,approved_at,closed_at,clock_timestamp()<closes_at AS before_close,
     opens_at<=clock_timestamp() AND clock_timestamp()<closes_at AS voting_open
     FROM club_election WHERE (institution_id,club_id,id)=($1,$2,$3) FOR UPDATE`,[...key,input.election]);
    if (!existing || existing.closed_at) throw denied();
    if (input.operation==="vote-election") {
      if (!access.member || !existing.approved_at || !existing.voting_open) throw denied();
      const inserted=await client.query(`
        INSERT INTO club_election_ballot (institution_id,election_id,voter_id,candidate_id)
        SELECT $1,$2,$3,ec.account_id FROM club_election_candidate ec JOIN club_election e ON (e.institution_id,e.id)=(ec.institution_id,ec.election_id)
        JOIN club_member cm ON (cm.institution_id,cm.club_id,cm.account_id)=(e.institution_id,e.club_id,ec.account_id) AND cm.state='active'
        JOIN club_proposal p ON (p.institution_id,p.id)=(e.institution_id,e.club_id)
        WHERE (ec.institution_id,ec.election_id,ec.account_id)=($1,$2,$4)
        AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id)=(ec.institution_id,ec.account_id)
          AND m.ended_at IS NULL AND ((m.role='student' AND p.audience<>'faculty') OR (m.role='faculty' AND p.audience<>'students')))
        ON CONFLICT DO NOTHING`,[scope.institution,input.election,scope.account,input.candidate]);
      if (!inserted.rowCount) throw new WorkflowError("You have already voted, or the candidate is no longer eligible.");
      // Do not duplicate private choices in the audit trail.
      await audit(client,scope,input.election,"club.ballot_cast");
    } else {
      if (scope.role!=="admin") throw denied();
      if (input.operation==="approve-election") {
        if (existing.approved_at || existing.proposed_by===scope.account || !existing.before_close) throw denied();
        await client.query("UPDATE club_election SET approved_by=$3,approved_at=clock_timestamp() WHERE (institution_id,id)=($1,$2)",
          [scope.institution,input.election,scope.account]);
        await audit(client,scope,input.election,"club.election_approved");
      } else {
        if (existing.before_close) throw new WorkflowError("Close and archive the election after the voting deadline.");
        await client.query("UPDATE club_election SET closed_at=clock_timestamp() WHERE (institution_id,id)=($1,$2)",[scope.institution,input.election]);
        await audit(client,scope,input.election,"club.election_closed");
      }
    }
    return input.election;
  });
}

export async function clubElections(scope:Scope,club:string) {
  type Election={id:string;title:string;opens_at:Date;closes_at:Date;approved_at:Date|null;closed_at:Date|null;voted:boolean;member:boolean;can_vote:boolean};
  type Candidate={election_id:string;account_id:string;name:string;votes:number|null;eligible:boolean};
  if (!["student","faculty","admin"].includes(scope.role)) return {elections:[] as Election[],candidates:[] as Candidate[]};
  const key=[scope.institution,scope.account,scope.role,club];
  const authorized=`WITH permitted AS (
    SELECT e.*,COALESCE(cm.state='active',false) AS member
    FROM club_election e JOIN club c ON (c.institution_id,c.id)=(e.institution_id,e.club_id)
    JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id)
    LEFT JOIN club_member cm ON (cm.institution_id,cm.club_id,cm.account_id)=(e.institution_id,e.club_id,$2)
    WHERE e.institution_id=$1 AND e.club_id=$4 AND c.state='active'
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)
      AND ($3='admin' OR ((($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students'))
        AND cm.state='active' AND (e.approved_at IS NOT NULL OR e.proposed_by=$2)))
    ORDER BY e.opens_at DESC LIMIT 20
  )`;
  const [elections,candidates]=await Promise.all([
    db.query<Election>(`${authorized} SELECT e.id,e.title,e.opens_at,e.closes_at,e.approved_at,e.closed_at,e.member,
      e.approved_at IS NOT NULL AND e.closed_at IS NULL AND clock_timestamp()>=e.opens_at AND clock_timestamp()<e.closes_at AS can_vote,
      EXISTS (SELECT 1 FROM club_election_ballot b WHERE (b.institution_id,b.election_id,b.voter_id)=(e.institution_id,e.id,$2)) AS voted
      FROM permitted e ORDER BY e.opens_at DESC`,key),
    db.query<Candidate>(`${authorized} SELECT e.id AS election_id,ec.account_id,${studentName("$1", "u.id", "u.name")} AS name,
      CASE WHEN e.closed_at IS NOT NULL AND e.approved_at IS NOT NULL THEN
      (SELECT count(*)::int FROM club_election_ballot b WHERE (b.institution_id,b.election_id,b.candidate_id)=(e.institution_id,e.id,ec.account_id)) END AS votes,
      EXISTS (SELECT 1 FROM club_member cm JOIN membership m ON (m.institution_id,m.account_id)=(cm.institution_id,cm.account_id)
        JOIN club_proposal p ON (p.institution_id,p.id)=(cm.institution_id,cm.club_id)
        WHERE (cm.institution_id,cm.club_id,cm.account_id)=(e.institution_id,e.club_id,ec.account_id)
          AND cm.state='active' AND m.ended_at IS NULL AND ((m.role='student' AND p.audience<>'faculty') OR (m.role='faculty' AND p.audience<>'students'))) AS eligible
      FROM permitted e JOIN club_election_candidate ec ON (ec.institution_id,ec.election_id)=(e.institution_id,e.id)
       JOIN "user" u ON u.id=ec.account_id ORDER BY name`,key),
  ]);
  return {elections:elections.rows,candidates:candidates.rows};
}
