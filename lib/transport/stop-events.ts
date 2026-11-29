import {z} from "zod";
import type {Scope} from "../scope";
import {db,transaction} from "../db";
import {audit,WorkflowError} from "../assignments";
import {applyBusDelayExcuses} from "../bus-delay-excuse";
import {holdTransportMember,transportMemberSql} from "./catalog";

const input=z.object({trip:z.uuid(),stop:z.uuid(),kind:z.enum(["arrival","departure"])});
export function recordStopEvent(s:Scope,raw:unknown){
  const i=input.parse(raw);
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    const {rows:[t]}=await c.query<{route_id:string;revision:number;stop_order:number}>(`
      SELECT t.route_id,t.revision,x.stop_order FROM transport_trip t
      JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision)=(t.institution_id,t.route_id,t.revision)
      WHERE t.institution_id=$1 AND t.id=$2 AND t.state='active' AND x.stop_id=$3 FOR UPDATE OF t`,
      [s.institution,i.trip,i.stop]);
    if(!t)throw new WorkflowError("Choose a stop from the active trip.");
    const {rows:[latest]}=await c.query<{stop_id:string;stop_order:number;event_kind:string}>(`
      SELECT e.stop_id,x.stop_order,e.event_kind FROM transport_stop_event e
      JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision,x.stop_id)=(e.institution_id,e.route_id,e.revision,e.stop_id)
      WHERE e.institution_id=$1 AND e.trip_id=$2
      ORDER BY x.stop_order DESC,(e.event_kind='departure') DESC LIMIT 1`,[s.institution,i.trip]);
    if(i.kind==="departure" ? latest?.stop_id!==i.stop||latest.event_kind!=="arrival"
      : latest && (latest.stop_order>=t.stop_order||latest.event_kind!=="departure"))
      throw new WorkflowError(i.kind==="departure"?"Record this stop's arrival before departure.":"Finish the last stop before recording a later arrival.");
    await c.query(`INSERT INTO transport_stop_event(institution_id,trip_id,route_id,revision,stop_id,event_kind,recorded_by)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[s.institution,i.trip,t.route_id,t.revision,i.stop,i.kind,s.account]);
    await audit(c,s,i.trip,`transport.stop_${i.kind}`,t.stop_order);
    if (i.kind==="arrival") {
      const campusIncidents=await c.query<{id:string}>(`SELECT d.id FROM transport_disruption d
        JOIN transport_route r ON (r.institution_id,r.id)=(d.institution_id,d.route_id) AND r.direction='inbound'
        WHERE d.institution_id=$1 AND d.trip_id=$2
          AND $3=(SELECT x.stop_id FROM transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision)=(d.institution_id,d.route_id,d.revision)
            ORDER BY x.stop_order DESC LIMIT 1)
          AND EXISTS (SELECT 1 FROM transport_disruption_notice n WHERE (n.institution_id,n.disruption_id)=(d.institution_id,d.id)
            AND n.delay_minutes IS NOT NULL) ORDER BY d.id`,[s.institution,i.trip,i.stop]);
      for (const {id} of campusIncidents.rows) await applyBusDelayExcuses(c,s,{incident:id});
    }
  });
}

export async function officeStopEvents(s:Scope){
  if(s.role!=="transport")return [];
  return (await db.query<{trip:string;vehicle:string;route:string;stops:{id:string;label:string;arrival:string|null;departure:string|null}[]}>(`
    SELECT t.id AS trip,v.label AS vehicle,r.label AS route,
      jsonb_agg(jsonb_build_object('id',x.stop_id,'label',x.label,'arrival',arr.recorded_at,'departure',dep.recorded_at) ORDER BY x.stop_order) AS stops
    FROM transport_trip t JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision)=(t.institution_id,t.route_id,t.revision)
    LEFT JOIN transport_stop_event arr ON (arr.institution_id,arr.trip_id,arr.stop_id,arr.event_kind)=(t.institution_id,t.id,x.stop_id,'arrival')
    LEFT JOIN transport_stop_event dep ON (dep.institution_id,dep.trip_id,dep.stop_id,dep.event_kind)=(t.institution_id,t.id,x.stop_id,'departure')
    WHERE t.institution_id=$1 AND t.state='active' AND EXISTS (${transportMemberSql("$2","'transport'")})
    GROUP BY t.institution_id,t.id,v.label,r.label ORDER BY v.label LIMIT 60`,[s.institution,s.account])).rows;
}
