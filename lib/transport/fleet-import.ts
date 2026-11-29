import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { Scope } from "../scope";
import { audit, WorkflowError } from "../assignments";
import { transaction } from "../db";
import { holdTransportMember } from "./catalog";

export const fleetHeader = "bus,seats,capacity,route_code,route_name,direction,service_date,driver_email,stop_name,latitude,longitude,scheduled_time";
const label = (max:number) => z.string().trim().min(1).max(max).regex(/^[^\x00-\x1f\x7f]+$/u);
const numeric = (min:number,max:number,integer=false) => z.string().regex(integer?/^\d+$/:/^-?\d+(\.\d{1,6})?$/)
  .transform(Number).pipe(z.number().min(min).max(max));
const fields = z.tuple([label(80),numeric(1,250,true),numeric(1,300,true),label(30),label(120),z.enum(["inbound","outbound"]),
  z.iso.date(),z.email().max(254),label(120),numeric(-90,90),numeric(-180,180),z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)]);
const fail = (message:string):never => { throw new WorkflowError(message); };
const minutes = (time:string) => Number(time.slice(0,2))*60+Number(time.slice(3));
const maxBytes = 64_000;

function records(csv:string) {
  const rows:string[][]=[];
  let row:string[]=[], field="", quoted=false, closed=false;
  for (const ch of csv.replace(/^\uFEFF/,"").replace(/\r\n/g,"\n")+"\n") {
    if(quoted){ if(ch==='"'){quoted=false;closed=true;} else field+=ch;continue; }
    if(closed && ch==='"'){field+='"';quoted=true;closed=false;continue;}
    if(ch===","||ch==="\n"){
      row.push(field.trim());field="";closed=false;
      if(ch==="\n"){if(row.length>1||row[0])rows.push(row);row=[];}
    }else if(ch==='"'&&!field&&!closed){quoted=true;}
    else if(closed||ch==='"')fail("Invalid CSV quoting. Put quotation marks around a field, and double any literal quotation mark.");
    else field+=ch;
  }
  if(quoted)fail("A quoted CSV field was not closed.");
  return rows;
}
type Stop={ name:string; lat:number; lon:number; time:string };
type Line={ bus:string; seats:number; capacity:number; code:string; name:string; direction:"inbound"|"outbound"; date:string; email:string; stops:Stop[] };
export function parseFleet(csv:string) {
  if(Buffer.byteLength(csv)>maxBytes)fail("CSV is too large (64 KB maximum).");
  const [header,...data]=records(csv);
  if(header?.join(",")!==fleetHeader||!data.length||data.length>700)fail("Use the supplied CSV header and between 2 and 700 stop rows.");
  const lines=new Map<string,Line>();
  const buses=new Map<string,{seats:number;capacity:number;email:string}>();
  const planDate=data[0][6];
  for(const [i,cells] of data.entries()){
    const parsed=fields.safeParse(cells);
    if(!parsed.success) return fail(`Stop row ${i+1}: check the 12 columns, capacities, date, driver email, coordinates and 24-hour time.`);
    const [bus,seats,capacity,code,name,direction,date,emailRaw,stop,lat,lon,time]=parsed.data;
    const email=emailRaw.toLowerCase();
    if(date!==planDate)fail("Use one service date per setup file. Future trips can be created in Transport.");
    if(capacity<seats)fail(`Stop row ${i+1}: permitted capacity cannot be lower than seats.`);
    const b=buses.get(bus);
    if(b&&(b.seats!==seats||b.capacity!==capacity||b.email!==email))fail(`Stop row ${i+1}: the same bus must have identical capacity and driver.`);
    buses.set(bus,{seats,capacity,email});
    const key=JSON.stringify([code,direction]);
    let line=lines.get(key);
    if(!line){line={bus,seats,capacity,code,name,direction,date,email,stops:[]}; lines.set(key,line);}
    if(line.bus!==bus||line.name!==name)fail(`Stop row ${i+1}: route code and direction must have one bus and route name.`);
    if(line.stops.some(s=>s.name.toLowerCase()===stop.toLowerCase()))fail(`Stop row ${i+1}: duplicate stop name on this route.`);
    if(line.stops.length>=100 || (line.stops.length&&minutes(line.stops.at(-1)!.time)>=minutes(time)))fail(`Stop row ${i+1}: enter at most 100 stops in increasing time order.`);
    line.stops.push({name:stop,lat,lon,time});
  }
  const result=[...lines.values()].sort((a,b)=>minutes(a.stops[0].time)-minutes(b.stops[0].time));
  if(buses.size>7||result.length>14||result.some(l=>l.stops.length<2))fail("Use at most seven buses and fourteen routes, with at least two stops per route.");
  for(const [i,line] of result.entries()){
    if(result.slice(0,i).some(p=>(p.bus===line.bus||p.email===line.email)&&minutes(p.stops.at(-1)!.time)>=minutes(line.stops[0].time)))
      fail("A bus or driver is assigned to overlapping trips in the CSV.");
  }
  return result;
}

