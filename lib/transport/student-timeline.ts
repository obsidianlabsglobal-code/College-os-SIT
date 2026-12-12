import {db} from "../db";
import type {Scope} from "../scope";
import {accountInActiveDepartmentSql} from "../active-departments";
import {transportMemberSql} from "./catalog";
import {expiredDisruptionCopy} from "./expired-notice";
import {riderReplacements} from "./incident-responses";
import {computeTransportEta,pickupEtaHistory,type RoutePoint} from "./eta";
export async function studentTimeline(s:Scope){
  if(s.role!=="student")return null;
  const allowLive=process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true";
  const args=[s.institution,s.account,allowLive,process.env.NEXUS_TRANSPORT_RIDER_BACKUP_ENABLED==="true"];
  const {rows:[row]}=await db.query<{
    id:string;route:string;vehicle:string;mode:"live"|"simulated";departure:Date;service_day:string;direction:"inbound"|"outbound";pickup:string;
    stops:(RoutePoint & {arrival:string|null;departure:string|null})[]; notice:{id:string;kind:"breakdown"|"delayed";body:string;locale:"kn"|"en";expired:boolean;expiresAt:string|null}|null; alerted_at:Date|null; seats:number|null; permitted_capacity:number|null; boarded:number; boarded_at:Date|null; occupancy:{count:number;at:string;corrected:boolean}|null; backup:{lat:number;lon:number;observedAt:string;receivedAt:string}|null; fix:{lat:number;lon:number;observedAt:string;receivedAt:string}|null;
    history:{lat:number;lon:number;observedAt:string;receivedAt:string}[];
  }>(`SELECT t.id,r.label AS route,v.label AS vehicle,t.mode,t.scheduled_departure_at AS departure,p.stop_id AS pickup,t.seats_at_start AS seats,
    to_char(t.service_on,'YYYY-MM-DD') AS service_day,r.direction,v.permitted_capacity,
    (SELECT jsonb_build_object('count',o.rider_count,'at',o.observed_at,'corrected',o.supersedes IS NOT NULL)
      FROM transport_occupancy o WHERE (o.institution_id,o.trip_id)=(t.institution_id,t.id)
      ORDER BY o.recorded_at DESC,o.id DESC LIMIT 1) AS occupancy,
    (SELECT max(b.boarded_at) FROM transport_boarding b WHERE (b.institution_id,b.trip_id)=(t.institution_id,t.id)) AS boarded_at,
    (SELECT count(*)::int FROM transport_boarding b WHERE (b.institution_id,b.trip_id)=(t.institution_id,t.id)) AS boarded,
    (SELECT jsonb_build_object('id',d.id,'kind',CASE WHEN d.kind IN ('breakdown','puncture') THEN 'breakdown' ELSE 'delayed' END,
       'locale',receipt.locale,'expiresAt',n.expires_at,'expired',COALESCE(n.expires_at<=clock_timestamp(),false),'body',CASE WHEN receipt.audience='aboard'
         THEN CASE WHEN receipt.locale='kn' THEN n.aboard_kn ELSE n.aboard_en END
         ELSE CASE WHEN receipt.locale='kn' THEN n.body_kn ELSE n.body_en END END)
      FROM transport_disruption d JOIN transport_disruption_receipt receipt ON
        (receipt.institution_id,receipt.disruption_id,receipt.notice_sequence)=(d.institution_id,d.id,d.latest_sequence)
      JOIN transport_disruption_notice n ON
        (n.institution_id,n.disruption_id,n.sequence)=(receipt.institution_id,receipt.disruption_id,receipt.notice_sequence)
      WHERE (d.institution_id,d.trip_id)=(t.institution_id,t.id) AND d.state='open' AND receipt.student_id=p.student_id
      ORDER BY (d.kind IN ('breakdown','puncture')) DESC,n.published_at DESC,d.id LIMIT 1) AS notice,
    (SELECT n.alerted_at FROM transport_pickup_alert n
      JOIN transport_rider_preference pref ON (pref.institution_id,pref.student_id)=(n.institution_id,n.student_id)
      WHERE (n.institution_id,n.trip_id,n.student_id)=(p.institution_id,p.trip_id,p.student_id) AND pref.arrival_reminders) AS alerted_at,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',rs.stop_id,'label',rs.label,'lat',rs.lat,'lon',rs.lon,'offset',rs.arrival_offset_min,'arrival',arr.recorded_at,'departure',dep.recorded_at) ORDER BY rs.stop_order)
      FROM transport_route_stop rs
      LEFT JOIN transport_stop_event arr ON (arr.institution_id,arr.trip_id,arr.stop_id,arr.event_kind)=(t.institution_id,t.id,rs.stop_id,'arrival')
      LEFT JOIN transport_stop_event dep ON (dep.institution_id,dep.trip_id,dep.stop_id,dep.event_kind)=(t.institution_id,t.id,rs.stop_id,'departure')
      WHERE (rs.institution_id,rs.route_id,rs.revision)=(t.institution_id,t.route_id,t.revision)),'[]') AS stops,
    (SELECT jsonb_build_object('lat',x.latitude,'lon',x.longitude,'observedAt',x.observed_at,'receivedAt',x.received_at)
      FROM transport_latest_position l JOIN transport_position x ON (x.institution_id,x.id)=(l.institution_id,l.position_id)
      WHERE (l.institution_id,l.trip_id)=(t.institution_id,t.id)
        AND (x.trip_id,x.vehicle_id)=(t.id,t.vehicle_id) AND x.source=t.mode AND NOT x.quarantined
        AND x.observed_at>=t.started_at AND x.observed_at>clock_timestamp()-interval '168 hours') AS fix,
    COALESCE((SELECT jsonb_agg(h ORDER BY h->>'observedAt') FROM (
      SELECT DISTINCT ON (date_trunc('minute',x.observed_at))
        jsonb_build_object('lat',x.latitude,'lon',x.longitude,'observedAt',x.observed_at,'receivedAt',x.received_at) AS h
      FROM transport_position x
      WHERE (x.institution_id,x.trip_id,x.vehicle_id)=(t.institution_id,t.id,t.vehicle_id) AND x.source=t.mode AND NOT x.quarantined
        AND x.observed_at>=t.started_at AND x.observed_at>clock_timestamp()-interval '6 hours'
      ORDER BY date_trunc('minute',x.observed_at),x.observed_at DESC) minute_fix),'[]') AS history,
    (SELECT jsonb_build_object('lat',round(b.latitude::numeric,3),'lon',round(b.longitude::numeric,3),'observedAt',b.sampled_at,'receivedAt',b.sampled_at)
      FROM transport_backup_fix b JOIN transport_backup_consent c ON (c.institution_id,c.trip_id,c.student_id)=(b.institution_id,b.trip_id,b.student_id)
      WHERE $4::boolean AND b.institution_id=t.institution_id AND b.trip_id=t.id AND b.sampled_at>=clock_timestamp()-interval '30 seconds'
        AND c.revoked_at IS NULL AND EXISTS (${transportMemberSql("b.student_id","'student'")}) AND ${accountInActiveDepartmentSql("b.student_id")}
      ORDER BY b.sampled_at DESC LIMIT 1) AS backup
    FROM transport_trip t JOIN transport_trip_rider p ON (p.institution_id,p.trip_id)=(t.institution_id,t.id)
    JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    WHERE t.institution_id=$1 AND t.state='active' AND p.student_id=$2 AND p.released_at IS NULL
      AND EXISTS (${transportMemberSql("$2","'student'")}) AND ${accountInActiveDepartmentSql("$2")} AND (t.mode='simulated' OR $3::boolean)`,args);
  if(!row)return null;
  const context={departure:row.departure.toISOString(),stops:row.stops,pickup:row.pickup,now:new Date()};
  const main=computeTransportEta({...context,fix:row.fix});
  const usedBackup=Boolean(main.state==="no-signal"&&row.backup);
  // Estimates the trip's own stored positions produced so far; never from rider backup fixes.
  const etaHistory=pickupEtaHistory(context,row.history);
  const projection=usedBackup
    // A single rider fix can inform coarse progress, not a coordinate, timestamp,
    // distance or precise ETA in the shared response.
    ? {...main,observedAt:null,timeline:computeTransportEta({...context,fix:row.backup}).timeline.map((stop,i)=>({
        ...main.timeline[i],passed:stop.passed,
      }))}
    : main;
  const replacement=row.notice?.kind==="breakdown"&&!row.notice.expired
    ? (await riderReplacements(s)).find(r=>r.incident===row.notice?.id)??null : null;
  const timeline=projection.timeline.map((stop,i)=>{
    const {arrival,departure}=row.stops[i];
    return {...stop,arrival,departure,passed:stop.passed||Boolean(departure),
      expected:arrival?null:stop.expected,delay:arrival?null:stop.delay};
  });
  return {trip:row.id,route:row.route,vehicle:row.vehicle,mode:row.mode,alertedAt:row.alerted_at?.toISOString()??null,
    serviceDay:row.service_day,direction:row.direction,seats:row.seats,capacity:row.permitted_capacity,occupancy:row.occupancy,boarded:row.boarded,boardedAt:row.boarded_at?.toISOString()??null,usedBackup,disruption:row.notice?.kind??null, notice:row.notice?{body:row.notice.expired?expiredDisruptionCopy(row.notice.locale):row.notice.body,locale:row.notice.locale,expiresAt:row.notice.expiresAt}:null,
    replacement:replacement?{vehicle:replacement.vehicle,stop:replacement.stop,expected:replacement.expected,simulated:replacement.mode==="simulated"}:null,estimatedAt:context.now.toISOString(),etaHistory,...projection,timeline,closeToPickup:projection.closeToPickup&&!timeline.some(stop=>stop.pickup&&stop.arrival)};
}
export type StudentTimeline=NonNullable<Awaited<ReturnType<typeof studentTimeline>>>;
