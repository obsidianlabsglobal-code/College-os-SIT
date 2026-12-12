import {z} from "zod";
import type {Scope} from "../scope";
import {audit,WorkflowError} from "../assignments";
import {db,transaction} from "../db";
import {holdTransportMember,transportMemberSql} from "./catalog";

const input=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("record-count"),trip:z.uuid(),count:z.number().int().min(0).max(600)}),
  z.object({operation:z.literal("correct-count"),trip:z.uuid(),count:z.number().int().min(0).max(600),previous:z.uuid(),reason:z.string().trim().min(1).max(160)}),
]);
export async function changeOccupancy(s:Scope,raw:unknown){
  const i=input.parse(raw);
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    const t=await c.query("SELECT id FROM transport_trip WHERE institution_id=$1 AND id=$2 AND state='active' FOR UPDATE",[s.institution,i.trip]);
    if(!t.rowCount)throw new WorkflowError("Choose an active trip.");
    let previous:string|null=null,reason:string|null=null,observed:string|null=null;
    if(i.operation==="correct-count"){
      const {rows:[p]}=await c.query<{id:string;observed_at:string}>(`
        SELECT id,observed_at::text FROM transport_occupancy WHERE institution_id=$1 AND trip_id=$2
        ORDER BY recorded_at DESC,id DESC LIMIT 1`,[s.institution,i.trip]);
      if(p?.id!==i.previous)throw new WorkflowError("A newer count exists. Refresh before correcting it.");
      previous=p.id;reason=i.reason;observed=p.observed_at;
    }
    const {rows:[item]}=await c.query<{id:string}>(`INSERT INTO transport_occupancy
      (institution_id,trip_id,rider_count,recorded_by,observed_at,supersedes,correction_reason)
      VALUES($1,$2,$3,$4,COALESCE($5::timestamptz,statement_timestamp()),$6,$7) RETURNING id`,
      [s.institution,i.trip,i.count,s.account,observed,previous,reason]);
    await audit(c,s,item.id,previous?"transport.occupancy_corrected":"transport.occupancy_recorded");
    return item.id;
  });
}
export async function officeOccupancy(s:Scope){
  if(s.role!=="transport")return [];
  return (await db.query<{id:string;vehicle:string;route:string;seats:number|null;capacity:number|null;
    observation:{id:string;count:number;at:string;corrected:boolean}|null}>(`
    SELECT t.id,v.label AS vehicle,r.label AS route,t.seats_at_start AS seats,v.permitted_capacity AS capacity,
      (SELECT jsonb_build_object('id',o.id,'count',o.rider_count,'at',o.observed_at,'corrected',o.supersedes IS NOT NULL)
       FROM transport_occupancy o WHERE (o.institution_id,o.trip_id)=(t.institution_id,t.id)
       ORDER BY o.recorded_at DESC,o.id DESC LIMIT 1) AS observation
    FROM transport_trip t JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    WHERE t.institution_id=$1 AND t.state='active' AND EXISTS (${transportMemberSql("$2","'transport'")})
    ORDER BY v.label LIMIT 60`,[s.institution,s.account])).rows;
}
