import type { PoolClient } from "pg";
import { phoneField } from "../phone";
import { z } from "zod";
import { audit,WorkflowError } from "../assignments";
import { accountInActiveDepartmentSql } from "../active-departments";
import { db,transaction } from "../db";
import type { Scope } from "../scope";
import { holdTransportMember, transportMemberSql } from "./catalog";
import { tripServiceStateSql, type RecordedTripState, type TripServiceState } from "./service-state";

const unavailable=()=>new WorkflowError("This trip or operation is unavailable.");
const configuredLive=()=>process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true";
const input=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("create-trip"),schedule:z.uuid(),day:z.iso.date(),mode:z.enum(["simulated","live"]),driver:z.string().trim().min(1).max(100).optional()}),
  z.object({operation:z.enum(["start-trip","complete-trip","cancel-trip"]),trip:z.uuid()}),
  z.object({operation:z.literal("assign-driver"),trip:z.uuid(),driver:z.string().trim().min(1).max(100)}),
  z.object({operation:z.literal("create-week-trips")}),
  z.object({operation:z.literal("driver-phone"),driver:z.string().trim().min(1).max(100),phone:phoneField}),
]);
export function changeTransportTrip(s:Scope,raw:unknown) {
  const i=input.parse(raw);
  const tenant=s.institution;
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    try {
      if(i.operation==="driver-phone"){
        // The number riders and the office call from a running trip. Only for a current driver of this college.
        if(!(await c.query(`${transportMemberSql("$2","'driver'")} FOR SHARE`,[tenant,i.driver])).rowCount) throw unavailable();
        await c.query(`INSERT INTO person_detail(institution_id,account_id,phone) VALUES($1,$2,$3)
          ON CONFLICT(institution_id,account_id) DO UPDATE SET phone=EXCLUDED.phone,updated_at=clock_timestamp()`,[tenant,i.driver,i.phone]);
        await audit(c,s,tenant,"transport.driver_phone_number_set",undefined,i.driver);
        return i.driver;
      }
      if(i.operation==="create-week-trips"){
        // One step for the office: today's and the next six days' live trips from every active weekly schedule, each with
        // the main driver of that bus's NEXUS Driver phone when one is set up. Trips that already exist are left alone, and a
        // service that has a trip that day under an earlier time or stop list, finished and cancelled ones too, gets no second one:
        // the database leaves that row out (transport_trip_once, db/999_…_012_one_run_per_service.sql).
        if(!configuredLive()) throw new WorkflowError("Live operation has not been authorized.");
        await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND active ORDER BY id FOR UPDATE",[tenant]);
        const {rows}=await c.query<{id:string}>(`INSERT INTO transport_trip(institution_id,schedule_id,route_id,revision,vehicle_id,service_on,
            scheduled_departure_at,mode,driver_id,created_by)
          SELECT x.institution_id,x.id,x.route_id,x.revision,x.vehicle_id,d.day,(d.day+x.departure) AT TIME ZONE 'Asia/Kolkata','live',
            COALESCE((SELECT p.primary_driver FROM transport_driver_phone p WHERE p.institution_id=x.institution_id AND p.vehicle_id=x.vehicle_id
              AND p.revoked_at IS NULL AND EXISTS (${transportMemberSql("p.primary_driver","'driver'")}) ORDER BY p.id LIMIT 1),
            -- A bus from the college's bus list with no driver phone yet: the driver the bus list names (db/999_zzzzzzzzzzz_bus_trips.sql).
            (SELECT b.driver_id FROM transport_bus b WHERE b.institution_id=x.institution_id AND (b.route_id=x.route_id OR b.return_route_id=x.route_id)
              AND b.driver_id IS NOT NULL AND EXISTS (${transportMemberSql("b.driver_id","'driver'")}) ORDER BY b.sort,b.code LIMIT 1)),$2
          FROM transport_schedule x
          JOIN transport_vehicle v ON (v.institution_id,v.id)=(x.institution_id,x.vehicle_id)
          JOIN transport_route r ON (r.institution_id,r.id)=(x.institution_id,x.route_id)
          CROSS JOIN LATERAL (SELECT ((clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date+n) AS day FROM generate_series(0,6) n) d
          WHERE x.institution_id=$1 AND x.active AND v.active AND r.active AND r.published_revision=x.revision
            AND x.weekday=EXTRACT(ISODOW FROM d.day) AND (d.day+x.departure) AT TIME ZONE 'Asia/Kolkata'>clock_timestamp()
          ON CONFLICT (institution_id,schedule_id,service_on) DO NOTHING RETURNING id`,[tenant,s.account]);
        for(const r of rows) await audit(c,s,r.id,"transport.trip_scheduled");
        return String(rows.length);
      }
      if(i.operation==="create-trip"){
        if(i.mode==="live"&&!configuredLive()) throw new WorkflowError("Live operation has not been authorized.");
        if(i.driver && !(await c.query(`${transportMemberSql("$2","'driver'")} FOR SHARE`,[tenant,i.driver])).rowCount) throw unavailable();
        const {rows:[schedule]}=await c.query<{route_id:string}>(`SELECT route_id FROM transport_schedule
          WHERE institution_id=$1 AND id=$2 AND active`,[tenant,i.schedule]);
        if(!schedule || !(await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND id=$2 AND active FOR UPDATE",[tenant,schedule.route_id])).rowCount) throw unavailable();
        const {rows:[created]}=await c.query<{id:string}>(`INSERT INTO transport_trip(institution_id,schedule_id,route_id,revision,vehicle_id,service_on,
          scheduled_departure_at,mode,driver_id,created_by)
          SELECT x.institution_id,x.id,x.route_id,x.revision,x.vehicle_id,$3::date,($3::date+x.departure) AT TIME ZONE 'Asia/Kolkata',$4,$5,$6
          FROM transport_schedule x JOIN transport_vehicle v ON (v.institution_id,v.id)=(x.institution_id,x.vehicle_id)
          WHERE x.institution_id=$1 AND x.id=$2 AND x.active AND v.active AND x.weekday=EXTRACT(ISODOW FROM $3::date) FOR SHARE OF x,v
          RETURNING id`,[tenant,i.schedule,i.day,i.mode,i.driver??null,s.account]);
        // The same guard left the row out, or the schedule does not run that day.
        if(!created && (await c.query(`SELECT 1 FROM transport_schedule x JOIN transport_trip t ON (t.institution_id,t.route_id,t.service_on)=(x.institution_id,x.route_id,$3::date)
          WHERE x.institution_id=$1 AND x.id=$2 AND x.active AND x.weekday=EXTRACT(ISODOW FROM $3::date) LIMIT 1`,[tenant,i.schedule,i.day])).rowCount)
          throw new WorkflowError("A trip already exists for this service on that day, even if it was finished or cancelled. To run a cancelled trip after all, add another weekly service a few minutes earlier or later.");
        if(!created) throw new WorkflowError("Choose an active schedule and a date on its service day.");
        await audit(c,s,created.id,"transport.trip_scheduled");return created.id;
      }
      const {rows:[candidate]}=await c.query<{route_id:string}>("SELECT route_id FROM transport_trip WHERE institution_id=$1 AND id=$2",[tenant,i.trip]);
      if(!candidate || !(await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND id=$2 FOR UPDATE",[tenant,candidate.route_id])).rowCount) throw unavailable();
      const {rows:[t]}=await c.query<{state:string;mode:string;route_id:string;revision:number;driver_id:string|null;same_day:boolean}>(`
        SELECT t.state,t.mode,t.route_id,t.revision,t.driver_id,
        service_on=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AS same_day FROM transport_trip t
        WHERE t.institution_id=$1 AND t.id=$2 FOR UPDATE`,[tenant,i.trip]);
      if(!t) throw unavailable();
      if(i.operation==="assign-driver"){
        // AD-034: the office names or changes the operator of a dated trip until its driver begins the pre-trip check.
        if(t.state!=="scheduled") throw new WorkflowError("Only a scheduled trip can change driver.");
        if((await c.query("SELECT 1 FROM transport_driver_check WHERE institution_id=$1 AND trip_id=$2",[tenant,i.trip])).rowCount)
          throw new WorkflowError("The assigned driver has started the pre-trip check. Record a driver swap instead.");
        if(!(await c.query(`${transportMemberSql("$2","'driver'")} FOR SHARE`,[tenant,i.driver])).rowCount) throw unavailable();
        if(t.driver_id===i.driver) return i.trip;
        await c.query("UPDATE transport_trip SET driver_id=$3 WHERE institution_id=$1 AND id=$2",[tenant,i.trip,i.driver]);
        await audit(c,s,i.trip,"transport.trip_driver_assigned");return i.trip;
      }
      if(i.operation==="start-trip"){
        if(t.state!=="scheduled") throw new WorkflowError("This trip has already changed. Reload to check its state.");
        if(t.mode==="live" && (!configuredLive() || !t.same_day || !t.driver_id)) throw new WorkflowError("Live operation requires approval, a current driver and today's trip.");
        if(t.driver_id && !(await c.query(`${transportMemberSql("$2","'driver'")} FOR SHARE`,[tenant,t.driver_id])).rowCount) throw unavailable();
        await activateTransportTrip(c,tenant,i.trip,t.route_id,t.revision);
        await audit(c,s,i.trip,"transport.trip_started");return i.trip;
      }
      if(t.state==="completed" || t.state==="cancelled" || (i.operation==="complete-trip"&&t.state!=="active")) throw unavailable();
      const state=i.operation==="complete-trip"?"completed":"cancelled";
      await closeTransportTrip(c,tenant,i.trip,state);
      await audit(c,s,i.trip,`transport.trip_${state}`);return i.trip;
    }catch(e){
      if((e as {code?:string}).code==="23505") throw new WorkflowError("A trip already exists for that schedule or the route, bus or driver is in use.");
      throw e;
    }
  });
}
// Called only from transaction paths that have verified scope, locked the route and trip,
 // and validated the current state. Keeping both callers here preserves the rider snapshot.
export async function activateTransportTrip(c:PoolClient,tenant:string,trip:string,route:string,revision:number) {
        const {rows:[vehicle]}=await c.query<{id:string;active:boolean;crew_conflict:boolean;conductor_id:string|null}>(`
          SELECT v.id,v.active,x.conductor_id,COALESCE(x.conductor_id=t.driver_id,false) AS crew_conflict FROM transport_trip t
          JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
          LEFT JOIN transport_trip_conductor x ON (x.institution_id,x.trip_id)=(t.institution_id,t.id)
          WHERE t.institution_id=$1 AND t.id=$2 FOR UPDATE OF v`,[tenant,trip]);
        if(!vehicle?.active)throw new WorkflowError("This bus is unavailable.");
        if(vehicle.crew_conflict)throw new WorkflowError("Ask the office to assign a different conductor before starting.");
        if(vehicle.conductor_id&&!(await c.query(`${transportMemberSql("$2","ANY($3::text[])")} FOR SHARE`,
          [tenant,vehicle.conductor_id,["driver","transport"]])).rowCount)
          throw new WorkflowError("Ask the office to update the conductor before starting.");
        if((await c.query(`SELECT 1 FROM transport_maintenance
          WHERE institution_id=$1 AND vehicle_id=$2 AND cleared_at IS NULL LIMIT 1`,[tenant,vehicle.id])).rowCount)
          throw new WorkflowError("This bus has an open maintenance record. The office must record service and clear it before departure.");

        await c.query(`UPDATE transport_trip t SET state='active',started_at=clock_timestamp(),seats_at_start=v.seat_capacity
          FROM transport_vehicle v WHERE t.institution_id=$1 AND t.id=$2 AND (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)`,[tenant,trip]);
        await c.query(`INSERT INTO transport_trip_rider(institution_id,trip_id,student_id,route_id,revision,stop_id)
          SELECT p.institution_id,$2,p.student_id,p.route_id,$4,p.stop_id FROM transport_route_choice p
          JOIN transport_route_stop r ON (r.institution_id,r.route_id,r.revision,r.stop_id)=(p.institution_id,p.route_id,$4,p.stop_id)
          WHERE p.institution_id=$1 AND p.route_id=$3 AND EXISTS (${transportMemberSql("p.student_id","'student'")})
            AND ${accountInActiveDepartmentSql("p.student_id")}
          ORDER BY p.student_id ON CONFLICT DO NOTHING`,[tenant,trip,route,revision]);
}
export async function closeTransportTrip(c:PoolClient,tenant:string,trip:string,state:"completed"|"cancelled") {
      await c.query("UPDATE transport_trip SET state=$3,ended_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",[tenant,trip,state]);
      await c.query("UPDATE transport_trip_rider SET released_at=clock_timestamp() WHERE institution_id=$1 AND trip_id=$2 AND released_at IS NULL",[tenant,trip]);
      await c.query("DELETE FROM transport_backup_fix WHERE institution_id=$1 AND trip_id=$2",[tenant,trip]);
}

export type RiderTrip={id:string;route:string;vehicle:string;stop:string;scheduled_at:string;mode:"live"|"simulated";driver:string|null;driver_phone:string|null};
export async function studentActiveTrip(s:Scope){
  if(s.role!=="student")return null;
  // The driver's name and phone go only to a rider on this running trip, for the call button.
  const {rows:[row]}=await db.query<RiderTrip>(`SELECT t.id,a.label AS route,v.label AS vehicle,r.label AS stop,t.mode,
    (SELECT u.name FROM "user" u WHERE u.id=t.driver_id) AS driver,
    (SELECT d.phone FROM person_detail d WHERE d.institution_id=t.institution_id AND d.account_id=t.driver_id) AS driver_phone,
    to_char((t.scheduled_departure_at+make_interval(mins=>r.arrival_offset_min::int)) AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS scheduled_at
    FROM transport_trip t JOIN transport_trip_rider p ON (p.institution_id,p.trip_id)=(t.institution_id,t.id)
    JOIN transport_route a ON (a.institution_id,a.id)=(t.institution_id,t.route_id)
    JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    JOIN transport_route_stop r ON (r.institution_id,r.route_id,r.revision,r.stop_id)=(p.institution_id,p.route_id,p.revision,p.stop_id)
    WHERE t.institution_id=$1 AND t.state='active' AND p.released_at IS NULL AND p.student_id=$2
    AND EXISTS (${transportMemberSql("$2","'student'")}) AND ${accountInActiveDepartmentSql("$2")}
    AND (t.mode='simulated' OR $3::boolean)`,[s.institution,s.account,configuredLive()]);
  return row??null;
}

export async function officeTripList(s:Scope){
  if(s.role!=="transport")return {trips:[],drivers:[]};
  const args=[s.institution,s.account];
  const [trips,drivers]=await Promise.all([
    db.query<{id:string;route:string;vehicle:string;day:string;departure:string;mode:"live"|"simulated";state:RecordedTripState;service_state:TripServiceState;operator:string|null;operator_phone:string|null}>(`
      SELECT t.id,r.label AS route,v.label AS vehicle,to_char(t.service_on,'YYYY-MM-DD') AS day,
        to_char(t.scheduled_departure_at AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS departure,t.mode,t.state,
        u.name AS operator,(SELECT d.phone FROM person_detail d WHERE d.institution_id=t.institution_id AND d.account_id=t.driver_id) AS operator_phone,
        ${tripServiceStateSql("t")} AS service_state
      FROM transport_trip t JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
      JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      LEFT JOIN "user" u ON u.id=t.driver_id
      WHERE t.institution_id=$1 AND EXISTS (${transportMemberSql("$2","'transport'")})
      ORDER BY (t.state='active') DESC,t.service_on DESC,t.id LIMIT 60`,args),
    db.query<{id:string;name:string;phone:string|null}>(`SELECT DISTINCT u.id,u.name,
      (SELECT d.phone FROM person_detail d WHERE d.institution_id=m.institution_id AND d.account_id=u.id) AS phone FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role='driver' AND m.ended_at IS NULL AND EXISTS (${transportMemberSql("$2","'transport'")})
      ORDER BY u.name,u.id`,args)
  ]);
  return {trips:trips.rows,drivers:drivers.rows};
}

export type OfficeTripStatus={id:string;route_id:string;code:string;route:string;vehicle:string;mode:"live"|"simulated";state:RecordedTripState;service_state:TripServiceState;
  departure:Date;started_at:Date|null;ended_at:Date|null;
  position:{lat:number;lon:number;observedAt:string;receivedAt:string}|null;
  stops:{id:string;label:string;lat:number|null;lon:number|null;offset:number}[];
  disruptions:{kind:string;state:string;created_at:string;overdue:boolean}[]};
/** Transport office day board: the trips of one service day with their recorded state, latest accepted position and disruptions. */
export async function officeTripStatus(s:Scope,day:string){
  if(s.role!=="transport"||!z.iso.date().safeParse(day).success)return [];
  return (await db.query<OfficeTripStatus>(`
    SELECT t.id,t.route_id,r.code,r.label AS route,v.label AS vehicle,t.mode,t.state,${tripServiceStateSql("t")} AS service_state,t.scheduled_departure_at AS departure,t.started_at,t.ended_at,
      (SELECT jsonb_build_object('lat',p.latitude,'lon',p.longitude,'observedAt',p.observed_at,'receivedAt',p.received_at)
        FROM transport_latest_position l JOIN transport_position p ON (p.institution_id,p.id)=(l.institution_id,l.position_id)
        WHERE (l.institution_id,l.trip_id)=(t.institution_id,t.id) AND NOT p.quarantined) AS position,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',x.stop_id,'label',x.label,'lat',x.lat,'lon',x.lon,'offset',x.arrival_offset_min) ORDER BY x.stop_order)
        FROM transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision)=(t.institution_id,t.route_id,t.revision)),'[]') AS stops,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('kind',d.kind,'state',d.state,'created_at',d.created_at,
          'overdue',d.state='open' AND COALESCE(d.update_by<=clock_timestamp(),false)) ORDER BY d.created_at)
        FROM transport_disruption d WHERE (d.institution_id,d.trip_id)=(t.institution_id,t.id)),'[]') AS disruptions
    FROM transport_trip t JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    WHERE t.institution_id=$1 AND t.service_on=$3::date AND EXISTS (${transportMemberSql("$2","'transport'")})
    ORDER BY t.scheduled_departure_at,r.code,t.id LIMIT 100`,[s.institution,s.account,day])).rows;
}
