"use client";
import { twelveHourFormat } from "../../lib/time-format";
import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent,type ReactNode} from "react";
import {Walkthrough,type TourOutcome,type TourWords} from "../experience/walkthrough";
import {driverPhoneTour} from "../../lib/guide-content";
import {BoardingQr} from "../transport/board/qr";
import type {driverOwnRecords} from "../../lib/transport/driver-office";
import {transportLabel} from "../../lib/transport/display-labels";
import type {DriverView} from "../../lib/transport/driver-workspace";

const endpoint="/api/transport/driver", pendingKey="nexus-driver-pending-v1", tourKey="nexus-driver-tour-v1";
// ID-017: the bus-phone tour's card words. Kannada first, like the rest of the app.
const tourWords:Record<"kn"|"en",TourWords>={
  kn:{step:(n,total)=>`ಹಂತ ${n} / ${total}`,again:"ಮತ್ತೆ ತೋರಿಸಬೇಡಿ",back:"ಹಿಂದೆ",skip:"ಬಿಟ್ಟುಬಿಡಿ",next:"ಮುಂದೆ",done:"ಮುಗಿಯಿತು",more:""},
  en:{step:(n,total)=>`Step ${n} of ${total}`,again:"Don’t show again",back:"Back",skip:"Skip",next:"Next",done:"Done",more:""},
};
// The tour choice waits here (per unlocked session) until the server has it, so a choice made offline is sent later
// and the tour does not open again meanwhile. It holds only the outcome word, never anything the driver typed.
function storedTour(tag:string){try{return localStorage.getItem(tourKey+":"+tag);}catch{return null;}}
function keepTour(tag:string,outcome:string|null){try{if(outcome)localStorage.setItem(tourKey+":"+tag,outcome);else localStorage.removeItem(tourKey+":"+tag);}catch{/* the choice is still kept in memory */}}
const checks={
  tyres:["ಟೈರ್‌ಗಳು","Tyres"],brakes:["ಬ್ರೇಕ್‌ಗಳು","Brakes"],lights:["ದೀಪಗಳು","Lights"],horn:["ಹಾರ್ನ್","Horn"],
  wipers:["ವೈಪರ್‌ಗಳು","Wipers"],firstAid:["ಪ್ರಥಮ ಚಿಕಿತ್ಸಾ ಪೆಟ್ಟಿಗೆ","First-aid box"],
  extinguisher:["ಅಗ್ನಿಶಾಮಕ ಸಾಧನ","Fire extinguisher"],fuel:["ಇಂಧನ ಮಟ್ಟ","Fuel level"],charging:["ಫೋನ್ ಚಾರ್ಜಿಂಗ್","Phone charging"],
};
const reports=[
  ["heavy_traffic","traffic","ಸಂಚಾರ ದಟ್ಟಣೆ","Traffic"],["weather_flooding","rain","ಮಳೆ","Rain"],["road_block","road_block","ರಸ್ತೆ ತಡೆ","Road block"],
  ["driver_delayed","waiting_at_stop","ನಿಲ್ದಾಣದಲ್ಲಿ ಕಾಯುತ್ತಿದೆ","Waiting at stop"],["driver_delayed","other","ಇತರ ವಿಳಂಬ","Other delay"],
  ["breakdown","","ಬಸ್ ಕೆಟ್ಟಿದೆ","Breakdown"],["puncture","","ಪಂಕ್ಚರ್","Puncture"],["accident_no_injuries","","ಅಪಘಾತ · ಗಾಯವಿಲ್ಲ","Accident · no injuries"],
  ["accident_injury","","ಅಪಘಾತ · ಗಾಯವಾಗಿದೆ","Accident · injuries"],["fuel","","ಇಂಧನ ಸಮಸ್ಯೆ","Fuel"],["route_diverted","","ಮಾರ್ಗ ಬದಲಾವಣೆ","Diversion"],
] as const;
type Command={id:string;trip:string;operation:string;[key:string]:unknown};
type Pending={issuedAt:number;action:Command};

async function post(data:Record<string,unknown>) {
  try {
    const r=await fetch(endpoint,{method:"POST",body:JSON.stringify(data),headers:{"content-type":"application/json"},cache:"no-store"});
    return r.ok?"sent":r.status>=500?"queued":"rejected";
  } catch {return "queued";}
}
function pending(tag:string):Pending[]{
  try{
    const stored=JSON.parse(localStorage.getItem(pendingKey+":"+tag)??"[]");
    return Array.isArray(stored)?stored.filter(x=>x&&Date.now()-x.issuedAt<(x.action?.operation==="sos"?120_000:15*60_000)).slice(0,12):[];
  }catch{return [];}
}
function setPending(tag:string,values:Pending[]) {
  try{if(values.length)localStorage.setItem(pendingKey+":"+tag,JSON.stringify(values));else localStorage.removeItem(pendingKey+":"+tag);return true;}catch{return false;}
}

