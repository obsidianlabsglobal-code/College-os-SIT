import {z} from "zod";
import {audit,WorkflowError} from "../assignments";
import {db,transaction} from "../db";
import type {Scope} from "../scope";
import {holdTransportMember,transportMemberSql} from "./catalog";

const ops=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("maintenance-report"),vehicle:z.uuid(),summary:z.string().trim().min(1).max(180)}),
  z.object({operation:z.literal("maintenance-clear"),maintenance:z.uuid(),day:z.iso.date(),note:z.string().trim().min(1).max(300)}),
]);
export function changeMaintenance(s:Scope,raw:unknown){
  const i=ops.parse(raw);
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    if(i.operation==="maintenance-report"){
      if(!(await c.query("SELECT 1 FROM transport_vehicle WHERE institution_id=$1 AND id=$2 FOR UPDATE",[s.institution,i.vehicle])).rowCount)
        throw new WorkflowError("Choose a vehicle in your institution.");
      const {rows:[entry]}=await c.query<{id:string}>(`INSERT INTO transport_maintenance(institution_id,vehicle_id,opened_by,summary)
        VALUES($1,$2,$3,$4) RETURNING id`,[s.institution,i.vehicle,s.account,i.summary]);
      await audit(c,s,entry.id,"transport.maintenance_recorded");return entry.id;
    }
    const {rows:[r]}=await c.query<{cleared_at:Date|null}>("SELECT cleared_at FROM transport_maintenance WHERE institution_id=$1 AND id=$2 FOR UPDATE",[s.institution,i.maintenance]);
    if(!r||r.cleared_at)throw new WorkflowError("This maintenance record is already closed or unavailable.");
    const changed=await c.query(`UPDATE transport_maintenance SET service_on=$3,cleared_by=$4,clearance_note=$5,cleared_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2 AND $3::date BETWEEN (recorded_at AT TIME ZONE 'Asia/Kolkata')::date AND (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date`,
      [s.institution,i.maintenance,i.day,s.account,i.note]);
    if(!changed.rowCount)throw new WorkflowError("Record an actual service date from when the fault was logged through today.");
    await audit(c,s,i.maintenance,"transport.maintenance_cleared");
  });
}
export async function maintenanceDesk(s:Scope){
  if(s.role!=="transport")return {items:[],patterns:[]};
  const args=[s.institution,s.account],gate=`EXISTS (${transportMemberSql("$2","'transport'")})`;
  const [items,patterns]=await Promise.all([
    db.query<{id:string;vehicle:string;summary:string;service:string|null;note:string|null}>(`SELECT m.id,v.label AS vehicle,m.summary,
      to_char(m.service_on,'YYYY-MM-DD') AS service,m.clearance_note AS note FROM transport_maintenance m
      JOIN transport_vehicle v ON (v.institution_id,v.id)=(m.institution_id,m.vehicle_id)
      WHERE m.institution_id=$1 AND ${gate} ORDER BY m.recorded_at DESC LIMIT 80`,args),
    db.query<{vehicle:string;route:string;stop:string;kind:string;hour:number;count:number}>(`SELECT v.label AS vehicle,a.label AS route,r.label AS stop,d.kind,
      extract(hour FROM d.created_at AT TIME ZONE 'Asia/Kolkata')::int AS hour,count(*)::int AS count
      FROM transport_disruption d JOIN transport_trip t ON (t.institution_id,t.id)=(d.institution_id,d.trip_id)
      JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      JOIN transport_route a ON (a.institution_id,a.id)=(d.institution_id,d.route_id)
      JOIN transport_route_stop r ON (r.institution_id,r.route_id,r.revision,r.stop_id)=(d.institution_id,d.route_id,d.revision,d.stop_id)
      WHERE d.institution_id=$1 AND d.created_at>clock_timestamp()-interval '30 days' AND ${gate}
      GROUP BY v.label,a.label,r.label,d.kind,hour ORDER BY count DESC LIMIT 60`,args)
  ]);
  return {items:items.rows,patterns:patterns.rows};
}

export type MaintenanceVehicle={id:string;label:string;active:boolean;last_service:string|null;upcoming:number;
  open:{summary:string;recorded_at:string}[]};
export type ReportedFault={kind:string;created_at:Date;vehicle_id:string;vehicle:string;location:string;recorded:boolean};
/**
 * Transport office: every bus with its open maintenance records, last recorded service and trips still to run, plus faults
 * reported on trips in the last `days` days and whether a maintenance record was opened for that bus after each one.
 */
export async function maintenanceCoordination(s:Scope,days:number){
  if(s.role!=="transport"||!Number.isInteger(days)||days<1||days>180)return {vehicles:[],faults:[]};
  const args=[s.institution,s.account],gate=`EXISTS (${transportMemberSql("$2","'transport'")})`;
  const [vehicles,faults]=await Promise.all([
    db.query<MaintenanceVehicle>(`SELECT v.id,v.label,v.active,
        (SELECT to_char(max(m.service_on),'YYYY-MM-DD') FROM transport_maintenance m WHERE (m.institution_id,m.vehicle_id)=(v.institution_id,v.id)) AS last_service,
        (SELECT count(*) FROM transport_trip t WHERE (t.institution_id,t.vehicle_id)=(v.institution_id,v.id) AND t.state IN ('scheduled','active')
          AND t.service_on>=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date)::int AS upcoming,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('summary',m.summary,'recorded_at',m.recorded_at) ORDER BY m.recorded_at)
          FROM transport_maintenance m WHERE (m.institution_id,m.vehicle_id)=(v.institution_id,v.id) AND m.cleared_at IS NULL),'[]') AS open
      FROM transport_vehicle v WHERE v.institution_id=$1 AND ${gate} ORDER BY v.label LIMIT 100`,args),
    db.query<ReportedFault>(`SELECT d.kind,d.created_at,t.vehicle_id,v.label AS vehicle,l.label AS location,
        EXISTS (SELECT 1 FROM transport_maintenance m WHERE (m.institution_id,m.vehicle_id)=(t.institution_id,t.vehicle_id) AND m.recorded_at>=d.created_at) AS recorded
      FROM transport_disruption d JOIN transport_trip t ON (t.institution_id,t.id)=(d.institution_id,d.trip_id)
      JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      JOIN transport_route_stop l ON (l.institution_id,l.route_id,l.revision,l.stop_id)=(d.institution_id,d.route_id,d.revision,d.stop_id)
      WHERE d.institution_id=$1 AND d.kind IN ('puncture','breakdown','fuel','accident_no_injuries','accident_injury')
        AND d.created_at>clock_timestamp()-make_interval(days=>$3::int) AND ${gate}
      ORDER BY d.created_at DESC LIMIT 100`,[...args,days]),
  ]);
  return {vehicles:vehicles.rows,faults:faults.rows};
}
