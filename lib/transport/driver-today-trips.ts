import {db} from "../db";
import {transportMemberSql} from "./catalog";
import {resolveDriverPhone} from "./driver-phone";
import {noBusDays,noBusToday} from "./week-trips";

const allowed=(mode:string)=>mode==="live"?process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true":process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED==="true";
export type DriverTodayTrip={id:string;route:string;departure:string;state:"scheduled"|"active"|"completed"|"cancelled";simulated:boolean};

/**
 * Today's trips for the bus phone's unlocked driver (read only): the "Today's trips" list and the app's 15 and 5 minute
 * reminders. Same rule as the driver workspace: a scheduled trip shows for the bus phone's main driver or the driver who
 * unlocked it; a started trip shows only for the driver who drove it. `holiday`: why no bus of the college runs today.
 */
export async function driverTodayTrips(phone:unknown,session:unknown):Promise<{trips:DriverTodayTrip[];holiday:string|null}|null>{
  const b=await resolveDriverPhone(db,phone,session);
  if(!b)return null;
  const {rows}=await db.query<{id:string;route:string;departure:Date;state:DriverTodayTrip["state"];mode:string}>(`
    SELECT t.id,r.label AS route,t.scheduled_departure_at AS departure,t.state,t.mode FROM transport_trip t
    JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    WHERE t.institution_id=$1 AND t.vehicle_id=$2 AND v.active
      AND t.service_on=(statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
      AND (t.driver_id=$3 OR (t.state='scheduled' AND t.driver_id=$4))
      AND EXISTS (${transportMemberSql("$3","'driver'")})
    ORDER BY t.scheduled_departure_at LIMIT 12`,[b.institution_id,b.vehicle_id,b.session_driver,b.primary_driver]);
  const holiday=noBusToday(await noBusDays(b.institution_id),new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(new Date()));
  return {holiday,trips:rows.filter(r=>allowed(r.mode)).map(r=>({id:r.id,route:r.route,departure:r.departure.toISOString(),state:r.state,simulated:r.mode==="simulated"}))};
}
