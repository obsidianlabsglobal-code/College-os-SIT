import {z} from "zod";
import {audit,WorkflowError} from "../assignments";
import {accountInActiveDepartmentSql} from "../active-departments";
import {db,transaction} from "../db";
import type {Scope} from "../scope";
import {holdTransportMember,transportMemberSql} from "./catalog";

const unavailable=()=>new WorkflowError("This transport action is unavailable.");
const input=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("propose-guidance"),procedure:z.string().trim().min(1).max(1600),channel:z.enum(["in_app","transport_desk"])}),
  z.object({operation:z.enum(["approve-guidance","decline-guidance"]),guidance:z.uuid()}),
  z.object({operation:z.literal("save-crew"),trip:z.uuid(),driver:z.string().trim().min(1).max(100),conductor:z.string().trim().max(100)}),
]);

export function changeTransportSafety(s:Scope,raw:unknown){
  const i=input.parse(raw);
  return transaction(async c=>{
    await holdTransportMember(c,s,(i.operation==="approve-guidance"||i.operation==="decline-guidance")?"principal":"transport");
    if(i.operation==="save-crew"){
      const {rows:[trip]}=await c.query<{state:string}>("SELECT state FROM transport_trip WHERE institution_id=$1 AND id=$2 FOR UPDATE",[s.institution,i.trip]);
      if(!trip||trip.state!=="scheduled")throw unavailable();
      if(i.conductor===i.driver)throw new WorkflowError("Choose different people for the driver and conductor.");
      if(!(await c.query(`${transportMemberSql("$2","'driver'")} FOR SHARE`,[s.institution,i.driver])).rowCount)
        throw new WorkflowError("Choose a current driver from this college.");
      if(i.conductor&&!(await c.query(`${transportMemberSql("$2","ANY($3::text[])")} FOR SHARE`,[s.institution,i.conductor,["driver","transport"]])).rowCount)
        throw new WorkflowError("Choose a current transport team member from this college.");
      await c.query("UPDATE transport_trip SET driver_id=$3 WHERE institution_id=$1 AND id=$2",[s.institution,i.trip,i.driver]);
      await c.query(`INSERT INTO transport_trip_conductor(institution_id,trip_id,conductor_id,assigned_by)
        VALUES($1,$2,$3,$4) ON CONFLICT(institution_id,trip_id) DO UPDATE SET conductor_id=EXCLUDED.conductor_id,
          assigned_by=EXCLUDED.assigned_by,assigned_at=clock_timestamp()`,[s.institution,i.trip,i.conductor||null,s.account]);
      await audit(c,s,i.trip,"transport.crew_assigned");
      return i.trip;
    }
    // Serialize proposals and approvals per college without locking unrelated colleges.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('transport-emergency:'||$1::text,0))",[s.institution]);
    if(i.operation==="propose-guidance"){
      const {rows:[r]}=await c.query<{id:string}>(`INSERT INTO transport_emergency_guidance(institution_id,procedure,channel,proposed_by)
        VALUES($1,$2,$3,$4) ON CONFLICT(institution_id) WHERE approved_at IS NULL AND declined_at IS NULL DO NOTHING RETURNING id`,
      [s.institution,i.procedure,i.channel,s.account]);
      if(!r)throw new WorkflowError("The principal needs to review the pending instructions first.");
      await audit(c,s,r.id,"transport.emergency_proposed");return r.id;
    }
    const {rows:[pending]}=await c.query<{proposed_by:string}>(`SELECT proposed_by FROM transport_emergency_guidance
      WHERE institution_id=$1 AND id=$2 AND approved_at IS NULL AND declined_at IS NULL FOR UPDATE`,[s.institution,i.guidance]);
    if(!pending||pending.proposed_by===s.account)throw unavailable();
    if(i.operation==="decline-guidance"){
      await c.query(`UPDATE transport_emergency_guidance SET declined_by=$3,declined_at=clock_timestamp()
        WHERE institution_id=$1 AND id=$2`,[s.institution,i.guidance,s.account]);
      await audit(c,s,i.guidance,"transport.emergency_declined");return i.guidance;
    }
    await c.query(`UPDATE transport_emergency_guidance SET retired_at=clock_timestamp()
      WHERE institution_id=$1 AND approved_at IS NOT NULL AND retired_at IS NULL`,[s.institution]);
    await c.query(`UPDATE transport_emergency_guidance SET approved_by=$3,approved_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2`,[s.institution,i.guidance,s.account]);
    await audit(c,s,i.guidance,"transport.emergency_approved");return i.guidance;
  });
}
export type Guidance={id:string;procedure:string;channel:"in_app"|"transport_desk";approved:boolean};
export async function transportGuidance(s:Scope){
  if(!["student","driver","transport","principal"].includes(s.role))return [];
  return (await db.query<Guidance>(`SELECT x.id,x.procedure,x.channel,x.approved_at IS NOT NULL AS approved
    FROM transport_emergency_guidance x WHERE x.institution_id=$1 AND x.retired_at IS NULL AND x.declined_at IS NULL
      AND (x.approved_at IS NOT NULL OR $3 IN ('transport','principal'))
      AND EXISTS (${transportMemberSql("$2","$3")}) AND ($3<>'student' OR ${accountInActiveDepartmentSql("$2")})
      ORDER BY x.proposed_at DESC`,[s.institution,s.account,s.role])).rows;
}
export async function transportCrew(s:Scope){
  if(s.role!=="transport")return {trips:[],drivers:[],conductors:[]};
  const params=[s.institution,s.account],gate=`EXISTS (${transportMemberSql("$2","'transport'")})`;
  const [trips,staff]=await Promise.all([
    db.query<{id:string;route:string;vehicle:string;day:string;depart:string;driver:string|null;conductor:string|null;driver_name:string|null;conductor_name:string|null;state:string}>(`
      SELECT t.id,r.label AS route,v.label AS vehicle,to_char(t.service_on,'YYYY-MM-DD') AS day,
        to_char(t.scheduled_departure_at AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS depart,t.driver_id AS driver,c.conductor_id AS conductor,d.name AS driver_name,member.name AS conductor_name,t.state
      FROM transport_trip t JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
      JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      LEFT JOIN transport_trip_conductor c ON (c.institution_id,c.trip_id)=(t.institution_id,t.id)
      LEFT JOIN "user" d ON d.id=t.driver_id LEFT JOIN "user" member ON member.id=c.conductor_id
      WHERE t.institution_id=$1 AND ${gate}
        AND (t.state='scheduled' OR t.service_on>=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date-30)
      ORDER BY (t.state='scheduled') DESC,t.scheduled_departure_at DESC,t.id LIMIT 100`,params),
    db.query<{id:string;name:string;driver:boolean}>(`SELECT u.id,u.name,bool_or(m.role='driver') AS driver
      FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role IN ('driver','transport') AND m.ended_at IS NULL AND ${gate}
      GROUP BY u.id ORDER BY u.name,u.id LIMIT 150`,params),
  ]);
  return {trips:trips.rows,drivers:staff.rows.filter(x=>x.driver),conductors:staff.rows};
}
