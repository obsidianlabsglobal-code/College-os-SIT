import { z } from "zod";
import type { PoolClient } from "pg";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

const unavailable=()=>new WorkflowError("This recognition action is unavailable.");
type Policy={revision:number; requirements:string; minimum_founders:number; elections_allowed:boolean};
type Founder={account_id:string; initial_officer:boolean; accepted_at:Date|null; eligible:boolean};
const eligibility=`EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id)=(f.institution_id,f.account_id)
  AND m.ended_at IS NULL AND ((m.role='student' AND p.audience<>'faculty') OR (m.role='faculty' AND p.audience<>'students')))`;
const activeScope=`EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)`;

export async function proposalFounders(client:PoolClient, institution:string, proposal:string) {
  return (await client.query<Founder>(`SELECT f.account_id,f.initial_officer,f.accepted_at,${eligibility} AS eligible
    FROM club_founder_invite f JOIN club_proposal p ON (p.institution_id,p.id)=(f.institution_id,f.proposal_id)
    WHERE (f.institution_id,f.proposal_id)=($1,$2) AND f.withdrawn_at IS NULL`,[institution,proposal])).rows;
}
export async function assertRecognition(client:PoolClient,institution:string,proposal:string,revision:number|null) {
  const founders=await proposalFounders(client,institution,proposal);
  const policy=revision===null ? null : (await client.query<Policy>(
    "SELECT * FROM club_recognition_policy WHERE institution_id=$1 AND revision=$2",[institution,revision])).rows[0];
  if (founders.some(f=>!f.accepted_at || !f.eligible))
    throw new WorkflowError("Founding members must accept and still be eligible before this proposal can proceed.");
  const minimum=policy?.minimum_founders??1;
  if (1+founders.length<minimum) throw new WorkflowError(`The college requires at least ${minimum} founding members.`);
  return founders;
}
export async function latestRecognitionRevision(client:PoolClient,institution:string) {
  return (await client.query<{revision:number}>("SELECT revision FROM club_recognition_policy WHERE institution_id=$1 ORDER BY revision DESC LIMIT 1",[institution])).rows[0]?.revision??null;
}

const actions=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("recognition-policy"),requirements:z.string().trim().min(1).max(3000),
    minimum:z.coerce.number().int().min(1).max(6),elections:z.enum(["yes","no"])}),
  z.object({operation:z.literal("invite-founder"),proposal:z.uuid(),email:z.email().max(254),initial:z.enum(["member","officer"])}),
  z.object({operation:z.literal("accept-founder"),proposal:z.uuid()}),
  z.object({operation:z.literal("withdraw-founder"),proposal:z.uuid(),person:z.string().min(1).max(128)}),
]);
export function updateRecognition(scope:Scope,raw:unknown) {
  const input=actions.parse(raw);
  return transaction(async client=>{
    const {rowCount}=await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution,scope.account,scope.role]);
    if (!rowCount) throw unavailable();
    if (input.operation==="recognition-policy") {
      if (scope.role!=="admin") throw unavailable();
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('club-policy:' || $1,0))",[scope.institution]);
      const revision=(await latestRecognitionRevision(client,scope.institution)??0)+1;
      await client.query("INSERT INTO club_recognition_policy (institution_id,revision,requirements,minimum_founders,elections_allowed,created_by) VALUES ($1,$2,$3,$4,$5,$6)",
        [scope.institution,revision,input.requirements,input.minimum,input.elections==="yes",scope.account]);
      // Use the tenant id as the audit entity for institution-wide policy changes.
      await audit(client,scope,scope.institution,"club.recognition_policy_versioned",revision);
      return;
    }
    if (!["student","faculty"].includes(scope.role)) throw unavailable();
    const key=[scope.institution,input.proposal];
    const {rows:[proposal]}=await client.query<{founder_id:string; audience:string; state:string}>(
      "SELECT founder_id,audience,state FROM club_proposal WHERE (institution_id,id)=($1,$2) FOR UPDATE",key);
    if (!proposal || !["draft","changes_requested"].includes(proposal.state)) throw unavailable();
    if (input.operation==="invite-founder") {
      if (proposal.founder_id!==scope.account) throw unavailable();
      if ((await proposalFounders(client,scope.institution,input.proposal)).length>=5) throw new WorkflowError("A proposal can have up to six founding members.");
      const result=await client.query(`INSERT INTO club_founder_invite (institution_id,proposal_id,account_id,initial_officer)
        SELECT $1,$2,u.id,$4 FROM "user" u WHERE lower(u.email)=lower($3) AND u.id<>$6 AND EXISTS (
          SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=u.id AND ended_at IS NULL
            AND ((role='student' AND $5<>'faculty') OR (role='faculty' AND $5<>'students'))) ON CONFLICT DO NOTHING`,
        [...key,input.email,input.initial==="officer",proposal.audience,scope.account]);
      if (!result.rowCount) throw new WorkflowError("Choose an eligible faculty or student who has not already been invited.");
    } else if (input.operation==="accept-founder") {
      if ((scope.role==="student" && proposal.audience==="faculty") || (scope.role==="faculty" && proposal.audience==="students")) throw unavailable();
      const result=await client.query(`UPDATE club_founder_invite SET accepted_at=clock_timestamp()
        WHERE (institution_id,proposal_id,account_id)=($1,$2,$3) AND accepted_at IS NULL AND withdrawn_at IS NULL`,[...key,scope.account]);
      if (!result.rowCount) throw unavailable();
    } else {
      if (proposal.founder_id!==scope.account && input.person!==scope.account) throw unavailable();
      const result=await client.query(`UPDATE club_founder_invite SET withdrawn_at=clock_timestamp(),accepted_at=NULL
        WHERE (institution_id,proposal_id,account_id)=($1,$2,$3) AND withdrawn_at IS NULL`,[...key,input.person]);
      if (!result.rowCount) throw unavailable();
    }
    await audit(client,scope,input.proposal,"club.founding_members_changed");
  });
}

