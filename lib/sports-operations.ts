import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

const text = (max: number) => z.string().trim().min(1).max(max);
const unavailable = () => new WorkflowError("This action is unavailable.");
const localTime = z.iso.datetime({ local: true, offset: false }).refine(t => !t.endsWith("Z"));
const active = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`;
const owner = "(t.coach_id=$2 AND $3 IN ('faculty','hod'))";
const dbParams = (scope: Scope) => [scope.institution,scope.account,scope.role];
const localRange = (start: string, end: string) => `[${start}+05:30,${end}+05:30)`;

async function requireSportsMember(c: PoolClient, scope: Scope, officeOnly = false) {
  if (!(officeOnly ? scope.role === "admin" : ["admin","faculty","hod"].includes(scope.role))) throw unavailable();
  const {rowCount} = await c.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE", dbParams(scope));
  if (!rowCount) throw unavailable();
}
async function requireTeamCoach(c: PoolClient, scope: Scope, id: string) {
  if (scope.role !== "faculty" && scope.role !== "hod") throw unavailable();
  await requireSportsMember(c,scope);
  if (!(await c.query("SELECT 1 FROM sport_team WHERE institution_id=$1 AND id=$2 AND coach_id=$3 AND NOT external FOR SHARE",
    [scope.institution,id, scope.account])).rowCount) throw unavailable();
}

export async function sportOperations(scope: Scope) {
  if (!["admin","faculty","hod"].includes(scope.role)) return { kit: [], travel: [], equipment: [] };
  const params = dbParams(scope);
  const kit = db.query<{ id:string; team:string; item:string; starts:Date; ends:Date; state:string; note:string|null }>(`SELECT k.id,t.name AS team,r.name AS item,lower(k.slot) AS starts,upper(k.slot) AS ends,CASE WHEN k.state='issued' AND l.returned_at IS NOT NULL THEN 'returned' ELSE k.state END AS state,k.note
    FROM sport_kit_reservation k JOIN sport_team t ON (t.institution_id,t.id)=(k.institution_id,k.team_id)
    JOIN campus_resource r ON (r.institution_id,r.id)=(k.institution_id,k.resource_id)
    LEFT JOIN custody_loan l ON (l.institution_id,l.id)=(k.institution_id,k.loan_id)
    WHERE k.institution_id=$1 AND ($3='admin' OR ${owner}) AND ${active} ORDER BY lower(k.slot) DESC LIMIT 100`,params);
  const travel = db.query<{ id:string; team:string; destination:string; seats:number; depart_at:Date; return_at:Date; state:string; note:string|null }>(`SELECT v.id,t.name AS team,v.destination,v.seats,v.depart_at,v.return_at,v.state,v.note FROM sport_travel_request v
    JOIN sport_team t ON (t.institution_id,t.id)=(v.institution_id,v.team_id)
    WHERE v.institution_id=$1 AND ($3='admin' OR ${owner}) AND ${active} ORDER BY v.depart_at DESC LIMIT 100`,params);
  const equipment = db.query<{ id:string; name:string }>(`SELECT id,name FROM campus_resource WHERE institution_id=$1 AND kind='equipment'
    AND ${active} ORDER BY name`,params);
  const [a,b,c] = await Promise.all([kit,travel,equipment]);
  return { kit:a.rows, travel:b.rows, equipment:c.rows };
}

export function requestKit(scope: Scope, raw: unknown) {
  const v=z.object({team:z.uuid(), resource:z.uuid(), start:localTime, end:localTime}).refine(x=>x.start<x.end).parse(raw);
  return transaction(async c=>{
    await requireTeamCoach(c,scope,v.team);
    const {rows:[r]}=await c.query<{id:string}>(`INSERT INTO sport_kit_reservation(institution_id,team_id,resource_id,slot,requester_id)
      SELECT $1,$2,id,$4::tstzrange,$5 FROM campus_resource WHERE institution_id=$1 AND id=$3 AND kind='equipment'
        AND lower($4::tstzrange)>clock_timestamp() RETURNING id`,[scope.institution,v.team,v.resource,localRange(v.start,v.end),scope.account]);
    if(!r) throw new WorkflowError("Choose equipment from this college and a future time.");
    await audit(c,scope,r.id,"sport.kit_requested");
    return r.id;
  });
}
export function moveKit(scope: Scope,raw:unknown) {
  const v=z.object({id:z.uuid(),state:z.enum(["approved","declined","issued","returned"]),note:text(200),condition:z.enum(["good","damaged","lost"]).optional()}).parse(raw);
  return transaction(async c=>{
    await requireSportsMember(c,scope,true);
    const {rows:[r]}=await c.query<{ state:string; resource_id:string; issued_now:boolean; still_future:boolean; requester_id:string; loan_id:string|null; due:string }>(`SELECT state,resource_id,requester_id,loan_id,(upper(slot) AT TIME ZONE 'Asia/Kolkata')::date::text AS due,slot @> clock_timestamp() AS issued_now,
      lower(slot)>clock_timestamp() AS still_future FROM sport_kit_reservation WHERE institution_id=$1 AND id=$2 FOR UPDATE`,[scope.institution,v.id]);
    const next: Record<string,string[]>={ requested:["approved","declined"], approved:["issued","declined"], issued:["returned"] };
    if(!r || !next[r.state]?.includes(v.state)) throw unavailable();
    if(v.state==="approved" && !r.still_future) throw new WorkflowError("The requested time has already started.");
    if(v.state==="issued" && !r.issued_now) throw new WorkflowError("Issue this equipment during the approved time.");
    if(v.state==="approved" || v.state==="issued") {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('nexus-sports-kit:'||$1,0))",[r.resource_id]);
      if((await c.query("SELECT 1 FROM custody_loan WHERE institution_id=$1 AND resource_id=$2 AND returned_at IS NULL",
        [scope.institution,r.resource_id])).rowCount) throw new WorkflowError("That equipment is already checked out.");
    }
    let loan=r.loan_id;
    try {
      if (v.state==="issued") {
        const {rows:[issued]}=await c.query<{id:string}>(`INSERT INTO custody_loan(institution_id,resource_id,borrower_id,due_on,issued_by)
          SELECT $1,$2,$3,$4,$5 WHERE EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$3 AND ended_at IS NULL) RETURNING id`,
          [scope.institution,r.resource_id,r.requester_id,r.due,scope.account]);
        if(!issued) throw new WorkflowError("The requesting coach is no longer a current member.");
        loan=issued.id;
      }
      if (v.state==="returned") {
        if(!v.condition || !loan) throw new WorkflowError("Choose the condition of the returned item.");
        const returned=await c.query(`UPDATE custody_loan SET returned_at=clock_timestamp(),received_by=$3,condition=$4
          WHERE institution_id=$1 AND id=$2 AND returned_at IS NULL`,[scope.institution,loan,scope.account,v.condition]);
        if(!returned.rowCount) throw new WorkflowError("The item has already been returned.");
      }
      await c.query("UPDATE sport_kit_reservation SET state=$3,note=$4,loan_id=$5 WHERE institution_id=$1 AND id=$2",[scope.institution,v.id,v.state,v.note,loan]);
    } catch(error){
      if((error as {code?:string}).code==="23P01") throw new WorkflowError("An approved reservation already holds this equipment.");
      if((error as {code?:string}).code==="23505") throw new WorkflowError("That equipment is already checked out.");
      throw error;
    }
    await audit(c,scope,v.id,`sport.kit_${v.state}`);
  });
}
export function requestSportTravel(scope:Scope,raw:unknown){
  const v=z.object({team:z.uuid(),fixture:z.uuid(),destination:text(200),seats:z.coerce.number().int().min(1).max(100),start:localTime,end:localTime}).refine(x=>x.start<x.end).parse(raw);
  return transaction(async c=>{
    await requireTeamCoach(c,scope,v.team);
    const {rows:[r]}=await c.query<{id:string}>(`INSERT INTO sport_travel_request(institution_id,team_id,fixture_id,requester_id,destination,seats,depart_at,return_at)
      SELECT $1,$2,id,$4,$5,$6,$7,$8 FROM sport_fixture WHERE institution_id=$1 AND id=$3 AND $2 IN (home_team_id,away_team_id)
      AND state='scheduled' AND $7::timestamptz>clock_timestamp() AND $7::timestamptz<=lower(slot) AND $8::timestamptz>=upper(slot)
      ON CONFLICT DO NOTHING RETURNING id`,[scope.institution,v.team,v.fixture,scope.account,v.destination,v.seats,`${v.start}+05:30`,`${v.end}+05:30`]);
    if(!r) throw new WorkflowError("Choose an upcoming fixture for this team, times that cover it, and only one open request per fixture.");
    await audit(c,scope,r.id,"sport.travel_requested");
    return r.id;
  });
}
export function decideSportTravel(scope:Scope,raw:unknown){
  const v=z.object({id:z.uuid(),state:z.enum(["approved","declined"]),note:text(200)}).parse(raw);
  return transaction(async c=>{
    await requireSportsMember(c,scope,true);
    const r=await c.query(`UPDATE sport_travel_request v SET state=$3,note=$4 WHERE institution_id=$1 AND id=$2 AND state='requested'
      AND ($3='declined' OR (depart_at>clock_timestamp() AND EXISTS (SELECT 1 FROM sport_fixture f WHERE (f.institution_id,f.id)=(v.institution_id,v.fixture_id) AND f.state='scheduled')))`,
    [scope.institution,v.id,v.state,v.note]);
    if(!r.rowCount) throw unavailable();
    await audit(c,scope,v.id,`sport.travel_${v.state}`);
  });
}

const digest = (v:string)=>createHash("sha256").update(v).digest();
export function makeSportShareInvitation(scope:Scope){
  return transaction(async c=>{
    await requireSportsMember(c,scope,true);
    const code=randomBytes(24).toString("base64url");
    await c.query(`INSERT INTO sport_result_invitation(digest,recipient_id,expires_at,issued_by)
      VALUES ($1,$2,clock_timestamp()+interval '48 hours',$3)`,[digest(code),scope.institution,scope.account]);
    await audit(c,scope,scope.institution,"sport.result_share_invited");
    return code;
  });
}
export function sendSportResult(scope:Scope,raw:unknown){
  const v=z.object({fixture:z.uuid(),code:z.string().trim().regex(/^[A-Za-z0-9_-]{32}$/)}).parse(raw);
  return transaction(async c=>{
    await requireSportsMember(c,scope,true);
    const {rows:[inv]}=await c.query<{recipient_id:string}>(`UPDATE sport_result_invitation SET used_at=clock_timestamp()
      WHERE digest=$1 AND recipient_id<>$2 AND used_at IS NULL AND expires_at>clock_timestamp() RETURNING recipient_id`,[digest(v.code),scope.institution]);
    if(!inv) throw new WorkflowError("This invitation is not usable. Ask the other sports office for a new invitation.");
    const {rows:[r]}=await c.query<{id:string}>(`INSERT INTO sport_shared_result(sender_id,recipient_id,fixture_id,fixture_label,result_label)
      SELECT f.institution_id,$3,f.id,h.name||' v '||a.name,f.home_score||'–'||f.away_score FROM sport_fixture f
      JOIN sport_tournament t ON (t.institution_id,t.id)=(f.institution_id,f.tournament_id) AND t.level='intercollege'
      JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id)
      JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
      WHERE f.institution_id=$1 AND f.id=$2 AND f.state='completed' AND h.external<>a.external ON CONFLICT DO NOTHING RETURNING id`,
    [scope.institution,v.fixture,inv.recipient_id]);
    if(!r) throw new WorkflowError("Only one verified intercollege result with an external opponent can be shared per fixture and college.");
    await audit(c,scope,r.id,"sport.result_shared");
    return r.id;
  });
}
export function revokeSportResult(scope:Scope,id:unknown){
  const result=z.uuid().parse(id);
  return transaction(async c=>{
    await requireSportsMember(c,scope,true);
    const r=await c.query(`UPDATE sport_shared_result SET revoked_at=clock_timestamp() WHERE id=$2
      AND (sender_id=$1 OR recipient_id=$1) AND revoked_at IS NULL`,[scope.institution,result]);
    if(!r.rowCount) throw unavailable();
    await audit(c,scope,result,"sport.result_share_revoked");
  });
}
export async function sportSharedResults(scope:Scope){
  if(scope.role!=="admin")return [];
  return (await db.query<{id:string;direction:string;fixture_label:string;result_label:string;submitted_at:Date}>(`SELECT id,
    CASE WHEN sender_id=$1 THEN 'Shared by us' ELSE 'Received' END AS direction,fixture_label,result_label,submitted_at
    FROM sport_shared_result WHERE (sender_id=$1 OR recipient_id=$1) AND revoked_at IS NULL AND ${active} ORDER BY submitted_at DESC LIMIT 100`,dbParams(scope))).rows;
}

export async function eligibleResultShares(scope:Scope){
  if(scope.role!=="admin")return [];
  return (await db.query<{ id:string; name:string }>(`SELECT f.id,h.name||' v '||a.name AS name FROM sport_fixture f
    JOIN sport_tournament t ON (t.institution_id,t.id)=(f.institution_id,f.tournament_id) AND t.level='intercollege'
    JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id)
    JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
    WHERE f.institution_id=$1 AND f.state='completed' AND h.external<>a.external AND ${active} ORDER BY lower(f.slot) DESC LIMIT 100`,dbParams(scope))).rows;
}

/** SP-021: how the sports office confirmed an external opponent that is not on NEXUS, in plain words. */
export const opponentCheckLabel = {
  official_letter: "Letter on the college’s letterhead",
  official_email: "Email from the college’s official address",
  federation_listing: "Listed by the sports federation or university",
  office_call: "Call to the college’s sports office",
} as const;
type OpponentCheck = keyof typeof opponentCheckLabel;
const opponentCheck = z.enum(Object.keys(opponentCheckLabel) as [OpponentCheck, ...OpponentCheck[]]);
// Only an official role is kept, so a personal email address or phone number is refused.
const officialRole = text(120).refine(v => !/@|\d{6,}/.test(v.replace(/[\s()+-]/g, "")),
  { message: "Enter the contact’s role, such as Physical Education Director, not a personal email or phone number." });

/** SP-021: the sports office records who an external opponent is and how it was verified; only then can it be scheduled. */
export function verifyExternalOpponent(scope: Scope, raw: unknown) {
  const v = z.object({ team: z.uuid(), institution: text(200), contactRole: officialRole, method: opponentCheck }).parse(raw);
  return transaction(async c => {
    await requireSportsMember(c, scope, true);
    const { rows: [team] } = await c.query<{ external: boolean }>("SELECT external FROM sport_team WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, v.team]);
    if (!team) throw unavailable();
    if (!team.external) throw new WorkflowError("Only external opponents need this check.");
    const { rowCount } = await c.query(`INSERT INTO sport_external_opponent(institution_id,team_id,institution_name,contact_role,method,verified_by)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [scope.institution, v.team, v.institution, v.contactRole, v.method, scope.account]);
    if (!rowCount) throw new WorkflowError("This opponent is already verified.");
    await audit(c, scope, v.team, "sport.opponent_verified");
  });
}

export type ExternalOpponent = { id: string; name: string; sport: string; institution_name: string | null; contact_role: string | null;
  method: OpponentCheck | null; verified_by: string | null; verified_at: Date | null };
/** SP-021: verification records stay with this college's sports office. */
export async function externalOpponents(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<ExternalOpponent>(`SELECT t.id,t.name,t.sport,o.institution_name,o.contact_role,o.method,u.name AS verified_by,o.verified_at
    FROM sport_team t LEFT JOIN sport_external_opponent o ON (o.institution_id,o.team_id)=(t.institution_id,t.id) LEFT JOIN "user" u ON u.id=o.verified_by
    WHERE t.institution_id=$1 AND t.external AND ${active} ORDER BY t.sport,t.name`, dbParams(scope))).rows;
}
