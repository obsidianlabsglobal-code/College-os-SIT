import { createHash,randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { db,transaction } from "../db";
import { audit,WorkflowError } from "../assignments";
import type { Scope } from "../scope";
import { holdTransportMember,transportMemberSql } from "./catalog";
import { recordSpeedAlert } from "./oversight";
import { recordPickupAlerts } from "./pickup-alerts";
import { recordCountdownAlerts,wakeBusPhones } from "./bus-alerts";
import { differenceInMotion } from "./telemetry-rules";
import { distanceMeters,observation,type Observation } from "./osmand";
import { resolveDriverPhone } from "./driver-phone";

const liveEnabled=()=>process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true";
const digest=(token:string)=>createHash("sha256").update(token).digest("hex");
const deviceLabel=z.string().trim().min(1).max(100);
const clientId=z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);
const credential=z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export function issueTransportDevice(s:Scope,raw:unknown) {
  const i=z.object({vehicle:z.uuid(),label:deviceLabel,clientId:clientId.optional(),
    protocol:z.enum(["sdk","stock"]).default("sdk")}).parse(raw);
  if(i.protocol==="sdk"&&!i.clientId)throw new WorkflowError("Enter the SDK client identifier.");
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    if(!(await c.query("SELECT 1 FROM transport_vehicle WHERE institution_id=$1 AND id=$2 AND active FOR SHARE",[s.institution,i.vehicle])).rowCount)
      throw new WorkflowError("Select an active vehicle.");
    const token=randomBytes(32).toString("base64url");
    try {
      const {rows:[r]}=await c.query<{id:string}>(`INSERT INTO transport_device(institution_id,vehicle_id,display_name,client_id,credential_digest)
        VALUES($1,$2,$3,$4,$5) RETURNING id`,[s.institution,i.vehicle,i.label,i.protocol==="stock"?"stock-"+digest(token):i.clientId,digest(token)]);
      await audit(c,s,r.id,"transport.device_issued");
      return {id:r.id,token,protocol:i.protocol};
    } catch(e) {
      if((e as {code?:string}).code==="23505")throw new WorkflowError("That identifier is already bound. Revoke it or use a new one.");
      throw e;
    }
  });
}
export function revokeTransportDevice(s:Scope,raw:unknown) {
  const id=z.uuid().parse(raw);
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    const {rowCount}=await c.query("SELECT 1 FROM transport_device WHERE institution_id=$1 AND id=$2 AND revoked_at IS NULL FOR UPDATE",[s.institution,id]);
    if(!rowCount)throw new WorkflowError("The binding is not active.");
    await c.query("UPDATE transport_device SET revoked_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",[s.institution,id]);
    await audit(c,s,id,"transport.device_revoked");
  });
}
export async function transportDevices(s:Scope) {
  if(s.role!=="transport")return [];
  return (await db.query<{id:string;name:string;vehicle:string;revoked:boolean}>(`SELECT d.id,d.display_name AS name,v.label AS vehicle,d.revoked_at IS NOT NULL AS revoked
    FROM transport_device d JOIN transport_vehicle v ON (v.institution_id,v.id)=(d.institution_id,d.vehicle_id)
    WHERE d.institution_id=$1 AND EXISTS (${transportMemberSql("$2","'transport'")}) ORDER BY d.revoked_at NULLS FIRST,d.display_name`,[s.institution,s.account])).rows;
}
type BoundTrip={id:string;vehicle_id:string;started_at:Date};
type Result="accepted"|"quarantined"|"duplicate-or-old"|"no-trip"|"unauthorized"|"invalid-time"|"rate-limited";
const seven=7*86400_000;
const liveIngestMs=120_000;