type ViewInvite={id:string; club:string; name:string; account:string; accepted_at:Date|null; initial_officer:boolean; mine:boolean};
export async function recognitionView(scope:Scope) {
  const key=[scope.institution,scope.account,scope.role];
  const [policy,invites]=await Promise.all([
    db.query<Policy>(`SELECT revision,requirements,minimum_founders,elections_allowed FROM club_recognition_policy
      WHERE institution_id=$1 AND ${activeScope} AND $3 IN ('student','faculty','admin') ORDER BY revision DESC LIMIT 1`,key),
    db.query<ViewInvite>(`SELECT p.id,p.name AS club,${studentName("$1", "u.id", "u.name")} AS name,f.account_id AS account,f.accepted_at,f.initial_officer,f.account_id=$2 AS mine
      FROM club_founder_invite f JOIN club_proposal p ON (p.institution_id,p.id)=(f.institution_id,f.proposal_id)
      JOIN "user" u ON u.id=f.account_id WHERE f.institution_id=$1 AND ${activeScope} AND f.withdrawn_at IS NULL
      AND (((($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students'))
        AND ((f.account_id=$2 AND p.state IN ('draft','changes_requested')) OR p.founder_id=$2))
        OR ($3='admin' AND p.state IN ('submitted','under_review')))
      ORDER BY p.name,name LIMIT 200`,key),
  ]);
  return {policy:policy.rows[0]??null,invites:invites.rows};
}

export async function governanceRecord(scope:Scope,club:string) {
  const {rows:[record]}=await db.query<{approved_at:Date; reviewer:string; founder:string; effective_rules:string; policy_revision:number|null}>(`
    SELECT r.approved_at, reviewer.name AS reviewer, ${studentName("$1", "founder.id", "founder.name")} AS founder,r.effective_rules,r.policy_revision
    FROM club_governance_record r JOIN "user" reviewer ON reviewer.id=r.reviewer_id JOIN "user" founder ON founder.id=r.founding_lead_id
    JOIN club_proposal p ON (p.institution_id,p.id)=(r.institution_id,r.club_id)
    WHERE r.institution_id=$1 AND r.club_id=$4 AND ${activeScope}
    AND ($3='admin' OR ((($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students')) AND EXISTS (
      SELECT 1 FROM club_member m WHERE (m.institution_id,m.club_id,m.account_id)=(r.institution_id,r.club_id,$2) AND m.state='active')))`,
    [scope.institution,scope.account,scope.role,club]);
  return record??null;
}
