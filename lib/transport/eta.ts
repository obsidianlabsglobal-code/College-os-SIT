import {distanceMeters} from "./osmand";

/** A route stop. lat and lon are both null while the stop waits for its position (db/999_zzzzzzzzzzz_bus_trips.sql);
 * `arrival` is the recorded arrival at this stop on this trip (transport_stop_event), when the caller read it. */
export type RoutePoint={id:string;label:string;lat:number|null;lon:number|null;offset:number;arrival?:string|null};
type Placed=RoutePoint&{lat:number;lon:number};
type Fix={lat:number;lon:number;observedAt:string;receivedAt:string};
type EtaInput={departure:string;stops:RoutePoint[];pickup:string;fix:Fix|null;now:Date};
/** A stop with a usable position. Stops still waiting for one are skipped by every position calculation. */
export const isPlaced=<T extends {lat:number|null;lon:number|null}>(s:T):s is T&{lat:number;lon:number}=>
  s.lat!==null&&s.lon!==null&&Number.isFinite(s.lat)&&Number.isFinite(s.lon);
/**
 * Where a fix lies along the route, measured on the placed stops only. `from` and `to` are the indexes (in `stops`) of the
 * two placed stops around the fix; any stops between them have no position. `segment` is kept as `from` for callers.
 */
export function routeProjection(stops:readonly RoutePoint[],fix:{lat:number;lon:number}) {
  const placed=stops.flatMap((s,index)=>isPlaced(s)?[{s:s as Placed,index}]:[]);
  const candidates:{segment:number;distance:number}[]=[];
  let best:{segment:number;from:number;to:number;fraction:number;distance:number;offset:number;toNext:number}|null=null;
  for(let j=0;j+1<placed.length;j++){
    const a=placed[j].s,b=placed[j+1].s,sx=Math.cos(a.lat*Math.PI/180);
    const x=(b.lon-a.lon)*sx,y=b.lat-a.lat,dx=(fix.lon-a.lon)*sx,dy=fix.lat-a.lat;
    const f=Math.min(1,Math.max(0,(dx*x+dy*y)/Math.max(1e-14,x*x+y*y)));
    const lat=a.lat+(b.lat-a.lat)*f,lon=a.lon+(b.lon-a.lon)*f;
    const dist=distanceMeters(fix.lat,fix.lon,lat,lon);
    const p={segment:placed[j].index,from:placed[j].index,to:placed[j+1].index,fraction:f,distance:dist,offset:a.offset+(b.offset-a.offset)*f,toNext:distanceMeters(lat,lon,b.lat,b.lon)};
    candidates.push({segment:j,distance:dist});
    if(!best || p.distance<best.distance)best=p;
  }
  if (!best || best.distance>300) return null;
  // Without an earlier route-progress observation, identical nearby loop legs are ambiguous.
  const nearest=best, at=placed.findIndex(x=>x.index===nearest.from);
  if(candidates.some(p=>Math.abs(p.segment-at)>1 && p.distance<=nearest.distance+12)) return null;
  return best;
}
/**
 * Scheduled, expected and passed times for each stop of a running trip. Progress comes from the bus position projected on
 * the placed stops, and from recorded arrivals (a driver's "Reached stop" or the office), so a route whose stops have no
 * position yet still moves along: a stop is passed once it, or a later stop, has an arrival, and later stops are expected
 * with the lateness of the newest arrival when there is no usable position.
 */
export function computeTransportEta(i:EtaInput){
  const departure=Date.parse(i.departure), observed=i.fix ? Date.parse(i.fix.observedAt):0, received=i.fix ? Date.parse(i.fix.receivedAt):0;
  const n=i.now.getTime();
  const age=i.fix?Math.max(0,n-observed,n-received):Infinity;
  const state=!i.fix || age>90_000 ? "no-signal" : age>30_000 ? "recent" : "fresh";
  const p=i.fix && state!=="no-signal"?routeProjection(i.stops,i.fix):null;
  const reached=i.stops.reduce((last,s,index)=>s.arrival?index:last,-1);
  const arrivalLate=reached>=0?Date.parse(i.stops[reached].arrival!)-(departure+i.stops[reached].offset*60_000):null;
  const delayMs=p ? observed-departure-p.offset*60_000 : arrivalLate!==null&&Number.isFinite(arrivalLate) ? arrivalLate : null;
  const projected=(index:number,s:RoutePoint)=>!!p && (index<p.from || (index===p.from && p.fraction>0.03) || (index>p.from && index<p.to && s.offset<p.offset));
  const timeline=i.stops.map((s,index)=>{
    const scheduled=departure+s.offset*60_000;
    const passed=index<=reached || projected(index,s);
    const expected=!passed && delayMs!==null ? Math.max(n,scheduled+delayMs):null;
    return {...s,pickup:s.id===i.pickup,passed,scheduled:new Date(scheduled).toISOString(),
      expected:expected===null?null:new Date(expected).toISOString(),
      delay:expected===null?null:Math.round((expected-scheduled)/60_000)};
  });
  const nextIndex=p||reached>=0?timeline.findIndex((t,index)=>index>Math.max(p?.from??-1,reached)&&!t.passed):-1;
  const upcoming=nextIndex>=0?i.stops[nextIndex]:undefined;
  const pickup=timeline.find(t=>t.pickup);
  const toPickup=pickup?.expected?Math.ceil((Date.parse(pickup.expected)-n)/60_000):null;
  // The bus is drawn wherever its last fresh or recent position is, even off the placed stops or with none placed.
  return {timeline,state,observedAt:i.fix?.observedAt??null,position:i.fix && state!=="no-signal"?{lat:i.fix.lat,lon:i.fix.lon}:null,
    next:upcoming ? {name:upcoming.label,km:p && nextIndex===p.to ? Math.round(p.toNext/100)/10 : null} : null,
    closeToPickup:state==="fresh" && !!p && !pickup?.passed && toPickup!==null && toPickup>0 && toPickup<=5};
}
export type TransportEta=ReturnType<typeof computeTransportEta>;
/** Pickup estimate as it stood at each stored bus position of this trip (oldest first), one row per move of a minute or more.
 * Rebuilt from positions the trip already keeps, so the history survives a page reload without storing anything new. */
export function pickupEtaHistory(i:Omit<EtaInput,"fix"|"now">,fixes:readonly Fix[],limit=12){
  const out:{at:string;expected:string}[]=[];
  for(const fix of [...fixes].sort((a,b)=>Date.parse(a.observedAt)-Date.parse(b.observedAt))){
    const at=new Date(Math.max(Date.parse(fix.observedAt),Date.parse(fix.receivedAt)));
    const pickup=computeTransportEta({...i,fix,now:at}).timeline.find(t=>t.pickup);
    if(!pickup?.expected||pickup.passed)continue;
    const last=out.at(-1);
    if(last&&Math.abs(Date.parse(last.expected)-Date.parse(pickup.expected))<60_000)continue;
    out.push({at:at.toISOString(),expected:pickup.expected});
  }
  return out.slice(-limit);
}
