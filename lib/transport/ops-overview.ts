import type {Scope} from "../scope";
import {officeDisruptions} from "./disruptions";
import {busSosDesk} from "./sos";
import {transportLostItems} from "./lost-items";
import {officeTransportPasses} from "./passes";
import {officeFleetTable,type FleetRow} from "./campus-ops";
import {fleetGps,type FleetGps} from "./gps-check";
import {transportLabel} from "./display-labels";

// Transport office overview (Design Bible p25, rows 233, 235, 236). Read-only: every figure comes from the existing office
// queries, so who can see what stays exactly as on the rest of the transport page. Nothing here writes or reads positions.

export type TriageLevel="now"|"today"|"later";
export type TriageItem={key:string;kind:"sos"|"disruption"|"lost";level:TriageLevel;title:string;detail:string;at:string;href:string};
type Events=Awaited<ReturnType<typeof officeDisruptions>>["events"];
type Sos=Awaited<ReturnType<typeof busSosDesk>>;
type Lost=Awaited<ReturnType<typeof transportLostItems>>;
const order:Record<TriageLevel,number>={now:0,today:1,later:2};
const lostWords={bag:"bag",electronics:"electronics",clothing:"clothing",documents:"documents",other:"item"} as const;

/** One queue by urgency: rider SOS from the last 24 hours, open bus disruptions and lost-item reports still waiting.
 * Act now = SOS in the last 2 hours, an injury, or a promised rider update that is overdue. No rider names are carried. */
export function rankTriage(events:Events,sos:Sos,lost:Lost,now:number):TriageItem[]{
  const items:TriageItem[]=[];
  for(const s of sos){
    const age=now-new Date(s.signal).getTime();
    if(age>24*3_600_000)continue;
    items.push({key:"sos:"+s.id,kind:"sos",level:age<=2*3_600_000?"now":"today",
      title:`${s.mode==="simulated"?"Fictional SOS":"SOS"} · ${s.vehicle}`,
      detail:`A rider on this bus asked for help${s.repeats>1?` (${s.repeats} signals)`:""}`,at:new Date(s.signal).toISOString(),href:"#bus-sos-desk"});
  }
  for(const e of events){
    if(e.state!=="open")continue;
    const urgent=e.kind==="accident_injury"||e.overdue;
    items.push({key:"disruption:"+e.id,kind:"disruption",level:urgent?"now":"today",title:`${transportLabel(e.kind)} · ${e.vehicle}`,
      detail:`Near ${e.location}${e.overdue?" · promised rider update is overdue":""}`,at:new Date(now-e.age*60_000).toISOString(),href:"#disruptions"});
  }
  const trips=new Map(lost.trips.map(t=>[t.id,t]));
  for(const i of lost.items){
    if(i.kind!=="lost"||i.closed)continue;
    const match=lost.items.some(x=>x.kind==="found"&&!x.closed&&x.category===i.category&&x.trip===i.trip);
    const trip=trips.get(i.trip);
    items.push({key:"lost:"+i.id,kind:"lost",level:match?"today":"later",title:`Lost ${lostWords[i.category]}${trip?` · ${trip.label}`:""}`,
      detail:match?"A found item on the same trip may match":"Waiting for a found item",at:trip?`${trip.day}T00:00:00+05:30`:"",href:"#:~:text=Bus%20lost%20and%20found"});
  }
  return items.sort((a,b)=>order[a.level]-order[b.level]||b.at.localeCompare(a.at));
}

export async function officeTriage(s:Scope){
  if(s.role!=="transport")return [];
  const [disruptions,sos,lost]=await Promise.all([officeDisruptions(s),busSosDesk(s),transportLostItems(s)]);
  return rankTriage(disruptions.events,sos,lost,Date.now());
}

export type VehicleState="retired"|"repair"|"on-trip"|"ready";
export type VehicleStatusRow={id:string;label:string;state:VehicleState;gps:FleetGps["status"]|null;last_ping:Date|null;open_repairs:number;upcoming:number;seats:number|null;permitted:number|null};
/** Each bus in one state: retired, waiting on a repair, out on a live trip, or ready. The GPS word comes from the fleet GPS check. */
export function vehicleStatus(fleet:FleetRow[],gps:FleetGps[]):VehicleStatusRow[]{
  const signal=new Map(gps.map(g=>[g.id,g]));
  return fleet.map(v=>{
    const g=signal.get(v.id)??null;
    return {id:v.id,label:v.label,state:!v.active?"retired":v.open_repairs>0?"repair":g?.on_trip?"on-trip":"ready",gps:g?.status??null,
      last_ping:g?.last_ping??null,open_repairs:v.open_repairs,upcoming:v.upcoming,seats:v.seats,permitted:v.permitted};
  });
}
export async function officeVehicleStatus(s:Scope){
  if(s.role!=="transport")return [];
  const [fleet,gps]=await Promise.all([officeFleetTable(s),fleetGps(s)]);
  return vehicleStatus(fleet,gps);
}

export type PassRegister={riders:number;valid:number;pending:number;expiring:number;expired:number;revoked:number;route_changed:number;without:number;
  routes:{route:string;riders:number;covered:number}[]};
type Passes=Awaited<ReturnType<typeof officeTransportPasses>>;
/** Pass register totals: riders with a chosen route, how many hold a valid or upcoming pass, and passes ending within 14 days. */
export function passRegister({eligible,passes}:Passes,today:string):PassRegister{
  const soon=new Date(Date.parse(today+"T00:00:00Z")+14*86_400_000).toISOString().slice(0,10);
  const covered=new Set(passes.filter(p=>p.status==="valid"||p.status==="pending").map(p=>p.student));
  const count=(status:string)=>passes.filter(p=>p.status===status).length;
  const routes=new Map<string,{route:string;riders:number;covered:number}>();
  for(const r of eligible){
    const row=routes.get(r.route)??{route:r.route,riders:0,covered:0};
    row.riders++;if(covered.has(r.id))row.covered++;routes.set(r.route,row);
  }
  return {riders:eligible.length,valid:count("valid"),pending:count("pending"),expiring:passes.filter(p=>p.status==="valid"&&p.ends<=soon).length,
    expired:count("expired"),revoked:count("revoked"),route_changed:count("route_changed"),without:eligible.filter(r=>!covered.has(r.id)).length,
    routes:[...routes.values()].sort((a,b)=>a.route.localeCompare(b.route))};
}
export async function officePassRegister(s:Scope,today:string){
  if(s.role!=="transport")return null;
  return passRegister(await officeTransportPasses(s),today);
}

/** The server's clock when the page is drawn, for "last position N min ago" (server components may not read the clock directly). */
export function officeClock(){return Date.now();}