async function writePosition(c:PoolClient,tenant:string,trip:BoundTrip,source:"live"|"simulated",device:string|null,fix:Observation,now:Date):Promise<Result>{
  const t=Date.parse(fix.observedAt),n=now.getTime();
  if(!Number.isFinite(t) || t>n+30_000 || t<n-(source==="live"?liveIngestMs:seven) || t<trip.started_at.getTime())return "invalid-time";
  const {rows:[old]}=await c.query<{latitude:number;longitude:number;observed_at:Date;accuracy_m:number|null}>(`
    SELECT p.latitude,p.longitude,p.observed_at,p.accuracy_m FROM transport_latest_position l
    JOIN transport_position p ON (p.institution_id,p.id)=(l.institution_id,l.position_id) WHERE l.institution_id=$1 AND l.trip_id=$2`,[tenant,trip.id]);
  if(old && t<=old.observed_at.getTime())return "duplicate-or-old";
  const quarantine=differenceInMotion(old,fix,t);
  const {rows:[entry]}=await c.query<{id:string}>(`INSERT INTO transport_position(institution_id,trip_id,vehicle_id,device_id,source,observed_at,
    latitude,longitude,accuracy_m,speed_kmh,quarantined) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT DO NOTHING RETURNING id`,[tenant,trip.id,trip.vehicle_id,device,source,fix.observedAt,fix.lat,fix.lon,fix.accuracy??null,fix.speedKmh??null,quarantine]);
  if(!entry)return "duplicate-or-old";
  if(quarantine)return "quarantined";
  await c.query(`INSERT INTO transport_latest_position(institution_id,trip_id,position_id) VALUES($1,$2,$3)
    ON CONFLICT(institution_id,trip_id) DO UPDATE SET position_id=EXCLUDED.position_id`,[tenant,trip.id,entry.id]);
  if(n-t<=90_000)await c.query("DELETE FROM transport_backup_fix WHERE institution_id=$1 AND trip_id=$2",[tenant,trip.id]);
  return "accepted";
}
export function acceptOsmAnd(token:string,reportedId:string,raw:unknown):Promise<Result>{
  if(!liveEnabled()||!credential.safeParse(token).success||!clientId.safeParse(reportedId).success)return Promise.resolve("unauthorized");
  const fix=observation.parse(raw);
  return transaction(async c=>{
    const {rows:[d]}=await c.query<{institution_id:string;id:string;vehicle_id:string;rate_window:Date|null;rate_count:number;now:Date}>(`
      SELECT d.institution_id,d.id,d.vehicle_id,d.rate_window,d.rate_count,clock_timestamp() AS now FROM transport_device d
      JOIN transport_vehicle v ON (v.institution_id,v.id)=(d.institution_id,d.vehicle_id)
      WHERE d.credential_digest=$1 AND d.client_id=$2 AND d.revoked_at IS NULL AND v.active FOR UPDATE OF d`,[digest(token),reportedId]);
    if(!d)return "unauthorized";
    const current=!!d.rate_window && d.now.getTime()-d.rate_window.getTime()<60_000;
    if(current && d.rate_count>=16)return "rate-limited";
    await c.query("UPDATE transport_device SET rate_window=$3,rate_count=$4 WHERE institution_id=$1 AND id=$2",
      [d.institution_id,d.id,current?d.rate_window:d.now,current?d.rate_count+1:1]);
    const {rows:[t]}=await c.query<BoundTrip>(`SELECT id,vehicle_id,started_at FROM transport_trip WHERE institution_id=$1
      AND vehicle_id=$2 AND mode='live' AND state='active' FOR UPDATE`,[d.institution_id,d.vehicle_id]);
    if(!t)return "no-trip";
    const result=await writePosition(c,d.institution_id,t,"live",d.id,fix,d.now);
    if(result!=="accepted") return result;
    await recordPickupAlerts(c,d.institution_id,t.id,fix,d.now);
    // The 15/10/5/2 minute heads-ups (lib/transport/bus-alerts.ts) carry the phone alert, including the 5-minute one.
    const wake=await recordCountdownAlerts(c,d.institution_id,t.id,fix,d.now);
    if(d.now.getTime()-Date.parse(fix.observedAt)<=30_000) await recordSpeedAlert(c,d.institution_id,t.id,fix.speedKmh);
    return { result, wake };
  }).then(async r=>{
    if(typeof r==="string")return r;
    // Position and the in-app alerts survived commit. Phone wake-ups are best effort and stay queued on failure.
    await wakeBusPhones(r.wake);
    return r.result;
  });
}
/**
 * The NEXUS Driver page itself reports the bus position from the phone's browser location, so a bus needs no separate
 * tracking app. Only the driver who unlocked the bound bus phone, on a live trip they are driving, can report. Each bus
 * phone gets its own internal telemetry binding (no credential leaves the server), with the same 16-a-minute limit.
 */