export function DriverConsole(){
  const [english,language]=useState(false),[enrolled,enroll]=useState<boolean|null>(null);
  const [view,setView]=useState<DriverView>(null),[reachable,online]=useState(false),[status,setStatus]=useState("");
  const [busy,busySet]=useState(false),[now,setNow]=useState(0);
  const [showDoor,door]=useState(false);
  const [reportPhoto,setReportPhoto]=useState("");
  const [records,showRecords]=useState<Awaited<ReturnType<typeof driverOwnRecords>>|null>(null);
  const [voiceUnavailable,setVoiceUnavailable]=useState(false);
  const [checksDone,updateChecks]=useState<Record<string,boolean>>({});
  const sosTimer=useRef<ReturnType<typeof setTimeout>|null>(null), syncLock=useRef(false), queueTag=useRef("");
  const [tourClosedFor,closeTourFor]=useState(""), tourChoice=useRef<{tag:string;outcome:TourOutcome}|null>(null), tourSending=useRef(false);
  const tx=(kn:string,en:string)=>english?en:kn;
  const label=(key:string)=>transportLabel(key,english?"en":"kn");
  const refresh=useCallback(async()=>{
    try {
      const res=await fetch(endpoint,{cache:"no-store"});
      online(true);
      if(res.status===401){const info=await res.json();queueTag.current="";enroll(info.enrolled);setView(null);return;}
      if(!res.ok){queueTag.current="";enroll(null);setView(null);return;}
      const data=await res.json();queueTag.current=data.queueTag;
      if(tourChoice.current?.tag===data.queueTag||storedTour(data.queueTag))closeTourFor(data.queueTag); // a choice is waiting to be sent
      enroll(true);setView(data);
    } catch {online(false);}
  },[]);
  const sync=useCallback(async ()=>{
    const tag=queueTag.current;
    if(!tag||syncLock.current||!navigator.onLine)return;
    syncLock.current=true;
    try{
      const jobs=pending(tag),finished=new Set<string>();
      for(const job of jobs){
        if(queueTag.current!==tag)break;
        const result=await post(job.action);
        if(result==="queued")break;
        finished.add(job.action.id);
        setStatus(result); // never display a sent tick until the server confirms it
      }
      const remaining=pending(tag).filter(x=>!finished.has(x.action.id));
      setPending(tag,remaining);
      if(remaining.length&&queueTag.current===tag)setStatus("queued");
      if(finished.size)await refresh();
    }finally{syncLock.current=false;}
  },[refresh]);
  // ID-017: send a tour choice that is still waiting. A refusal (4xx) is final, so it never loops; no connection keeps it.
  const sendTour=useCallback(async()=>{
    const tag=queueTag.current;
    if(!tag||tourSending.current||!navigator.onLine)return;
    const outcome=tourChoice.current?.tag===tag?tourChoice.current.outcome:storedTour(tag);
    if(!outcome)return;
    tourSending.current=true;
    try{
      if(await post({operation:"guide",outcome})!=="queued"){
        if(tourChoice.current?.tag===tag)tourChoice.current=null;
        keepTour(tag,null);
      }
    }finally{tourSending.current=false;}
  },[]);
  // Closing never waits for the network: the tour goes away at once and the choice is sent in the background.
  const closeTour=useCallback(async(outcome:TourOutcome)=>{
    const tag=queueTag.current;
    closeTourFor(tag);
    if(!tag)return;
    tourChoice.current={tag,outcome};keepTour(tag,outcome);
    void sendTour();
  },[sendTour]);
  useEffect(()=>{
    const tick=()=>{setNow(Date.now());if(!document.hidden)void refresh().then(sync).then(sendTour);};
    tick();
    const timer=setInterval(tick,5000);
    window.addEventListener("online",tick);
    return()=>{clearInterval(timer);window.removeEventListener("online",tick);};
  },[refresh,sync,sendTour]);
  useEffect(()=>{if("serviceWorker" in navigator)void navigator.serviceWorker.register("/driver/sw.js",{scope:"/driver"}).catch(()=>undefined);},[]);
  useEffect(()=>()=>{if(sosTimer.current)clearTimeout(sosTimer.current);},[]);
  const trip=view?.trip, active=trip?.state==="active", locked=Boolean(view?.inUse)||Boolean(active&&(!reachable||!trip.stopped));
  // While this driver's live trip runs, the page reports the bus position from the phone's own location (no separate
  // tracking app needed) and keeps the screen awake so the browser keeps reporting.
  const [locationState,setLocationState]=useState<"waiting"|"sharing"|"denied"|"unavailable">("waiting");
  const liveTrip=active&&trip&&!trip.simulated?trip.id:"";
  useEffect(()=>{
    if(!liveTrip)return;
    if(!("geolocation" in navigator)){void Promise.resolve().then(()=>setLocationState("unavailable"));return;}
    let stopped=false,wake:{release:()=>Promise<void>}|null=null;
    const keepAwake=async()=>{
      try{
        const lock=(navigator as Navigator&{wakeLock?:{request:(kind:"screen")=>Promise<{release:()=>Promise<void>}>}}).wakeLock;
        if(lock&&!document.hidden&&!stopped)wake=await lock.request("screen");
      }catch{/* the page still reports while it is open */}
    };
    void keepAwake();
    const visible=()=>{if(!document.hidden)void keepAwake();};
    document.addEventListener("visibilitychange",visible);
    // Ask for a fresh fix every 5 seconds rather than waiting for the browser to report a change, so a parked bus keeps
    // reporting too (a watch can stay silent while the phone does not move).
    let asking=false;
    const send=async(p:GeolocationPosition)=>{
      const speed=p.coords.speed;
      try{
        const r=await fetch(endpoint,{method:"POST",cache:"no-store",headers:{"content-type":"application/json"},body:JSON.stringify({
          operation:"position",observedAt:new Date(p.timestamp).toISOString(),lat:p.coords.latitude,lon:p.coords.longitude,
          accuracy:Math.min(5000,Math.max(0,p.coords.accuracy)),...(speed!==null&&Number.isFinite(speed)&&speed>=0?{speedKmh:Math.min(500,speed*3.6)}:{})})});
        const body=r.ok?await r.json().catch(()=>null):null;
        if(!stopped)setLocationState(body&&["accepted","duplicate-or-old","quarantined","rate-limited"].includes(body.result)?"sharing":"waiting");
      }catch{if(!stopped)setLocationState("waiting");}
    };
    const ask=()=>{
      if(stopped||asking)return;
      asking=true;
      navigator.geolocation.getCurrentPosition(p=>{asking=false;void send(p);},
        e=>{asking=false;if(!stopped)setLocationState(e.code===e.PERMISSION_DENIED?"denied":"waiting");},
        {enableHighAccuracy:true,maximumAge:4000,timeout:15000});
    };
    ask();
    const timer=setInterval(ask,5000);
    return()=>{stopped=true;setLocationState("waiting");clearInterval(timer);document.removeEventListener("visibilitychange",visible);void wake?.release().catch(()=>undefined);};
  },[liveTrip]);
  const tourSteps=useMemo(()=>driverPhoneTour.map(step=>({target:step.target,...(english?step.en:step.kn)})),[english]);
  // The tour shows only while no trip runs and nothing is locked, so SOS and the trip controls are never under it. If a
  // trip starts while it is open, it closes without saving and comes back after the trip.
  const tourShown=Boolean(view?.tour)&&view?.queueTag!==tourClosedFor&&!active&&!locked;
  const submitSession=async(e:FormEvent<HTMLFormElement>,operation:string,key:string)=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    busySet(true);
    try{
      const result=await post({operation,[key]:form.get(key)});
      if(result==="sent"){if(queueTag.current)setPending(queueTag.current,[]);await refresh();}
      setStatus(result);
    }finally{busySet(false);}
  };
  async function preparePhoto(file:File|undefined){
    setReportPhoto("");
    if(!file)return;
    if(file.size>8_000_000){setStatus("rejected");return;}
    try{
      const image=await createImageBitmap(file);
      const ratio=Math.min(1,560/Math.max(image.width,image.height)),canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(image.width*ratio));canvas.height=Math.max(1,Math.round(image.height*ratio));
      const context=canvas.getContext("2d");if(!context){image.close();throw Error();}
      context.drawImage(image,0,0,canvas.width,canvas.height);image.close();
      const encoded=canvas.toDataURL("image/jpeg",0.60).split(",")[1];
      if(!encoded||encoded.length>146_668)throw Error();
      setReportPhoto(encoded);
    }catch{setStatus("rejected");}
  }
  async function act(operation:string,fields:Record<string,unknown>={}){
    if(!trip||busy)return;
    busySet(true);
    try{
      const action={id:crypto.randomUUID(),trip:trip.id,operation,...fields};
      const result=await post(action);
      if(result==="queued"){
        // Never retain arbitrary problem text or a photo in browser storage.
        if(fields.photo||fields.problems){setStatus("rejected");return;}
        const tag=queueTag.current,values=tag?pending(tag):[];
        if(!tag||values.length>=12||!setPending(tag,[...values,{issuedAt:Date.now(),action}])){setStatus("rejected");return;}
      }
      setStatus(result);if(result==="sent"){if(operation==="report")setReportPhoto("");await refresh();}
    }finally{busySet(false);}
  }
  const cancelSos=()=>{if(sosTimer.current)clearTimeout(sosTimer.current);sosTimer.current=null;};
  const armSos=()=>{if(sosTimer.current===null)sosTimer.current=setTimeout(()=>{sosTimer.current=null;void act("sos");},2000);};
  function speak(message:{body_en:string;body_kn:string}){
    if(!window.speechSynthesis||typeof window.SpeechSynthesisUtterance!=="function"){setVoiceUnavailable(true);return;}
    const synth=window.speechSynthesis,voices=synth.getVoices();
    const kannada=voices.find(v=>v.lang.toLowerCase().startsWith("kn"));
    const indianEnglish=voices.find(v=>v.lang.toLowerCase()==="en-in");
    const speech=new SpeechSynthesisUtterance(!english&&kannada?message.body_kn:message.body_en);
    speech.lang=!english&&kannada?"kn-IN":"en-IN";
    if(!english&&kannada)speech.voice=kannada;else if(indianEnglish)speech.voice=indianEnglish;
    speech.onerror=()=>setVoiceUnavailable(true);setVoiceUnavailable(false);synth.cancel();synth.speak(speech);
  }
  async function recordsToggle(){
    if(records){showRecords(null);return;}
    try{const r=await fetch(endpoint+"?records=1",{cache:"no-store"});if(!r.ok)throw Error();showRecords(await r.json());}
    catch{setStatus("rejected");}
  }
  async function leaveForm(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const f=new FormData(e.currentTarget);const result=await post({operation:"leave",kind:f.get("kind"),day:f.get("day")});
    setStatus(result==="queued"?"rejected":result);
  }
  const next=trip?.stops.find(s=>!s.passed);
  const completed=trip?.checked?9:Object.keys(checksDone).length;
  const time=(v:string)=>twelveHourFormat(english?"en-IN":"kn-IN",{timeZone:"Asia/Kolkata",hour:"numeric",minute:"2-digit"}).format(new Date(v));
  const icon=(glyph:string)=><span aria-hidden="true">{glyph}</span>;
  const bilingual=(kn:string,en:string)=><span className="driver-action-label">{tx(kn,en)}{!english&&<small lang="en-IN">{en}</small>}</span>;
  function action(label:string,glyph:string,onClick:()=>void,child?:ReactNode,tour?:string){
    return <button type="button" className="driver-action" data-driver-tour={tour} disabled={busy||Boolean(locked)} onClick={onClick}>{icon(glyph)} {label}{child}</button>;
  }
  // Row 243: where this trip stands, as four fixed steps. Words only, no motion (row 427: nothing animates on this screen).
  const step=active?2:trip?.checked?1:0;
  const rail=[["ಪರಿಶೀಲನೆ","Check"],["ಆರಂಭ","Start"],["ಪ್ರಯಾಣ","Drive"],["ಮುಗಿಸಿ","End"]] as const;
  return <main className="driver-console" data-trip-state={active?"on-trip":"ready"} data-locked={active&&locked||undefined} lang={english?"en-IN":"kn-IN"}>
    <header className="driver-row driver-top"><div><p>{tx("ಸಾರಿಗೆ ಸೇವೆ","Transport service")}</p><h1>NEXUS Driver</h1></div>
      {!locked&&action(tx("English","ಕನ್ನಡ"),"◉",()=>language(!english),undefined,"language")}
    </header>
    <p role="status" aria-live="polite">{status==="sent"?tx("✓ ಕಳುಹಿಸಲಾಗಿದೆ","✓ Sent"):status==="queued"?tx("ಸಂಪರ್ಕ ಕಾಯುತ್ತಿದೆ. ಇನ್ನೂ ಕಳುಹಿಸಿಲ್ಲ.","Waiting for connection. Not sent."):
      status==="rejected"?tx("ಕಳುಹಿಸಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ. ಸಾರಿಗೆ ಕಚೇರಿಯನ್ನು ಸಂಪರ್ಕಿಸಿ.","Could not send. Contact the transport office."):null}</p>
    {!locked&&view?.reminders?.filter(x=>x.kind!=="duty").map(r=><p className="driver-warn" role="status" key={r.kind}>
      {tx(`ದಾಖಲೆ ನವೀಕರಿಸಿ: ${label(r.kind)} · ${r.lead_minutes/1440} ದಿನಗಳು`,`Document renewal: ${label(r.kind)} · ${r.lead_minutes/1440} day reminder`)}
    </p>)}
    {enrolled===null&&<section>{tx("ಸಂಪರ್ಕವನ್ನು ಪರಿಶೀಲಿಸಲಾಗುತ್ತಿದೆ","Checking connection")}</section>}
    {enrolled===false&&<section><h2>{tx("ಫೋನ್ ಜೋಡಿಸಿ","Bind this phone")}</h2><form onSubmit={e=>void submitSession(e,"enroll","code")}>
      <label>{tx("ಕಚೇರಿಯ ಜೋಡಣೆ ಕೋಡ್","Office enrollment code")}<input name="code" required maxLength={43} autoComplete="off"/></label>
      <button className="driver-action" disabled={busy}>{icon("↔")} {tx("ಜೋಡಿಸಿ","Bind phone")}</button></form></section>}
    {enrolled&&view===null&&<section><h2>{tx("ಚಾಲಕರ ಪ್ರವೇಶ","Driver sign-in")}</h2><form onSubmit={e=>void submitSession(e,"unlock","pin")}>
      <label>{tx("ನಾಲ್ಕು ಅಂಕಿಯ PIN","Four-digit PIN")}<input type="password" name="pin" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="off"/></label>
      <button className="driver-action" disabled={busy}>{icon("➜")} {tx("ಪ್ರವೇಶಿಸಿ","Unlock")}</button></form></section>}
    {view&&!trip&&<section><h2>{tx("ಇಂದು","Today")}</h2><p>{tx("ನಿಮ್ಮ ಬಸ್‌ಗೆ ಯಾವುದೇ ಸೇವೆ ನಿಗದಿಯಾಗಿಲ್ಲ.","No assigned duty for this bus today.")}</p></section>}
    {trip&&<>
      <ol className="driver-rail" aria-label={tx("ಪ್ರಯಾಣದ ಹಂತಗಳು","Trip steps")}>{rail.map(([kn,en],i)=>
        <li key={en} data-step={i<step?"done":i===step?"now":"later"} aria-current={i===step?"step":undefined}>
          <span aria-hidden="true">{i<step?"✓":i+1}</span>{tx(kn,en)}</li>)}</ol>
      <section className="driver-duty"><p className="driver-kicker">{active?tx("ಪ್ರಯಾಣ ನಡೆಯುತ್ತಿದೆ","On trip"):tx("ಇಂದಿನ ಸೇವೆ","Today’s duty")}</p><h2>{tx("ಇಂದು","Today")}</h2><p className="driver-vehicle"><strong>{trip.vehicle}</strong> · {trip.route}</p>
        <p>{tx("ಸೇವೆಯ ಸಮಯ","Duty start")}: {time(trip.departure)} IST {trip.simulated&&tx("· ಕಲ್ಪಿತ ಪರೀಕ್ಷೆ","· Simulation")}</p>
        {!active&&now>0&&<p>{Math.max(0,Math.ceil((Date.parse(trip.departure)-now)/60000))} {tx("ನಿಮಿಷ ಉಳಿದಿವೆ","min to duty")}</p>}
        {!active&&now>0&&Date.parse(trip.departure)>=now&&Date.parse(trip.departure)-now<=900000&&
          <p className="driver-warn" role="status">{tx("ಸೇವೆಗೆ ಸಿದ್ಧರಾಗಿ · 15 ನಿಮಿಷದ ಒಳಗೆ","Get ready · duty starts within 15 minutes")}</p>}
      </section>
      {!active&&<section className="driver-checklist"><div className="driver-row driver-section-title"><div><p className="driver-kicker">{tx("ಸುರಕ್ಷತೆ","Safety first")}</p><h2>{tx("ಪ್ರಯಾಣದ ಮುಂಚಿನ ಪರಿಶೀಲನೆ","Pre-trip check")}</h2></div>
        <span className="driver-chip">{completed} / 9</span></div>
        <progress className="driver-progress" max={9} value={completed} aria-label={tx("ಪರಿಶೀಲನೆ ಪ್ರಗತಿ","Checklist progress")}/>
        {trip.checked?<p>{tx("✓ ಪರಿಶೀಲನೆ ಉಳಿಸಲಾಗಿದೆ","✓ Check recorded")}</p>:<><div className="driver-check-grid">{Object.entries(checks).map(([key,[kn,en]])=>
          <div key={key} className="driver-check" data-result={checksDone[key]}><strong>{tx(kn,en)}{!english&&<small lang="en-IN">{en}</small>}</strong><div className="driver-check-actions">
            <button className="driver-action driver-check-ok" type="button" aria-pressed={checksDone[key]===true}
              aria-label={tx(kn,en)+": "+tx("ಸರಿ","OK")} onClick={()=>updateChecks(prev=>({...prev,[key]:true}))}>{icon("✓")}</button>{" "}
            <button className="driver-action driver-danger driver-check-issue" type="button" aria-pressed={checksDone[key]===false}
              aria-label={tx(kn,en)+": "+tx("ಸಮಸ್ಯೆ","Not OK")} onClick={()=>updateChecks(prev=>({...prev,[key]:false}))}>{icon("!")}</button></div></div>)}</div>
          <button type="button" className="driver-action driver-primary" disabled={busy||Object.keys(checksDone).length!==9}
            onClick={()=>void act("check",{results:checksDone})}>{icon("✓")} {bilingual("ಪರಿಶೀಲನೆ ಉಳಿಸಿ","Send check")}</button></>}
        <button type="button" className="driver-action driver-primary driver-go" disabled={busy||!trip.checked} onClick={()=>void act("start")}>{icon("▶")} {bilingual("ಪ್ರಯಾಣ ಆರಂಭಿಸಿ","Start trip")}</button>
      </section>}
      {active&&<>
        {liveTrip&&locationState==="sharing"&&!trip.gpsMissing&&<p role="status">{tx("✓ ಬಸ್ ಸ್ಥಳ ಹಂಚಿಕೊಳ್ಳಲಾಗುತ್ತಿದೆ","✓ Sharing bus location")}</p>}
        {liveTrip&&(locationState==="denied"||locationState==="unavailable")&&<p className="driver-warn" role="alert">{locationState==="denied"
          ?tx("ಸ್ಥಳ ಅನುಮತಿ ನಿರಾಕರಿಸಲಾಗಿದೆ. ಬ್ರೌಸರ್ ಸೆಟ್ಟಿಂಗ್‌ನಲ್ಲಿ ಈ ಸೈಟ್‌ಗೆ ಸ್ಥಳವನ್ನು ಅನುಮತಿಸಿ.","Location is blocked. Allow location for this site in the browser settings.")
          :tx("ಈ ಫೋನ್ ಸ್ಥಳವನ್ನು ನೀಡುತ್ತಿಲ್ಲ.","This phone cannot give its location.")}</p>}
        {trip.gpsMissing&&<section className="driver-warn" role="status"><strong>{tx("GPS ಕಾಲೇಜ್ OS ಗೆ ತಲುಪುತ್ತಿಲ್ಲ","GPS not reaching College OS")}</strong>
          <ol><li>{tx("ಈ ಪುಟವನ್ನು ಪರದೆಯ ಮೇಲೆ ತೆರೆದಿಡಿ","Keep this page open on screen")}</li><li>{tx("ಸ್ಥಳ ಸೇವೆಯನ್ನು ಆನ್ ಮಾಡಿ ಮತ್ತು ಅನುಮತಿಸಿ","Turn on location and allow it")}</li><li>{tx("ಬ್ಯಾಟರಿ ಸೇವರ್ ಆಫ್ ಮಾಡಿ","Turn off battery saver")}</li></ol>
        </section>}
        {locked&&<p className="driver-warn driver-lockbar"><span aria-hidden="true">🔒</span> {tx("ನಿಯಂತ್ರಣಗಳು ಲಾಕ್ ಆಗಿವೆ. ಸುರಕ್ಷಿತವಾಗಿ ನಿಲ್ಲಿಸಿ.","Controls locked. Stop safely to use other controls.")}</p>}
        <section className="driver-journey"><div className="driver-trip-summary">
          <h2>{tx("ಮುಂದಿನ ನಿಲ್ದಾಣ","Next stop")}</h2>
          <p className="driver-next">{next?.label??tx("ಮುಂದಿನ ನಿಲ್ದಾಣ ಇಲ್ಲ","No remaining stop")}</p>
          {next&&<div className="driver-trip-metrics"><div><time dateTime={next.scheduled}>{time(next.scheduled)}</time><small>{tx("ನಿಗದಿತ ಸಮಯ","Scheduled time")} · IST</small></div>
            <div><strong>{next.riders}</strong><small>{tx("ಈ ನಿಲ್ದಾಣದ ಪ್ರಯಾಣಿಕರು","Riders at this stop")}</small></div></div>}
          <p className="driver-seat-count">{trip.boarded===null?tx("ಆಸನಗಳ ಬಳಕೆ ತಿಳಿದಿಲ್ಲ","Seat use unknown"):tx(`ಸುಮಾರು ${trip.boarded}/${trip.seats} ಆಸನಗಳು`,`About ${trip.boarded} of ${trip.seats} seats`)}</p>
          </div>
          <div className="driver-trip-grid">
            {([
              ["◷","ತಡ ಸೂಚನೆ","Delay notice","#driver-reports","warn"],
              ["⚒","ಬಸ್ ಕೆಟ್ಟಿದೆ","Breakdown","#driver-report-breakdown","warn"],
              ["▦","ಬೋರ್ಡಿಂಗ್ QR ತೆರೆಯಿರಿ","Open boarding QR",null,"primary"],
              ["■","ಪ್ರಯಾಣ ಮುಗಿಸಿ","End trip","#driver-end-trip","neutral"],
            ] as const).map(([glyph,kn,en,href,tone])=>{
              const css=`driver-action driver-trip-tile driver-trip-${tone}`;
              return locked||(!href&&!trip.qrCode)?
                <button key={en} type="button" className={css} disabled>{icon(glyph)} {bilingual(kn,en)}{locked&&icon("🔒")}</button>
                :href?<a key={en} className={css} href={href}>{icon(glyph)} {bilingual(kn,en)}</a>
                :<button key={en} type="button" className={css} disabled={busy} onClick={()=>door(!showDoor)}>{icon(glyph)} {showDoor?bilingual("QR ಮುಚ್ಚಿ","Close boarding QR"):bilingual(kn,en)}</button>;
            })}
          </div>
          {!locked&&showDoor&&trip.qrCode&&<BoardingQr code={trip.qrCode} label={tx("ಬೋರ್ಡಿಂಗ್ QR","Boarding QR")}/>}
          {!locked&&<ol className="driver-stops">{trip.stops.map((stop,i)=><li key={i} data-next={stop===next}>
            <span className="driver-stop-icon" aria-hidden="true">{stop.passed?"✓":stop===next?"➜":"·"}</span>
            <span><strong>{stop.label}</strong> <small>{stop.passed?tx("ದಾಟಿದೆ","Passed"):stop===next?tx("ಮುಂದಿನದು","Next"):tx("ಮುಂದೆ","Later")}</small></span>
            <time dateTime={stop.scheduled}>{time(stop.scheduled)}</time></li>)}</ol>}
        </section>
        {!locked&&<section id="driver-reports"><h2>{tx("ತ್ವರಿತ ವರದಿ","Quick reports")}</h2><p>{tx("ತಡದ ಕಾರಣ ಅಥವಾ ಸಮಸ್ಯೆಯನ್ನು ಆರಿಸಿ.","Choose a delay reason or issue.")}</p>
          <label>{tx("ಐಚ್ಛಿಕ ಚಿತ್ರ · ಜನರಿಲ್ಲದೆ","Optional photo · avoid including people")}
            <input type="file" accept="image/*" capture="environment" onChange={e=>void preparePhoto(e.target.files?.[0])}/></label>
          {reportPhoto&&<p>{tx("ಚಿತ್ರ ಸಿದ್ಧವಾಗಿದೆ · ಆನ್‌ಲೈನ್‌ನಲ್ಲಿ ಮಾತ್ರ","Photo ready · online only")} {action(tx("ತೆಗೆದುಹಾಕಿ","Remove"),"×",()=>setReportPhoto(""))}</p>}
          <div className="driver-row">{reports.map(([kind,reason,kn,en])=>
            <div key={kind+reason} id={kind==="breakdown"?"driver-report-breakdown":undefined}>{action(tx(kn,en),"!",()=>void act("report",{kind,reason:reason||undefined,photo:reportPhoto||undefined}))}</div>)}</div>
        </section>}
        <section className="driver-sos" aria-label={tx("ತುರ್ತು ಸಹಾಯ","SOS")}>
          <button type="button" className="driver-action driver-danger"
            onPointerDown={armSos} onPointerUp={cancelSos} onPointerLeave={cancelSos} onPointerCancel={cancelSos}
            onKeyDown={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();armSos();}}}
            onKeyUp={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();cancelSos();}}}
            onBlur={cancelSos}>{icon("!")} {bilingual("SOS · 2 ಸೆಕೆಂಡ್ ಹಿಡಿಯಿರಿ","Hold 2 seconds to send SOS")}</button>
        </section>
        {!locked&&trip.contact&&<p><a className="driver-action" href={"tel:"+trip.contact}>{icon("☎")} {tx("ಸಾರಿಗೆ ಕಚೇರಿಗೆ ಕರೆ ಮಾಡಿ","Call transport office")}</a></p>}
        {trip.messages.length>0&&<section><h2>{tx("ಕಚೇರಿ ಸಂದೇಶಗಳು","Office messages")}</h2>
          {(locked?trip.messages.slice(0,1):trip.messages).map(message=><div key={message.id}>
            <p>{english?message.body_en:message.body_kn}</p>
            <button type="button" className="driver-action" onClick={()=>speak(message)}>{icon("◖")} {tx("ಧ್ವನಿಯಲ್ಲಿ ಓದಿ","Read aloud")}</button>{" "}
            {!locked&&!message.read&&action(tx("ಸರಿ, ಅರ್ಥವಾಯಿತು","OK, understood"),"✓",()=>void act("ack",{message:message.id}))}
          </div>)}
          {voiceUnavailable&&<p role="status">{tx("ಧ್ವನಿ ಲಭ್ಯವಿಲ್ಲ. ಮೇಲಿನ ಸಂದೇಶವನ್ನು ಓದಿ.","Speech is unavailable. The written message is above.")}</p>}
        </section>}
        {!locked&&<section id="driver-end-trip"><h2>{tx("ಪ್ರಯಾಣ ಮುಗಿಸಿ","End trip")}</h2><form onSubmit={e=>{
          e.preventDefault();const f=new FormData(e.currentTarget),odo=f.get("odometer");
          void act("end",{odometer:odo?Number(odo):undefined,problems:String(f.get("problems")??"")});
        }}>
          <label>{tx("ಓಡೋಮೀಟರ್ (ಐಚ್ಛಿಕ)","Odometer (optional)")}<input type="number" name="odometer" min={0} max={9999999}/></label>
          <label>{tx("ಯಾವುದೇ ಸಮಸ್ಯೆಗಳಿವೆಯೇ?","Any problems?")}<input name="problems" maxLength={240}/></label>
          <button className="driver-action" disabled={busy}>{icon("■")} {tx("ಪ್ರಯಾಣ ಮುಗಿಸಿ","End trip")}</button></form></section>}
      </>}
    </>}
    {view&&!active&&!locked&&<>
      <section data-driver-tour="records"><h2>{tx("ನನ್ನ ದಾಖಲೆಗಳು","My records")}</h2>
        {action(tx(records?"ದಾಖಲೆ ಮುಚ್ಚಿ":"ದಾಖಲೆ ತೆರೆಯಿರಿ",records?"Close records":"Open records"),"▤",()=>void recordsToggle())}
        {records&&<>
          <p>{records.trips.length} {tx("ಪ್ರಯಾಣಗಳು","trips")} · {Math.round(records.trips.reduce((sum,r)=>sum+r.minutes,0)/6)/10} {tx("ಈ ತಿಂಗಳ ಗಂಟೆಗಳು","hours this month")}</p>
          <ul>{records.trips.map((r,i)=><li key={i}>{r.day} · {r.route} · {r.minutes} min</li>)}</ul>
          <ul>{records.reports.map(r=><li key={r.date+r.kind}>{label(r.kind)} · {label(r.state)}</li>)}</ul>
          <ul>{records.documents.map(r=><li key={r.kind}>{label(r.kind)} · {r.expiry}{r.days>=0&&r.days<=30?tx(` · ${r.days} ದಿನಗಳು ಉಳಿದಿವೆ`,` · ${r.days} days remaining`):""}</li>)}</ul>
          <ul>{records.requests.map(r=><li key={r.day+r.kind}>{r.day} · {label(r.kind)} · {label(r.state)}</li>)}</ul>
        </>}
      </section>
      <section data-driver-tour="leave"><h2>{tx("ರಜೆ ಅಥವಾ ಪಾಳಿ ಬದಲಾವಣೆ","Leave or swap")}</h2><form onSubmit={e=>void leaveForm(e)}>
        <label>{tx("ದಿನಾಂಕ","Date")}<input name="day" type="date" required /></label>
        <label>{tx("ವಿನಂತಿ","Request")}<select name="kind"><option value="leave">{tx("ರಜೆ","Leave")}</option><option value="swap">{tx("ಬದಲಿ ಚಾಲಕರೊಂದಿಗೆ ಬದಲಾವಣೆ","Swap with backup driver")}</option></select></label>
        <button className="driver-action">{icon("➜")} {tx("ಕಚೇರಿಗೆ ಕಳುಹಿಸಿ","Send to office")}</button>
      </form></section>
    </>}
    {view&&!locked&&<button type="button" className="driver-action" data-driver-tour="lock" disabled={busy}
      onClick={()=>{if(queueTag.current){setPending(queueTag.current,[]);keepTour(queueTag.current,null);}void post({operation:"lock"}).then(refresh);}}>
      {icon("▣")} {tx("ಫೋನ್ ಲಾಕ್ ಮಾಡಿ","Lock this phone")}
    </button>}
    {tourShown&&<Walkthrough steps={tourSteps} save={closeTour} words={tourWords[english?"en":"kn"]}/>}
  </main>;
}
