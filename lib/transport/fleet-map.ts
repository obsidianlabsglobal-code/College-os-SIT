import {db} from "../db";
import type {Scope} from "../scope";
import {transportMemberSql} from "./catalog";

// Design Bible row 132: one schematic of every published route for the principal and the transport office. Stop
// coordinates are scaled into anonymous drawing units on the server; no latitude or longitude leaves this file.
// Bus dots (the last accepted position of each active trip) go to the transport office only, as today: the principal
// sees routes, stops and counts, never a bus position.

export const fleetWidth=360,fleetHeight=240;
const margin=24;
type Coordinate={lat:number;lon:number};
export type FleetRoute={id:string;code:string;label:string;direction:string;active:number;stops:{label:string;x:number;y:number}[]};
export type FleetBus={key:string;route_id:string;route:string;vehicle:string;mode:"live"|"simulated";signal:"receiving"|"stale";received:Date;x:number;y:number;outside:boolean};
export type FleetMap={routes:FleetRoute[];buses:FleetBus[]|null;waiting:number};

/** One north-up frame for many points: x by longitude (narrowed by latitude), y by latitude. Returns null for no points. */
export function fleetProjection(points:readonly Coordinate[]){
  const valid=points.filter(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lon));
  if(!valid.length)return null;
  const lon0=valid[0].lon,widthFactor=Math.max(.01,Math.cos(valid[0].lat*Math.PI/180));
  const fx=(p:Coordinate)=>(((p.lon-lon0+540)%360)-180)*widthFactor, fy=(p:Coordinate)=>-p.lat;
  const xs=valid.map(fx),ys=valid.map(fy);
  const loX=Math.min(...xs),hiX=Math.max(...xs),loY=Math.min(...ys),hiY=Math.max(...ys);
  const zoom=Math.min((fleetWidth-2*margin)/Math.max(hiX-loX,1e-7),(fleetHeight-2*margin)/Math.max(hiY-loY,1e-7));
  return (p:Coordinate)=>{
    const x=fleetWidth/2+(fx(p)-(hiX+loX)/2)*zoom,y=fleetHeight/2+(fy(p)-(hiY+loY)/2)*zoom;
    const outside=x<4||x>fleetWidth-4||y<4||y>fleetHeight-4;
    return {x:Math.round(Math.min(fleetWidth-4,Math.max(4,x))),y:Math.round(Math.min(fleetHeight-4,Math.max(4,y))),outside};
  };
}

/** Same access as the transport command centre: an active principal or transport-office membership. Read only. */
export async function fleetMap(s:Scope):Promise<FleetMap|null>{
  if(s.role!=="transport"&&s.role!=="principal")return null;
  const live=process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true";
  const args=[s.institution,s.account,s.role,live];
  const access=`EXISTS (${transportMemberSql("$2","$3")})`;
  const modeScope="($4::boolean OR t.mode='simulated')";
  const {rows:routes}=await db.query<Omit<FleetRoute,"stops">&{stops:(Coordinate&{label:string})[]}>(`
    SELECT r.id,r.code,r.label,r.direction,
      (SELECT count(*)::int FROM transport_trip t WHERE (t.institution_id,t.route_id)=(r.institution_id,r.id) AND t.state='active' AND ${modeScope}) AS active,
      (SELECT jsonb_agg(jsonb_build_object('label',x.label,'lat',x.lat,'lon',x.lon) ORDER BY x.stop_order) FROM transport_route_stop x
        WHERE (x.institution_id,x.route_id,x.revision)=(r.institution_id,r.id,r.published_revision) AND x.lat IS NOT NULL) AS stops
    FROM transport_route r WHERE r.institution_id=$1 AND r.active AND r.published_revision IS NOT NULL AND ${access}
    ORDER BY r.code,r.direction,r.id LIMIT 40`,args);
  // Stops still waiting for a position are not drawn. A route needs two placed stops to draw its line.
  const drawn=routes.filter(r=>(r.stops?.length??0)>=2);
  const {rows}=s.role!=="transport"?{rows:[]}:await db.query<{key:string;route_id:string;route:string;vehicle:string;mode:"live"|"simulated";lat:number|null;lon:number|null;received:Date|null;stale:boolean}>(`
    SELECT t.id AS key,t.route_id,r.label AS route,v.label AS vehicle,t.mode,p.latitude AS lat,p.longitude AS lon,p.received_at AS received,
      COALESCE(least(p.received_at,p.observed_at)<clock_timestamp()-interval '90 seconds',false) AS stale
    FROM transport_trip t JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    LEFT JOIN transport_latest_position l ON (l.institution_id,l.trip_id)=(t.institution_id,t.id)
    LEFT JOIN transport_position p ON (p.institution_id,p.id)=(l.institution_id,l.position_id)
      AND NOT p.quarantined AND p.source=t.mode AND p.received_at>=clock_timestamp()-interval '7 days'
    WHERE t.institution_id=$1 AND t.state='active' AND ${access} AND ${modeScope} ORDER BY t.mode,v.label LIMIT 60`,args);
  // With no route drawable yet (stops not placed), the buses alone set the frame, so a running bus is still drawn.
  const stopPoints=drawn.flatMap(r=>r.stops);
  const project=fleetProjection(stopPoints.length?stopPoints:rows.flatMap(b=>b.lat===null||b.lon===null||!b.received?[]:[{lat:Number(b.lat),lon:Number(b.lon)}]));
  if(!project)return null;
  const out:FleetRoute[]=drawn.map(r=>({id:r.id,code:r.code,label:r.label,direction:r.direction,active:r.active,
    stops:r.stops.map(t=>{const p=project(t);return {label:t.label,x:p.x,y:p.y};})}));
  if(s.role!=="transport")return {routes:out,buses:null,waiting:0};
  const buses:FleetBus[]=[];
  let waiting=0;
  for(const b of rows){
    if(b.lat===null||b.lon===null||!b.received){waiting++;continue;}
    const p=project({lat:Number(b.lat),lon:Number(b.lon)});
    buses.push({key:b.key,route_id:b.route_id,route:b.route,vehicle:b.vehicle,mode:b.mode,signal:b.stale?"stale":"receiving",received:b.received,...p});
  }
  return {routes:out,buses,waiting};
}