export function acceptDriverPhonePosition(phone:unknown,session:unknown,raw:unknown):Promise<Result>{
  if(!liveEnabled())return Promise.resolve("unauthorized");
  const parsed=observation.safeParse(raw);
  if(!parsed.success)return Promise.resolve("invalid-time");
  return transaction(async c=>{
    const b=await resolveDriverPhone(c,phone,session,true);
    if(!b)return "unauthorized";
    const {rows:[t]}=await c.query<BoundTrip & {now:Date}>(`SELECT t.id,t.vehicle_id,t.started_at,clock_timestamp() AS now FROM transport_trip t
      JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      WHERE t.institution_id=$1 AND t.vehicle_id=$2 AND t.driver_id=$3 AND t.mode='live' AND t.state='active' AND v.active
        AND EXISTS (${transportMemberSql("$3","'driver'")}) FOR UPDATE OF t`,[b.institution_id,b.vehicle_id,b.session_driver]);
    if(!t)return "no-trip";
    const clientId="nexus-driver-phone-"+b.id;
    let {rows:[d]}=await c.query<{id:string;rate_window:Date|null;rate_count:number}>(`SELECT id,rate_window,rate_count FROM transport_device
      WHERE institution_id=$1 AND client_id=$2 AND vehicle_id=$3 AND revoked_at IS NULL FOR UPDATE`,[b.institution_id,clientId,b.vehicle_id]);
    if(!d){
      ({rows:[d]}=await c.query<{id:string;rate_window:Date|null;rate_count:number}>(`INSERT INTO transport_device(institution_id,vehicle_id,display_name,client_id,credential_digest)
        VALUES($1,$2,'NEXUS Driver phone location',$3,$4) RETURNING id,rate_window,rate_count`,[b.institution_id,b.vehicle_id,clientId,digest(randomBytes(32).toString("base64url"))]));
    }
    const current=!!d.rate_window && t.now.getTime()-d.rate_window.getTime()<60_000;
    if(current && d.rate_count>=16)return "rate-limited";
    await c.query("UPDATE transport_device SET rate_window=$3,rate_count=$4 WHERE institution_id=$1 AND id=$2",
      [b.institution_id,d.id,current?d.rate_window:t.now,current?d.rate_count+1:1]);
    // A phone clock can be wrong, and a phone can hand back the fix it cached before the trip began. The page asks for a fix
    // every few seconds, so a time ahead of the server, before the trip started or older than the live window is timed on arrival.
    const claimed=Date.parse(parsed.data.observedAt);
    const skewed=claimed>t.now.getTime()+5_000||claimed<t.now.getTime()-liveIngestMs+10_000||claimed<t.started_at.getTime();
    const fix:Observation={...parsed.data,observedAt:skewed?t.now.toISOString():parsed.data.observedAt};
    if(fix.speedKmh===undefined){
      // Browsers often give no speed; derive it from the last accepted fix so parked detection and alerts still work.
      const {rows:[old]}=await c.query<{latitude:number;longitude:number;observed_at:Date}>(`SELECT p.latitude,p.longitude,p.observed_at
        FROM transport_latest_position l JOIN transport_position p ON (p.institution_id,p.id)=(l.institution_id,l.position_id)
        WHERE l.institution_id=$1 AND l.trip_id=$2`,[b.institution_id,t.id]);
      const seconds=old?(Date.parse(fix.observedAt)-old.observed_at.getTime())/1000:0;
      if(old && seconds>=2 && seconds<=120)
        fix.speedKmh=Math.min(500,distanceMeters(old.latitude,old.longitude,fix.lat,fix.lon)/seconds*3.6);
    }
    const result=await writePosition(c,b.institution_id,t,"live",d.id,fix,t.now);
    if(result!=="accepted")return result;
    await recordPickupAlerts(c,b.institution_id,t.id,fix,t.now);
    const wake=await recordCountdownAlerts(c,b.institution_id,t.id,fix,t.now);
    await recordSpeedAlert(c,b.institution_id,t.id,fix.speedKmh);
    return {result,wake};
  }).then(async r=>{
    if(typeof r==="string")return r;
    await wakeBusPhones(r.wake);
    return r.result;
  });
}
export function acceptStockOsmAnd(deviceIdentifier:string,raw:unknown) {
  if(!credential.safeParse(deviceIdentifier).success)return Promise.resolve("unauthorized" as const);
  return acceptOsmAnd(deviceIdentifier,"stock-"+digest(deviceIdentifier),raw);
}
export function publishFictionalTransportPosition(s:Scope,raw:unknown){
  const i=z.object({trip:z.uuid(),fix:observation}).parse(raw);
  if(process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED!=="true")throw new WorkflowError("Fictional transport simulation is turned off.");
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    const {rows:[t]}=await c.query<BoundTrip & {now:Date}>(`SELECT id,vehicle_id,started_at,clock_timestamp() AS now FROM transport_trip
       WHERE institution_id=$1 AND id=$2 AND mode='simulated' AND state='active' FOR UPDATE`,[s.institution,i.trip]);
    if(!t)return "no-trip" as const;
    const result=await writePosition(c,s.institution,t,"simulated",null,i.fix,t.now);
    if(result==="accepted") {
      await recordPickupAlerts(c,s.institution,t.id,i.fix,t.now);
      await recordCountdownAlerts(c,s.institution,t.id,i.fix,t.now);
      await audit(c,s,t.id,"transport.simulation_fix_accepted");
    }
    return result;
  });
}
export function purgeTransportHistory(s:Scope) {
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    const {rowCount}=await c.query("DELETE FROM transport_position WHERE institution_id=$1 AND observed_at < clock_timestamp()-interval '168 hours'",[s.institution]);
    const expiredBackup=await c.query("DELETE FROM transport_backup_fix WHERE institution_id=$1 AND sampled_at < statement_timestamp()-interval '30 seconds'",[s.institution]);
    await audit(c,s,s.institution,"transport.position_retention_applied");
    return (rowCount??0)+(expiredBackup.rowCount??0);
  });
}

