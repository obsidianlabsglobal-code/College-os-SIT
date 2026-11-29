import {accountInActiveDepartmentSql} from "../active-departments";
import {db} from "../db";
import type {Scope} from "../scope";
import {transportMemberSql} from "./catalog";
import {mapHeight,mapWidth} from "./map-layout";

type Coordinate={lat:number;lon:number};
export type StopGeometry={revision:number;ids:string[];points:[number,number][]};
const margin=22;

/** Scale north-up route geometry into anonymous pixel coordinates. No absolute origin or raw coordinates are returned. */
export function projectRouteGeometry(stops:Coordinate[]):[number,number][]{
  if(stops.length<2||stops.some(s=>!Number.isFinite(s.lat)||!Number.isFinite(s.lon)))return [];
  const around=stops[0].lon;
  const widthFactor=Math.max(.01,Math.cos(stops[0].lat*Math.PI/180));
  const xs=stops.map(s=>(((s.lon-around+540)%360)-180)*widthFactor);
  const ys=stops.map(s=>-s.lat);
  const loX=Math.min(...xs),hiX=Math.max(...xs),loY=Math.min(...ys),hiY=Math.max(...ys);
  const zoom=Math.min((mapWidth-2*margin)/Math.max(hiX-loX,1e-7),(mapHeight-2*margin)/Math.max(hiY-loY,1e-7));
  return stops.map((_,i)=>[Math.round(mapWidth/2+(xs[i]-(hiX+loX)/2)*zoom),Math.round(mapHeight/2+(ys[i]-(hiY+loY)/2)*zoom)]);
}

/** Same active-membership and published-route policy as the route list. No location or telemetry rows are queried. */
export async function transportStoredGeometry(s:Scope,routes:string[]){
  if(!routes.length||!["student","transport"].includes(s.role))return new Map<string,StopGeometry>();
  const {rows}=await db.query<{id:string;revision:number;stops:(Coordinate&{id:string})[]}>(`
    SELECT r.id,r.published_revision AS revision,
      jsonb_agg(jsonb_build_object('id',t.stop_id,'lat',t.lat,'lon',t.lon) ORDER BY t.stop_order) AS stops
    FROM transport_route r JOIN transport_route_stop t
      ON (t.institution_id,t.route_id,t.revision)=(r.institution_id,r.id,r.published_revision)
    WHERE r.institution_id=$1 AND r.active AND r.id=ANY($4::uuid[])
      AND EXISTS (${transportMemberSql("$2","$3")})
      AND ($3='transport' OR ($3='student' AND ${accountInActiveDepartmentSql("$2")}))
    GROUP BY r.id,r.published_revision`,[s.institution,s.account,s.role,routes.slice(0,100)]);
  return new Map<string,StopGeometry>(rows.map(r=>[r.id,{revision:r.revision,ids:r.stops.map(t=>t.id),points:projectRouteGeometry(r.stops)}]));
}