async function inspect(c:PoolClient,s:Scope,lines:Line[],locking:boolean){
  const args=[s.institution];
  const busNames=[...new Set(lines.map(l=>l.bus))];
  if((await c.query("SELECT 1 FROM transport_vehicle WHERE institution_id=$1 AND label=ANY($2::text[])",[...args,busNames])).rowCount)
    fail("A bus with this label already exists. This setup import only adds new fleet records.");
  for(const l of lines)
    if((await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND code=$2 AND direction=$3",[...args,l.code,l.direction])).rowCount)
      fail("A route code and direction already exist. No existing records will be replaced.");
  const drivers=new Map<string,{id:string;name:string}>();
  for(const email of [...new Set(lines.map(l=>l.email))].sort()){
    const {rows}=await c.query<{id:string;name:string}>(`SELECT u.id,u.name FROM "user" u JOIN membership m ON m.account_id=u.id
      WHERE m.institution_id=$1 AND m.role='driver' AND m.ended_at IS NULL AND lower(u.email)=$2
      ORDER BY m.id ${locking?"FOR UPDATE OF m":""}`,[...args,email]);
    const driver=rows[0]??fail("A driver email does not match an active driver in this college.");
    if(rows.some(r=>r.id!==driver.id))fail("A driver email is ambiguous in this college.");
    drivers.set(email,driver);
  }
  for(const l of lines){
    const overlap=await c.query(`SELECT 1 FROM transport_trip t WHERE t.institution_id=$1 AND t.driver_id=$2 AND t.service_on=$3::date
      AND t.state<>'cancelled' AND t.scheduled_departure_at<=($3::date+$5::time) AT TIME ZONE 'Asia/Kolkata'
      AND t.scheduled_departure_at+make_interval(mins=>COALESCE((SELECT max(rs.arrival_offset_min)
        FROM transport_route_stop rs WHERE (rs.institution_id,rs.route_id,rs.revision)=(t.institution_id,t.route_id,t.revision)),0)::int)
        >=($3::date+$4::time) AT TIME ZONE 'Asia/Kolkata'`,[s.institution,drivers.get(l.email)!.id,l.date,l.stops[0].time,l.stops.at(-1)!.time]);
    if(overlap.rowCount)fail("A driver already has a scheduled trip at one of these times.");
  }
  return drivers;
}
export type FleetPreview = { token:string; date:string; buses:number; mode:"live"|"simulated"; lines:{ bus:string; route:string; direction:string; driver:string; stops:Stop[] }[] };
const fleetMode = () => process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true" ? "live" as const : "simulated" as const;
const digest = (s:Scope, lines:Line[], drivers:Map<string,{id:string;name:string}>, until:number, mode:ReturnType<typeof fleetMode>) => {
  const secret=process.env.BETTER_AUTH_SECRET;
  if(!secret||secret.length<32)return fail("Fleet import is unavailable until the server signing key is configured.");
  return createHmac("sha256",secret).update(JSON.stringify(["transport-fleet-v1",s.institution,s.account,until,mode,lines,[...drivers]])).digest("hex");
};
export async function fleetImport(s:Scope, raw:unknown, confirmation:unknown=null):Promise<FleetPreview|{ buses:number; trips:number }> {
  const lines=parseFleet(z.string().min(1).max(maxBytes).parse(raw));
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    const drivers=await inspect(c,s,lines,Boolean(confirmation));
    const mode=fleetMode();
    const summary={mode,buses:new Set(lines.map(l=>l.bus)).size, date:lines[0].date,
      lines:lines.map(l=>({bus:l.bus,route:`${l.code} · ${l.name}`,direction:l.direction,driver:drivers.get(l.email)!.name,stops:l.stops}))};
    if(confirmation===null){
      const until=Date.now()+15*60_000;
      return {...summary,token:`${until}.${digest(s,lines,drivers,until,mode)}`};
    }
    const token=z.string().regex(/^\d{13}\.[a-f0-9]{64}$/).parse(confirmation);
    const [time,proof]=token.split(".");
    if(Number(time)<=Date.now()||!timingSafeEqual(Buffer.from(proof,"hex"),Buffer.from(digest(s,lines,drivers,Number(time),mode),"hex")))
      fail("Preview expired or the file or driver changed. Review a new preview.");
    const tenant=s.institution;
    const vehicles=new Map<string,string>();
    try{
      for(const l of lines){
        let vehicle=vehicles.get(l.bus);
        if(!vehicle){
          vehicle=(await c.query<{id:string}>(`INSERT INTO transport_vehicle(institution_id,label,seat_capacity,permitted_capacity)
            VALUES($1,$2,$3,$4) RETURNING id`,[tenant,l.bus,l.seats,l.capacity])).rows[0].id;
          vehicles.set(l.bus,vehicle);
          await audit(c,s,vehicle,"transport.vehicle_created");
        }
        const [{id:route}]=(await c.query<{id:string}>(`INSERT INTO transport_route (institution_id,code,label,direction)
          VALUES($1,$2,$3,$4) RETURNING id`,[tenant,l.code,l.name,l.direction])).rows;
        await c.query("INSERT INTO transport_route_revision (institution_id,route_id,revision,published_at) VALUES($1,$2,1,clock_timestamp())",[tenant,route]);
        await audit(c,s,route,"transport.route_created");
        for(const [i,stop] of l.stops.entries()){
          const [{id}]=(await c.query<{id:string}>("INSERT INTO transport_stop (institution_id,route_id) VALUES($1,$2) RETURNING id",[tenant,route])).rows;
          await c.query(`INSERT INTO transport_route_stop (institution_id,route_id,revision,stop_id,stop_order,label,lat,lon,arrival_offset_min)
            VALUES($1,$2,1,$3,$4,$5,$6,$7,$8)`,[tenant,route,id,i+1,stop.name,stop.lat,stop.lon,minutes(stop.time)-minutes(l.stops[0].time)]);
        }
        await c.query("UPDATE transport_route SET published_revision=1 WHERE institution_id=$1 AND id=$2",[tenant,route]);
        await audit(c,s,route,"transport.stops_published",1);
        const departure=l.stops[0].time;
        const [{id:schedule}]=(await c.query<{id:string}>(`INSERT INTO transport_schedule(institution_id,route_id,revision,vehicle_id,weekday,departure)
         VALUES($1,$2,1,$3,EXTRACT(ISODOW FROM $4::date)::int,$5::time) RETURNING id`,[tenant,route,vehicle,l.date,departure])).rows;
        await audit(c,s,schedule,"transport.schedule_created");
        const [{id:trip}]=(await c.query<{id:string}>(`INSERT INTO transport_trip(institution_id,schedule_id,route_id,revision,
          vehicle_id,service_on,scheduled_departure_at,mode,driver_id,created_by)
          VALUES($1,$2,$3,1,$4,$5::date,($5::date+$6::time) AT TIME ZONE 'Asia/Kolkata',$7,$8,$9) RETURNING id`,
          [tenant,schedule,route,vehicle,l.date,departure,mode,drivers.get(l.email)!.id,s.account])).rows;
        await audit(c,s,trip,"transport.trip_scheduled");
      }
    }catch(e){
      if((e as {code?:string}).code==="23505")fail("The fleet changed during import. No rows were saved; review a fresh preview.");
      throw e;
    }
    return {buses:summary.buses,trips:lines.length};
  });
}