export type OfficeTrack={id:string;route_id:string;code:string;route:string;departure:Date;
  stops:{id:string;label:string;lat:number|null;lon:number|null;offset:number}[];
  positions:{lat:number;lon:number;observedAt:string;receivedAt:string}[]};
/**
 * Transport office: started trips of the last `days` service days (positions are kept seven days) with their route stops and
 * accepted (not quarantined) positions in time order, for measuring how estimates compared with what happened.
 */
export async function officeTrackHistory(s:Scope,days:number,route?:string){
  if(s.role!=="transport"||!Number.isInteger(days)||days<1||days>7||(route!==undefined&&!z.uuid().safeParse(route).success))return [];
  return (await db.query<OfficeTrack>(`
    SELECT t.id,t.route_id,r.code,r.label AS route,t.scheduled_departure_at AS departure,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',x.stop_id,'label',x.label,'lat',x.lat,'lon',x.lon,'offset',x.arrival_offset_min) ORDER BY x.stop_order)
        FROM transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision)=(t.institution_id,t.route_id,t.revision)),'[]') AS stops,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('lat',p.latitude,'lon',p.longitude,'observedAt',p.observed_at,'receivedAt',p.received_at) ORDER BY p.observed_at)
        FROM (SELECT * FROM transport_position q WHERE (q.institution_id,q.trip_id)=(t.institution_id,t.id) AND NOT q.quarantined
          ORDER BY q.observed_at LIMIT 400) p),'[]') AS positions
    FROM transport_trip t JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    WHERE t.institution_id=$1 AND t.state IN ('active','completed') AND t.started_at IS NOT NULL
      AND t.service_on BETWEEN (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date-$3::int AND (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
      AND ($4::uuid IS NULL OR t.route_id=$4::uuid) AND EXISTS (${transportMemberSql("$2","'transport'")})
    ORDER BY t.service_on DESC,t.scheduled_departure_at DESC,t.id LIMIT 40`,[s.institution,s.account,days,route??null])).rows;
}
