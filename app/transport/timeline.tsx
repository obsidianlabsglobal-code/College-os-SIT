"use client";
import {useRouter} from "next/navigation";
import {BackupSignal} from "./backup";
import {schematicFrame,transportMapLayout} from "../../lib/transport/map-layout";
import {isPlaced} from "../../lib/transport/eta";
import {useEffect,useRef,useState} from "react";
import {NoticeFreshness,useNoticeExpired} from "./refresh-on-notice-expiry";
import {SeatAvailability} from "./seat-availability";
import {riderPresentation} from "../../lib/transport/rider-presentation";
import styles from "./timeline.module.css";
import {clockTime} from "../../lib/time-format";
import {EtaHistory,type EtaChange} from "../experience/campus-ops-charts";
import type {StudentTimeline} from "../../lib/transport/student-timeline";
import {pulseStyles} from "../experience/campus3-charts";
import {MyBusHero,tripHeroView} from "../experience/rider-charts";
const time=(v:string)=>clockTime(v);
const serviceDate=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",day:"numeric",month:"long",year:"numeric"});

// Pickup estimates seen while the page is open; a new row only when the estimate moves by a minute or more.
function addEstimate(list:EtaChange[],data:StudentTimeline|null):EtaChange[]{
  const pickup=data?.timeline.find(t=>t.pickup);
  if(!data||!pickup?.expected||pickup.passed||data.state==="no-signal"||data.usedBackup)return list;
  const last=list.at(-1);
  if(last&&Math.abs(Date.parse(last.expected)-Date.parse(pickup.expected))<60_000)return list;
  return [...list,{at:data.estimatedAt,expected:pickup.expected}].slice(-12);
}
// Row 296: a gentle pulse at the bus's last accepted position while the signal is live; a still, dashed ring once it is only
// recently updated. The small label follows the page's own signal decision (live, simulated, recently updated), so the map
// never claims more than the status line; offline, backup-only and breakdown show no pulse.
type Pulse={kind:"live"|"stale";label:string};
function Schematic({data,tiles,state,pulse}:{data:StudentTimeline;tiles:string|null;state:string;pulse?:Pulse|null}){
  // Only stops with a position are drawn; the bus is part of the frame, so it shows even before any stop is placed.
  const placed=data.timeline.filter(isPlaced);
  const frame=[...placed,...(data.position?[data.position]:[])];
  const layout=tiles&&frame.length?transportMapLayout(frame):null;
  const plain=schematicFrame(frame);
  const pt=(p:{lat:number;lon:number})=>layout?.trans(p)??plain(p);
  const path=placed.map(p=>pt(p).join(",")).join(" ");
  const bus=data.position?pt(data.position):null;
  return <div className={styles.mapContent} data-state={state}>
    <div className={styles.mapFigure}>
      {layout && tiles && layout.tiles.map(t=>{
        const src=tiles.replace("{z}",String(t.z)).replace("{x}",String(t.x)).replace("{y}",String(t.y));
        // Tiles are public imagery; no tenant, student or device identifiers go in the referrer or URL.
        // eslint-disable-next-line @next/next/no-img-element
        return <img key={src} src={src} alt="" referrerPolicy="origin" width={256} height={256}
          style={{position:"absolute",left:`${t.left/320*100}%`,top:`${t.top/240*100}%`,width:"80%",height:"auto",maxWidth:"none"}}/>;
      })}
      <svg role="img" aria-label={data.next?`Bus before ${data.next.name}`:"Ordered route stops"} viewBox="0 0 320 240" className={styles.schematic}>
        <polyline className={styles.routeCasing} points={path} fill="none" strokeWidth="11" strokeLinejoin="round" strokeLinecap="round"/>
        <polyline className={styles.routeLine} pathLength={1} points={path} fill="none" strokeWidth="6" strokeLinejoin="round" strokeLinecap="round"/>
        {placed.map((p)=>{const [x,y]=pt(p);return <g key={p.id}><title>{p.label}</title>
          <circle className={styles.mapStop} cx={x} cy={y} r={p.pickup?9:4} strokeWidth={p.pickup?4:2}/></g>;})}
        {bus && pulse && <circle className={pulseStyles.ring} data-signal={pulse.kind} cx={bus[0]} cy={bus[1]} r="22" aria-hidden="true"/>}
        {bus && <g className={styles.marker} transform={`translate(${bus[0]} ${bus[1]})`}>
          <circle r="17" stroke="var(--surface)" strokeWidth="3"/>
          {state==="delayed"?<path d="M0-8a8 8 0 1 0 .01 0 M0-5v5l4 2"/>:state==="breakdown"?<path d="m-6 6 8-8m-6-6a5 5 0 0 0 6 6 5 5 0 0 0 6-6L4-4 0-8z"/>:<path d="M-8 4V-5q0-3 3-3H5q3 0 3 3v9zM-8 0H8M-5 4v3m10-3v3"/>}
        </g>}
        {bus && pulse && (()=>{const w=Math.round(pulse.label.length*5.2+14),x=Math.min(316-w,Math.max(4,bus[0]-w/2)),y=bus[1]>196?bus[1]-46:bus[1]+24;
          return <g aria-hidden="true"><rect className={pulseStyles.label} x={x} y={y} width={w} height={16} rx={8}/>
            <text className={pulseStyles.labelText} x={x+w/2} y={y+8} textAnchor="middle" dy="0.35em">{pulse.label}</text></g>;})()}
      </svg>
    </div>
    <p className={styles.mapCaption}>{layout? <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>:"Route schematic · Not street navigation"}</p>
  </div>;
}
export function BusTimeline({initial,institution,tiles,backupOpted,noticeExpiries}:{initial:StudentTimeline;institution:string;tiles:string|null;backupOpted:boolean;noticeExpiries:number[]}){
  const router=useRouter();
  const [data,setData]=useState<StudentTimeline|null>(initial);
  const [estimates,setEstimates]=useState<EtaChange[]>(()=>addEstimate(initial?.etaHistory??[],initial));
  const mapHeading=useRef<HTMLHeadingElement>(null), stopsHeading=useRef<HTMLHeadingElement>(null);
  const [offline,setOffline]=useState(false);
  useEffect(()=>{
    let timer:number|undefined, controller:AbortController|undefined, ended=false, disposed=false, wait=15000;
    let offlineSince=navigator.onLine?null:Date.now(), refreshNotices=false;
    const clear=()=>{if(timer!==undefined)window.clearTimeout(timer);timer=undefined;controller?.abort();controller=undefined;};
    const poll=async()=>{
      if(disposed||ended||document.visibilityState!=="visible"||!navigator.onLine)return;
      const request=new AbortController();
      controller=request;
      try{
        const r=await fetch(`/api/transport/timeline?institution=${encodeURIComponent(institution)}`,{cache:"no-store",signal:request.signal});
        if(!r.ok||!r.headers.get("content-type")?.includes("application/json"))throw Error("Unavailable");
        const payload=await r.json() as StudentTimeline|null;
        if(disposed||request.signal.aborted)return;
        setData(payload);setEstimates(list=>addEstimate(list,payload));setOffline(false);wait=15000;ended=payload===null;
        // Refresh the server-rendered notices only after the reconnect poll succeeds.
        // Otherwise an RSC refresh can replace this tree while recovery is in flight.
        if(ended||refreshNotices){refreshNotices=false;router.refresh();}
      }catch{
        if(disposed||request.signal.aborted)return;
        setOffline(true);wait=Math.min(60_000,wait*2);
      }
      if(!disposed&&!ended&&document.visibilityState==="visible")timer=window.setTimeout(poll,wait);
    };
    const resume=()=>{clear();void poll();};
    const reconnect=()=>{
      const since=offlineSince,now=Date.now();
      offlineSince=null;
      refreshNotices ||= since!==null&&noticeExpiries.some(at=>since<=at&&at<=now);
      resume();
    };
    const loseConnection=()=>{offlineSince??=Date.now();clear();if(!ended)setOffline(true);};
    document.addEventListener("visibilitychange",resume);
    window.addEventListener("online",reconnect);
    window.addEventListener("offline",loseConnection);
    if(!navigator.onLine)loseConnection();
    else if(document.visibilityState==="visible")timer=window.setTimeout(poll,15000);
    return ()=>{
      disposed=true;clear();
      document.removeEventListener("visibilitychange",resume);
      window.removeEventListener("online",reconnect);
      window.removeEventListener("offline",loseConnection);
    };
  },[institution,initial.trip,noticeExpiries,router]);
  const noticeExpired=useNoticeExpired(data?.notice?.expiresAt??null);
  if(!data)return <p className="panel">Your trip ended or is no longer available. Refresh to check another trip.</p>;
  const signal=offline?"No connection":data.usedBackup?"Approximate rider backup · bus signal unavailable":data.state==="no-signal"?"No signal":data.state==="recent"?"Recently updated":data.mode==="simulated"?"Simulated signal":"Live signal";
  const {status,minutes,pickup}=riderPresentation(data,offline);
  const label={breakdown:"Breakdown",delayed:"Delayed","on-time":"On time",passed:"Pickup passed",schedule:"Schedule only",offline:"Offline"}[status];
  const busIndex=data.next?data.timeline.findIndex(t=>t.label===data.next?.name)-1:-1;
  const replacement=status==="breakdown"&&!noticeExpired?data.replacement:null;
  const terminus=data.timeline.at(-1);
  const terminusEstimate=!offline&&status!=="breakdown"&&data.state!=="no-signal"&&!terminus?.passed?terminus?.expected:null;
  // Range: the low end assumes the bus kept to its pace since its last position; the high end assumes it has not moved since.
  const age=data.observedAt?Math.max(0,Date.parse(data.estimatedAt)-Date.parse(data.observedAt)):null;
  const upper=minutes!==null&&age!==null&&pickup?.expected?Math.max(minutes,Math.ceil((Date.parse(pickup.expected)+age-Date.parse(data.estimatedAt))/60_000)):null;
  const etaCopy=status==="breakdown"?(replacement?`${replacement.vehicle} is coming for you`:"Waiting for an update"):minutes===null?"No live ETA":minutes===0?"Due now":null;
  // Row 362: the rider's bus at a glance above the live map, drawn from this same polled record (outside the live sheet's region).
  return <><MyBusHero view={tripHeroView(data,{offline,status,minutes,upper,replacement:replacement?.vehicle??null})}/>
  <section className={styles.workspace} aria-label="Active bus trip">
    <div className={styles.map} aria-labelledby="bus-map-heading">
      <h2 id="bus-map-heading" className={styles.mapTitle} aria-label="Route map" tabIndex={-1} ref={mapHeading}>
        <span aria-hidden="true">◈</span> {data.vehicle} · {data.route}
      </h2>
      <a className={styles.bell} href="#bus-notices" aria-label="Bus notices"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M18 8a6 6 0 0 0-12 0c0 7-2 7-2 9h16c0-2-2-2-2-9m-8 12a2 2 0 0 0 4 0" strokeLinecap="round" strokeLinejoin="round"/></svg>
        {data.notice&&status!=="offline"&&<span className={styles.noticeDot} aria-hidden="true"/>}</a>
      <Schematic state={status} data={offline?{...data,next:null,position:null}:data} tiles={offline||data.mode==="simulated"?null:tiles}
        pulse={offline||data.usedBackup||status==="breakdown"?null:data.state==="fresh"?{kind:"live",label:data.mode==="simulated"?"Simulated position":"Live position"}
          :data.state==="recent"?{kind:"stale",label:"Position not recent"}:null}/>
    </div>
    <div className={styles.sheet}>
      <div className={styles.handle} aria-hidden="true"/>
      <header className={styles.hero}>
        <span className={styles.badge} data-state={status}><span aria-hidden="true"/>{label}</span>
        {status==="delayed"&&(pickup?.delay??0)>0&&<span className={styles.muted}>{pickup?.delay} min late</span>}
        {data.mode==="simulated"&&<span className={styles.muted}>Simulated</span>}
      </header>
      <div className={styles.eta} data-state={status}>
        <p className={etaCopy?styles.etaTitle:styles.etaValue}>{etaCopy??<>{minutes}{upper!==null&&upper>minutes!&&<>–{upper}</>} <span>min</span></>}</p>
        {replacement?<p>{replacement.simulated?"Simulated pickup":"Pickup"} at {replacement.stop}{replacement.expected&&<> at <strong>{time(replacement.expected)} IST</strong></>}</p>
          :pickup&&(pickup.passed?<p>The bus has passed this stop.</p>
          :pickup.expected&&minutes!==null?<p>{status==="delayed"?"Now arriving at ":"Arrives at "}{pickup.label} at <strong>{time(pickup.expected)} IST</strong>
            {status==="delayed"&&pickup.delay!==null&&pickup.delay>0&&<> · was <s>{time(pickup.scheduled)} IST</s></>}</p>
          :<p>{pickup.label} · Scheduled {time(pickup.scheduled)} IST</p>)}
        {etaCopy===null&&data.observedAt&&<p className={styles.muted}>Estimate from the bus position at <time dateTime={data.observedAt}>{time(data.observedAt)} IST</time>{upper!==null&&upper>minutes!?" · the range allows for time since then":""}</p>}
      </div>
      {(status==="delayed"||status==="breakdown")&&<aside className={styles.incident} data-state={status} aria-label="Current disruption">
        <span aria-hidden="true">!</span><div><strong>{status==="breakdown"?"Bus service interrupted":"Bus running late"}</strong>
        {data.notice?<NoticeFreshness expiry={data.notice.expiresAt} locale={data.notice.locale}><p lang={data.notice.locale}>{data.notice.body}</p></NoticeFreshness>:<p>Check the current estimate before leaving your stop.</p>}</div>
      </aside>}
      <p className={styles.muted}>Service date: <time dateTime={data.serviceDay}>{serviceDate.format(new Date(data.serviceDay))}</time></p>
      {terminus&&<div aria-label="Final stop arrival">
        <strong>{data.direction==="inbound"?"Campus arrival":"Final stop"} · {terminus.label}</strong>
        <p className={styles.muted}>{terminus.arrival
          ? <>Arrived <time dateTime={terminus.arrival}>{time(terminus.arrival)} IST</time> · recorded by transport staff.</>
          :terminusEstimate
          ? <>Estimated <time dateTime={terminusEstimate}>{time(terminusEstimate)} IST</time> · {data.usedBackup?"approximate rider signal":data.state==="recent"?"bus position is not recent":"may change with traffic"}.</>
          : <>Scheduled <time dateTime={terminus.scheduled}>{time(terminus.scheduled)} IST</time> · {terminus.passed?"already passed":"no current estimate"}.</>}</p>
      </div>}
      {pickup&&<EtaHistory scheduled={pickup.scheduled} changes={estimates}/>}
      <h3 id="bus-stops-heading" tabIndex={-1} ref={stopsHeading}>Stop timeline</h3>
      <ol className={styles.stops} aria-labelledby="bus-stops-heading">{data.timeline.map((t,index)=><li key={t.id} data-pickup={t.pickup} data-passed={t.passed} data-bus={index===busIndex&&status!=="offline"&&status!=="breakdown"}>
        <span className={styles.rail} aria-hidden="true"><span>{index===busIndex&&status!=="offline"&&status!=="breakdown"&&!t.pickup&&
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 17V7a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v10H5zm0-5h14M8 17v3m8-3v3"/>
          </svg>}</span></span>
        <div className={styles.stopContent}>
        <div className={styles.stopHeading}><strong>{t.label}</strong>{t.pickup&&<span className={styles.pickup}>Your pickup</span>}</div>
        <p className={styles.muted}>{t.departure?<>Departed <time dateTime={t.departure}>{time(t.departure)} IST</time> · recorded by transport staff</>
          :t.arrival?<>Arrived <time dateTime={t.arrival}>{time(t.arrival)} IST</time> · recorded by transport staff</>:t.passed?"Passed":t.expected&&!offline&&status!=="breakdown"?
          <><time dateTime={t.expected}>{time(t.expected)} IST</time> estimated</>:<>Scheduled <time dateTime={t.scheduled}>{time(t.scheduled)} IST</time></>}</p>
        {t.delay!==null&&t.delay>0&&!offline&&status!=="breakdown"&&<p className={styles.delay}>Delayed by about {t.delay} min</p>}
        </div>
      </li>)}</ol>
      {status==="breakdown"?<a className={styles.sheetAction} href="#bus-notices">Read bus notices</a>
        :<><a className={styles.sheetAction} href="#bus-boarding">Scan to board</a><p className={styles.boardHint}>Scan only when you step onto your bus.</p></>}
      {data.alertedAt&&<>
        {data.closeToPickup&&!offline&&status!=="breakdown"&&<p className="tag"><strong>Your bus is estimated about 5 minutes away.</strong></p>}
        <p className="meta">Pickup reminder recorded in My Bus at {time(data.alertedAt)} IST. Check the current signal above.</p>
      </>}
      {data.mode==="simulated"&&<p className={styles.muted}>Fictional trip, not real bus tracking.</p>}
      <p role="status" className={styles.muted}><strong>{signal}</strong>{data.observedAt?` · Last updated ${time(data.observedAt)} IST`:" · Waiting for a position"}</p>
      {backupOpted&&<BackupSignal institution={institution} trip={data.trip} ready={!offline&&(data.state==="no-signal"||data.usedBackup)}/>}
      <div aria-label="Vehicle capacity">
        <p className={styles.muted}>{data.seats===null?"Seating capacity was not recorded for this trip.":`${data.seats} seats.`} {data.capacity===null?"":`${data.capacity} riders permitted.`}</p>
        {data.occupancy&&<p className={styles.muted}>{data.occupancy.count} riders in the last staff count at <time dateTime={data.occupancy.at}>{time(data.occupancy.at)} IST</time>{data.occupancy.corrected?" (corrected)":""}. Not a live count.</p>}
        <p className={styles.muted}>{data.boardedAt
          ? <>{data.boarded} boarding check-ins as of <time dateTime={data.boardedAt}>{time(data.boardedAt)} IST</time>. This is not a live passenger count.</>
          : "No boarding check-ins yet."}</p>
        <SeatAvailability data={data} unavailable={offline||status==="breakdown"}/>
      </div>
      <nav className={styles.viewControls} aria-label="Route view">
        <button type="button" className="button secondary" onClick={()=>stopsHeading.current?.focus()}>Stops</button>
        <button type="button" className="button secondary" onClick={()=>mapHeading.current?.focus()}>Map</button>
      </nav>
    </div>
  </section></>;
}
