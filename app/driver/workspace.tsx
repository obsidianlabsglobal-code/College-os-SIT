"use client";
import {StreetMap} from "../experience/street-map";
import { clockTime } from "../../lib/time-format";
import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore,type FormEvent,type ReactNode} from "react";
import {Walkthrough,type TourOutcome,type TourWords} from "../experience/walkthrough";
import {driverPhoneTour} from "../../lib/guide-content";
import {BoardingQr} from "../transport/board/qr";
import type {driverOwnRecords} from "../../lib/transport/driver-office";
import {transportLabel} from "../../lib/transport/display-labels";
import type {DriverView} from "../../lib/transport/driver-workspace";
import type {DriverTodayTrip} from "../../lib/transport/driver-today-trips";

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
// The four one-tap problems on the Report a problem panel (accident split by injury, as the office needs to know).
// They reuse the existing quick-report kinds, so riders, parents and the office hear about them as before.
const mainReports=[
  ["driver_delayed","other","⏱","ತಡವಾಗಿದೆ","Late"],["heavy_traffic","traffic","🚦","ಟ್ರಾಫಿಕ್","Traffic"],
  ["breakdown","","🔧","ಬಸ್ ಕೆಟ್ಟಿದೆ","Breakdown"],["accident_no_injuries","","⚠","ಅಪಘಾತ · ಯಾರಿಗೂ ಗಾಯವಿಲ್ಲ","Accident · no one hurt"],
  ["accident_injury","","🚑","ಅಪಘಾತ · ಗಾಯವಾಗಿದೆ","Accident · someone hurt"],
] as const;
const otherReports=[
  ["weather_flooding","rain","ಮಳೆ","Rain"],["road_block","road_block","ರಸ್ತೆ ತಡೆ","Road block"],
  ["driver_delayed","waiting_at_stop","ನಿಲ್ದಾಣದಲ್ಲಿ ಕಾಯುತ್ತಿದೆ","Waiting at stop"],["puncture","","ಪಂಕ್ಚರ್","Puncture"],
  ["fuel","","ಇಂಧನ ಸಮಸ್ಯೆ","Fuel"],["route_diverted","","ಮಾರ್ಗ ಬದಲಾವಣೆ","Diversion"],
] as const;
type Command={id:string;trip:string;operation:string;[key:string]:unknown};
type Pending={issuedAt:number;action:Command};
type Panel="problem"|"emergency"|"trips"|"more"|"checks"|"end";

// The NEXUS Driver Android app (android/) puts this bridge on the page. It sends the bus location from a foreground
// service, so it keeps going with the screen off; the page then does not send from the browser.
type AppBridge={isApp():boolean;startTracking(trip:string):void;stopTracking():void;status():string;
  requestPermissions():void;openBatterySettings():void;setReminders(json:string):void};
type AppStatus={sending:boolean;gps:boolean;permission:"granted"|"foreground-only"|"denied";lastSentAt:string|null;lastResult:string|null;
  batteryPct:number|null;charging:boolean;ignoringBatteryOptimisations:boolean;locationOn?:boolean;running?:boolean};
type BatteryLike={level:number;charging:boolean;addEventListener(t:string,f:()=>void):void;removeEventListener(t:string,f:()=>void):void};
let detectedBridge:AppBridge|null|undefined;
function appBridge(){
  if(detectedBridge!==undefined)return detectedBridge;
  try{
    const b=(window as unknown as {NexusDriverApp?:AppBridge}).NexusDriverApp;
    detectedBridge=b&&typeof b.isApp==="function"&&b.isApp()===true?b:null;
  }catch{detectedBridge=null;}
  return detectedBridge;
}
const unchanging=()=>()=>undefined;
function watchOnline(change:()=>void){
  window.addEventListener("online",change);window.addEventListener("offline",change);
  return()=>{window.removeEventListener("online",change);window.removeEventListener("offline",change);};
}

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
const icon=(glyph:string)=><span aria-hidden="true" className="driver-icon">{glyph}</span>;
/** Kannada and English together, both large: for the few things on the main screen. */
const both=(kn:string,en:string)=><span className="driver-both"><span lang="kn-IN">{kn}</span><span lang="en-IN">{en}</span></span>;

export function DriverConsole(){
  const [english,language]=useState(false),[enrolled,enroll]=useState<boolean|null>(null);
  const [view,setView]=useState<DriverView>(null),[reachable,online]=useState(true),[status,setStatus]=useState("");
  const [busy,busySet]=useState(false),[now,setNow]=useState(0);
  const [panel,setPanel]=useState<Panel|null>(null);
  const [showDoor,door]=useState(false);
  const [reportPhoto,setReportPhoto]=useState("");
  const [reachNote,setReachNote]=useState<{stop:string;kind:"offline"|"unavailable"}|null>(null);
  const [records,showRecords]=useState<Awaited<ReturnType<typeof driverOwnRecords>>|null>(null);
  const [today,setToday]=useState<DriverTodayTrip[]|null>(null);
  const [holiday,setHoliday]=useState<string|null>(null);
  const [voiceUnavailable,setVoiceUnavailable]=useState(false);
  const [checksDone,updateChecks]=useState<Record<string,boolean>>({});
  const sosTimer=useRef<ReturnType<typeof setTimeout>|null>(null), syncLock=useRef(false), queueTag=useRef("");
  const [tourClosedFor,closeTourFor]=useState(""), tourChoice=useRef<{tag:string;outcome:TourOutcome}|null>(null), tourSending=useRef(false);
  const bridge=useSyncExternalStore(unchanging,appBridge,()=>null);
  const onLine=useSyncExternalStore(watchOnline,()=>navigator.onLine,()=>true);
  const [appStatus,setAppStatus]=useState<AppStatus|null>(null);
  const [webBattery,setWebBattery]=useState<{pct:number;charging:boolean}|null>(null);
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
  const signedIn=Boolean(view);
  // Today's trips (read only) for the list and the app's reminders; refreshed every minute while signed in.
  const loadToday=useCallback(async()=>{
    try{
      const r=await fetch(endpoint+"?today=1",{cache:"no-store"});
      if(!r.ok)return;
      const data=await r.json();
      if(Array.isArray(data?.trips)){setToday(data.trips);setHoliday(typeof data.holiday==="string"?data.holiday:null);}
    }catch{/* keep the last list */}
  },[]);
  useEffect(()=>{
    if(!signedIn)return;
    const first=setTimeout(()=>void loadToday(),0),timer=setInterval(()=>void loadToday(),60_000);
    return()=>{clearTimeout(first);clearInterval(timer);};
  },[signedIn,loadToday]);
  // The app's own status (sending, GPS, permission, battery) every 3 seconds.
  useEffect(()=>{
    if(!bridge)return;
    const read=()=>{try{const s=JSON.parse(bridge.status());if(s&&typeof s==="object"&&"sending" in s)setAppStatus(s as AppStatus);}catch{/* keep the last status */}};
    const first=setTimeout(read,0),timer=setInterval(read,3000);
    return()=>{clearTimeout(first);clearInterval(timer);};
  },[bridge]);
  // Battery in a plain browser, where the browser offers it.
  useEffect(()=>{
    if(bridge)return;
    const nav=navigator as Navigator&{getBattery?:()=>Promise<BatteryLike>};
    if(typeof nav.getBattery!=="function")return;
    let battery:BatteryLike|null=null,stopped=false;
    const read=()=>{if(battery&&!stopped)setWebBattery({pct:Math.round(battery.level*100),charging:battery.charging});};
    void nav.getBattery().then(b=>{battery=b;read();b.addEventListener("levelchange",read);b.addEventListener("chargingchange",read);}).catch(()=>undefined);
    return()=>{stopped=true;battery?.removeEventListener("levelchange",read);battery?.removeEventListener("chargingchange",read);};
  },[bridge]);
  // While this driver's live trip runs, the bus position comes from this phone: from the app's background service when
  // the NEXUS Driver app is in use, otherwise from the page itself (the screen has to stay on then).
  const [locationState,setLocationState]=useState<"waiting"|"sharing"|"denied"|"unavailable">("waiting");
  const [webSentAt,setWebSentAt]=useState(0),[sendFailed,setSendFailed]=useState(false);
  const liveTrip=active&&trip&&!trip.simulated?trip.id:"";
  // Stop the app's sender only when the server says the trip is over or this phone is locked out; a passing server error
  // (no answer yet) leaves it running.
  const stopWanted=!liveTrip&&(view!==null||enrolled!==null);
  const tracked=useRef(""),lastStart=useRef(0);
  useEffect(()=>{
    if(!bridge)return;
    if(liveTrip){
      const restart=appStatus!==null&&appStatus.running===false&&appStatus.permission!=="denied"&&Date.now()-lastStart.current>15_000;
      if(tracked.current!==liveTrip||restart){tracked.current=liveTrip;lastStart.current=Date.now();bridge.startTracking(liveTrip);}
    }else if(stopWanted&&(tracked.current||appStatus?.running)){tracked.current="";bridge.stopTracking();}
  },[bridge,liveTrip,stopWanted,appStatus]);
  useEffect(()=>{
    if(!liveTrip||bridge)return;
    void Promise.resolve().then(()=>setWebSentAt(0)); // a new trip starts with no location sent yet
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
        const ok=Boolean(body&&["accepted","duplicate-or-old","quarantined","rate-limited"].includes(body.result));
        if(!stopped){setLocationState(ok?"sharing":"waiting");setSendFailed(false);if(ok)setWebSentAt(Date.now());}
      }catch{if(!stopped){setLocationState("waiting");setSendFailed(true);}}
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
    return()=>{stopped=true;setLocationState("waiting");setSendFailed(false);clearInterval(timer);document.removeEventListener("visibilitychange",visible);void wake?.release().catch(()=>undefined);};
  },[liveTrip,bridge]);
  // The app's 15 and 5 minute reminders for today's trips that have not started.
  const todayList=useMemo<DriverTodayTrip[]>(()=>today??(trip?[{id:trip.id,route:trip.route,departure:trip.departure,
    state:trip.state as DriverTodayTrip["state"],simulated:trip.simulated}]:[]),[today,trip]);
  const vehicle=trip?.vehicle??"";
  const reminderJson=useMemo(()=>JSON.stringify(todayList.filter(t=>t.state==="scheduled").map(t=>({tripId:t.id,startsAt:t.departure,
    label:[vehicle,t.route,clockTime(t.departure)].filter(Boolean).join(" · ")}))),[todayList,vehicle]);
  useEffect(()=>{if(bridge&&signedIn)bridge.setReminders(reminderJson);},[bridge,signedIn,reminderJson]);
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
      setStatus(result);
      if(result==="sent"){
        if(operation==="report")setReportPhoto("");
        if(operation==="check"||operation==="end"||operation==="report")setPanel(null);
        await refresh();
      }
    }finally{busySet(false);}
  }
  // "Bus reached this stop". Sent straight away (never queued: it is only useful now). The server part may not be live
  // yet, so a refusal shows a gentle note and the trip carries on.
  async function reached(stop:{id?:unknown;label:string}){
    if(!trip||busy)return;
    if(typeof stop.id!=="string"||!stop.id){setReachNote({stop:stop.label,kind:"unavailable"});return;}
    busySet(true);
    try{
      const r=await fetch(endpoint,{method:"POST",cache:"no-store",headers:{"content-type":"application/json"},
        body:JSON.stringify({id:crypto.randomUUID(),trip:trip.id,operation:"reached",stopId:stop.id})});
      if(r.ok){setReachNote(null);setStatus("sent");await refresh();}
      else setReachNote({stop:stop.label,kind:r.status>=500?"offline":"unavailable"});
    }catch{setReachNote({stop:stop.label,kind:"offline"});}
    finally{busySet(false);}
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
  const next=trip?.stops.find(s=>!s.passed) as (NonNullable<typeof trip>["stops"][number]&{id?:unknown})|undefined;
  const completed=trip?.checked?9:Object.keys(checksDone).length;
  const time=(v:string)=>clockTime(v);
  const bilingual=(kn:string,en:string)=><span className="driver-action-label">{tx(kn,en)}{!english&&<small lang="en-IN">{en}</small>}</span>;
  function action(label:string,glyph:string,onClick:()=>void,child?:ReactNode,tour?:string){
    return <button type="button" className="driver-action" data-driver-tour={tour} disabled={busy||Boolean(locked)} onClick={onClick}>{icon(glyph)} {label}{child}</button>;
  }
  // Panels other than Emergency close while the bus moves; Emergency (call the office) always stays.
  const open=locked&&panel!=="emergency"?null:panel;
  const toggle=(p:Panel)=>setPanel(current=>current===p?null:p);

  // Big, plain warnings: location off, no internet, low battery, and a stale location during a live trip.
  const battery=bridge?(appStatus&&appStatus.batteryPct!==null?{pct:appStatus.batteryPct,charging:appStatus.charging}:null):webBattery;
  const sentAt=bridge?(appStatus?.lastSentAt?Date.parse(appStatus.lastSentAt):0):webSentAt;
  const sending=Boolean(liveTrip)&&(bridge?Boolean(appStatus?.sending):locationState==="sharing"&&!trip?.gpsMissing);
  const warnings:{key:string;glyph:string;kn:string;en:string;fix?:ReactNode}[]=[];
  if(bridge&&appStatus){
    if(appStatus.permission==="denied")warnings.push({key:"location",glyph:"📍",kn:"ಸ್ಥಳಕ್ಕೆ ಅನುಮತಿ ಇಲ್ಲ. ಬಸ್ ಸ್ಥಳ ಹೋಗುವುದಿಲ್ಲ.",en:"Location is not allowed. The bus location cannot go.",
      fix:<button type="button" className="driver-action" onClick={()=>bridge.requestPermissions()}>{icon("📍")} {both("ಅನುಮತಿಸಿ","Allow")}</button>});
    else if(appStatus.locationOn===false||(liveTrip&&!appStatus.gps))warnings.push({key:"location",glyph:"📍",kn:"ಸ್ಥಳ (GPS) ಆಫ್ ಆಗಿದೆ ಅಥವಾ ಸಿಗುತ್ತಿಲ್ಲ. ಆನ್ ಮಾಡಿ.",en:"Location (GPS) is off or not found. Turn it on."});
  }else if(liveTrip&&(locationState==="denied"||locationState==="unavailable")){
    warnings.push(locationState==="denied"
      ?{key:"location",glyph:"📍",kn:"ಸ್ಥಳಕ್ಕೆ ಅನುಮತಿ ಇಲ್ಲ. ಬ್ರೌಸರ್ ಸೆಟ್ಟಿಂಗ್‌ನಲ್ಲಿ ಈ ಸೈಟ್‌ಗೆ ಸ್ಥಳ ಅನುಮತಿಸಿ.",en:"Location is blocked. Allow location for this site in the browser settings."}
      :{key:"location",glyph:"📍",kn:"ಈ ಫೋನ್ ಸ್ಥಳವನ್ನು ನೀಡುತ್ತಿಲ್ಲ.",en:"This phone cannot give its location."});
  }
  if(!onLine||!reachable||(liveTrip&&(bridge?appStatus?.lastResult==="offline":sendFailed)))
    warnings.push({key:"internet",glyph:"📶",kn:"ಇಂಟರ್ನೆಟ್ ಇಲ್ಲ. ಮೊಬೈಲ್ ಡೇಟಾ ಆನ್ ಮಾಡಿ.",en:"No internet. Turn on mobile data."});
  if(battery&&battery.pct<20&&!battery.charging)
    warnings.push({key:"battery",glyph:"🔋",kn:`ಬ್ಯಾಟರಿ ಕಡಿಮೆ (${battery.pct}%). ಫೋನ್ ಚಾರ್ಜ್‌ಗೆ ಹಾಕಿ.`,en:`Battery low (${battery.pct}%). Put the phone on charge.`});
  if(liveTrip&&now>0){
    if(sentAt>0&&now-sentAt>60_000){const minutes=Math.max(1,Math.floor((now-sentAt)/60_000));
      warnings.push({key:"stale",glyph:"⏱",kn:`ಕೊನೆಯ ಸ್ಥಳ ${minutes} ನಿಮಿಷದ ಹಿಂದೆ ಹೋಗಿದೆ.`,en:`Last location sent ${minutes} min ago.`});}
    else if(!sentAt&&trip?.gpsMissing)warnings.push({key:"stale",glyph:"⏱",kn:"ಬಸ್ ಸ್ಥಳ ಕಚೇರಿಗೆ ತಲುಪುತ್ತಿಲ್ಲ.",en:"The bus location is not reaching the office."});
  }
  const showSetup=Boolean(bridge&&appStatus&&!locked&&(appStatus.permission!=="granted"||!appStatus.ignoringBatteryOptimisations));
  const showChecks=Boolean(trip&&!active&&(open==="checks"||open==="more"||tourShown));
  const showMore=open==="more"||tourShown;
  const tools:[Panel,string,string,string,boolean][]=[
    ["problem","⚠","ಸಮಸ್ಯೆ ತಿಳಿಸಿ","Report a problem",locked],["emergency","🆘","ತುರ್ತು","Emergency",false],
    ["trips","🕘","ಇಂದಿನ ಪ್ರಯಾಣಗಳು","Today’s trips",locked],["more","☰","ಇನ್ನಷ್ಟು","More",locked],
  ];
  const tripState=(t:DriverTodayTrip)=>t.state==="active"?tx("ನಡೆಯುತ್ತಿದೆ","On trip"):t.state==="completed"?tx("ಮುಗಿದಿದೆ","Done")
    :t.state==="cancelled"?tx("ರದ್ದಾಗಿದೆ","Cancelled"):tx("ಮುಂದೆ","Later");
  return <main id="main" className="driver-console" data-trip-state={active?"on-trip":"ready"} data-locked={active&&locked||undefined} lang={english?"en-IN":"kn-IN"}>
    <header className="driver-row driver-top"><div><p>{tx("ಸಾರಿಗೆ ಸೇವೆ","Transport service")}</p><h1>NEXUS Driver</h1></div>
      {!locked&&action(tx("English","ಕನ್ನಡ"),"◉",()=>language(!english),undefined,"language")}
    </header>
    <p role="status" aria-live="polite">{status==="sent"?tx("✓ ಕಳುಹಿಸಲಾಗಿದೆ","✓ Sent"):status==="queued"?tx("ಸಂಪರ್ಕ ಕಾಯುತ್ತಿದೆ. ಇನ್ನೂ ಕಳುಹಿಸಿಲ್ಲ.","Waiting for connection. Not sent."):
      status==="rejected"?tx("ಕಳುಹಿಸಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ. ಸಾರಿಗೆ ಕಚೇರಿಯನ್ನು ಸಂಪರ್ಕಿಸಿ.","Could not send. Contact the transport office."):null}</p>
    {warnings.length>0&&<div className="driver-alerts" role="status">{warnings.map(w=><div key={w.key} className="driver-alert" data-alert={w.key}>
      {icon(w.glyph)}{both(w.kn,w.en)}{w.fix}</div>)}</div>}
    {showSetup&&appStatus&&<section className="driver-setup" aria-labelledby="driver-setup-title">
      <h2 id="driver-setup-title">{both("ಒಮ್ಮೆ ಮಾತ್ರ ಮಾಡಿ","One-time setup")}</h2>
      <p>{tx("ಪರದೆ ಆಫ್ ಆದರೂ ಬಸ್ ಸ್ಥಳ ಹೋಗಲು ಇವೆರಡನ್ನೂ ಅನುಮತಿಸಿ.","Allow both so the bus location keeps going with the screen off.")}</p>
      {appStatus.permission!=="granted"&&<button type="button" className="driver-action driver-wide" onClick={()=>bridge?.requestPermissions()}>
        {icon("📍")} {both("ಸ್ಥಳ: ಯಾವಾಗಲೂ ಅನುಮತಿಸಿ","Allow location all the time")}</button>}
      {!appStatus.ignoringBatteryOptimisations&&<button type="button" className="driver-action driver-wide" onClick={()=>bridge?.openBatterySettings()}>
        {icon("🔋")} {both("ಬ್ಯಾಟರಿ ಅನುಮತಿಸಿ","Allow battery")}</button>}
    </section>}
    {!bridge&&!locked&&<p className="driver-get-app"><a href="/driver/get-app">{icon("📲")} <span>{tx("ಪರದೆ ಆಫ್ ಆದರೂ ಬಸ್ ಸ್ಥಳ ಹೋಗಲು NEXUS Driver ಆ್ಯಪ್ ಹಾಕಿಕೊಳ್ಳಿ",
      "Get the NEXUS Driver app so the bus keeps sending with the screen off")}{!english&&<small lang="en-IN">Get the NEXUS Driver app so the bus keeps sending with the screen off</small>}</span></a></p>}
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
    {view&&!trip&&<section><h2>{tx("ಇಂದು","Today")}</h2><p>{holiday?tx(`ಇಂದು ಬಸ್ ಇಲ್ಲ: ${holiday}`,`No buses today: ${holiday}`):tx("ನಿಮ್ಮ ಬಸ್‌ಗೆ ಯಾವುದೇ ಸೇವೆ ನಿಗದಿಯಾಗಿಲ್ಲ.","No assigned duty for this bus today.")}</p></section>}
    {trip&&<>
      <section className="driver-duty driver-home" aria-label={tx("ಇಂದಿನ ಸೇವೆ","Today’s duty")}>
        <p className="driver-kicker">{active?tx("ಪ್ರಯಾಣ ನಡೆಯುತ್ತಿದೆ","On trip"):tx("ಇಂದಿನ ಸೇವೆ","Today’s duty")}</p>
        <p className="driver-bus"><span aria-hidden="true">🚌</span> <strong>{trip.vehicle}</strong></p>
        <p className="driver-route">{trip.route}</p>
        <p className="driver-when">{tx("ಆರಂಭ","Starts")} <time dateTime={trip.departure}>{time(trip.departure)}</time>{trip.simulated&&tx(" · ಕಲ್ಪಿತ ಪರೀಕ್ಷೆ"," · Simulation")}</p>
        {!active&&now>0&&Date.parse(trip.departure)>=now&&Date.parse(trip.departure)-now<=900000&&
          <p className="driver-ready" role="status">{tx("ಸಿದ್ಧರಾಗಿ · 15 ನಿಮಿಷದ ಒಳಗೆ ಆರಂಭ","Get ready · starts within 15 minutes")}</p>}
      </section>
      <p className="driver-pill" role="status" data-sending={!liveTrip?"idle":sending?"yes":"no"}>
        {!active?<>{icon("⏸")}{both("ಪ್ರಯಾಣ ಆರಂಭಿಸಿದಾಗ ಸ್ಥಳ ಹೋಗುತ್ತದೆ","Location goes when the trip starts")}</>
          :trip.simulated?<>{icon("🧪")}{both("ಕಲ್ಪಿತ ಪರೀಕ್ಷೆ · ಸ್ಥಳ ಹೋಗುವುದಿಲ್ಲ","Simulation · no location sent")}</>
          :sending?<>{icon("📡")}{both("ಸ್ಥಳ ಕಳುಹಿಸಲಾಗುತ್ತಿದೆ","Sending location")}</>
          :<>{icon("⛔")}{both("ಕಳುಹಿಸುತ್ತಿಲ್ಲ","Not sending")}</>}
      </p>
      {locked&&<p className="driver-warn driver-lockbar"><span aria-hidden="true">🔒</span> {tx("ನಿಯಂತ್ರಣಗಳು ಲಾಕ್ ಆಗಿವೆ. ಸುರಕ್ಷಿತವಾಗಿ ನಿಲ್ಲಿಸಿ.","Controls locked. Stop safely to use other controls.")}</p>}
      {!active?<button type="button" className="driver-action driver-big driver-go" disabled={busy||locked}
          onClick={()=>trip.checked?void act("start"):setPanel("checks")}>
          {trip.checked?<>{icon("▶")}{both("ಪ್ರಯಾಣ ಆರಂಭಿಸಿ","Start trip")}</>:<>{icon("✓")}{both("ಮೊದಲು ಬಸ್ ಪರಿಶೀಲನೆ","Check the bus first")}</>}
        </button>
        :<button type="button" className="driver-action driver-big driver-end" disabled={busy||locked} aria-expanded={open==="end"} aria-controls="driver-end-trip"
          onClick={()=>toggle("end")}>{icon(locked?"🔒":"■")}{both("ಪ್ರಯಾಣ ಮುಗಿಸಿ","End trip")}</button>}
      {active&&open==="end"&&<section id="driver-end-trip" className="driver-panel" aria-labelledby="driver-end-title">
        <h2 id="driver-end-title">{both("ಪ್ರಯಾಣ ಈಗ ಮುಗಿಸಬೇಕೇ?","End this trip now?")}</h2>
        <form onSubmit={e=>{
          e.preventDefault();const f=new FormData(e.currentTarget),odo=f.get("odometer");
          void act("end",{odometer:odo?Number(odo):undefined,problems:String(f.get("problems")??"")});
        }}>
          <details className="driver-optional"><summary>{tx("ಓಡೋಮೀಟರ್ ಅಥವಾ ಸಮಸ್ಯೆ ಬರೆಯಿರಿ (ಬೇಕಾದರೆ ಮಾತ್ರ)","Add odometer or a problem (only if needed)")}</summary>
            <label>{tx("ಓಡೋಮೀಟರ್ (ಐಚ್ಛಿಕ)","Odometer (optional)")}<input type="number" name="odometer" min={0} max={9999999}/></label>
            <label>{tx("ಯಾವುದೇ ಸಮಸ್ಯೆಗಳಿವೆಯೇ?","Any problems?")}<input name="problems" maxLength={240}/></label>
          </details>
          <div className="driver-pair">
            <button className="driver-action driver-big driver-end" disabled={busy}>{icon("■")}{both("ಹೌದು, ಮುಗಿಸಿ","Yes, end trip")}</button>
            <button type="button" className="driver-action driver-big driver-quiet" onClick={()=>setPanel(null)}>{icon("✕")}{both("ಬೇಡ","No")}</button>
          </div>
        </form>
      </section>}
      {active&&next&&<button type="button" className="driver-action driver-big driver-reached" disabled={busy||locked} onClick={()=>void reached(next)}>
        {icon("📍")}{both(`ತಲುಪಿದೆ: ${next.label}`,`Reached: ${next.label}`)}<time className="driver-reached-time" dateTime={next.scheduled}>{time(next.scheduled)}</time>
      </button>}
      {active&&next&&reachNote?.stop===next.label&&<p className="driver-note" role="status">{reachNote.kind==="offline"
        ?tx("ಇಂಟರ್ನೆಟ್ ಇಲ್ಲ. ತಲುಪಿದ್ದನ್ನು ಈಗ ಕಳುಹಿಸಲು ಆಗಲಿಲ್ಲ. ಪ್ರಯಾಣ ಮುಂದುವರಿಸಿ.","No internet, so this stop was not marked. Carry on with the trip.")
        :tx("ಈ ನಿಲ್ದಾಣವನ್ನು ಈಗ ಗುರುತಿಸಲು ಆಗಲಿಲ್ಲ. ಪ್ರಯಾಣ ಮುಂದುವರಿಸಿ.","This stop could not be marked right now. Carry on with the trip.")}</p>}
    </>}
    {view&&<nav className="driver-tools" aria-label={tx("ಇತರ ಆಯ್ಕೆಗಳು","Other options")}>{tools.map(([key,glyph,kn,en,off])=>
      <button key={key} type="button" className="driver-action driver-tool" data-tool={key} disabled={off||busy&&key!=="emergency"}
        aria-expanded={open===key} aria-controls={"driver-panel-"+key} onClick={()=>toggle(key)}>
        <span aria-hidden="true" className="driver-tool-icon">{off?"🔒":glyph}</span>{bilingual(kn,en)}</button>)}
    </nav>}
    {open==="problem"&&<section id="driver-panel-problem" className="driver-panel" aria-labelledby="driver-problem-title">
      <h2 id="driver-problem-title">{both("ಸಮಸ್ಯೆ ತಿಳಿಸಿ","Report a problem")}</h2>
      {!active&&<p>{tx("ಪ್ರಯಾಣ ಆರಂಭಿಸಿದ ನಂತರ ಇಲ್ಲಿಂದ ತಿಳಿಸಬಹುದು. ತುರ್ತು ಇದ್ದರೆ ಕಚೇರಿಗೆ ಕರೆ ಮಾಡಿ.","You can report from here after Start trip. In an emergency, call the office.")}</p>}
      <div className="driver-report-grid">{mainReports.map(([kind,reason,glyph,kn,en])=>
        <button key={kind+reason} type="button" className="driver-action driver-report" data-kind={kind} disabled={busy||!active||locked}
          onClick={()=>void act("report",{kind,reason:reason||undefined,photo:reportPhoto||undefined})}>{icon(glyph)}{both(kn,en)}</button>)}</div>
      <details className="driver-optional"><summary>{tx("ಬೇರೆ ಕಾರಣ ಅಥವಾ ಚಿತ್ರ","Other reasons or a photo")}</summary>
        <div className="driver-row">{otherReports.map(([kind,reason,kn,en])=>
          <div key={kind+reason}><button type="button" className="driver-action" disabled={busy||!active||locked}
            onClick={()=>void act("report",{kind,reason:reason||undefined,photo:reportPhoto||undefined})}>{icon("!")} {bilingual(kn,en)}</button></div>)}</div>
        <label>{tx("ಚಿತ್ರ (ಬೇಕಾದರೆ ಮಾತ್ರ) · ಜನರ ಚಿತ್ರ ಬೇಡ","Photo (only if needed) · no people in it")}
          <input type="file" accept="image/*" capture="environment" onChange={e=>void preparePhoto(e.target.files?.[0])}/></label>
        {reportPhoto&&<p>{tx("ಚಿತ್ರ ಸಿದ್ಧವಾಗಿದೆ · ಆನ್‌ಲೈನ್‌ನಲ್ಲಿ ಮಾತ್ರ","Photo ready · online only")} {action(tx("ತೆಗೆದುಹಾಕಿ","Remove"),"×",()=>setReportPhoto(""))}</p>}
      </details>
    </section>}
    {open==="emergency"&&<section id="driver-panel-emergency" className="driver-panel driver-emergency" aria-labelledby="driver-emergency-title">
      <h2 id="driver-emergency-title">{both("ತುರ್ತು","Emergency")}</h2>
      {trip?.contact?<a className="driver-action driver-big driver-call" href={"tel:"+trip.contact}>{icon("☎")}{both("ಸಾರಿಗೆ ಕಚೇರಿಗೆ ಕರೆ ಮಾಡಿ","Call the transport office")}</a>
        :<p>{tx("ಕಚೇರಿಯ ಫೋನ್ ಸಂಖ್ಯೆ ಇಲ್ಲಿ ಇಲ್ಲ. ನಿಮ್ಮ ಫೋನ್‌ನ ಕಾಂಟ್ಯಾಕ್ಟ್‌ನಿಂದ ಕಚೇರಿಗೆ ಕರೆ ಮಾಡಿ.","The office number is not shown here. Call the office from your phone’s contacts.")}</p>}
      <p>{active?tx("ಕೆಳಗಿನ ಕೆಂಪು SOS ಬಟನ್ ಅನ್ನು 2 ಸೆಕೆಂಡ್ ಒತ್ತಿ ಹಿಡಿಯಿರಿ. ಕಚೇರಿಗೆ ತಕ್ಷಣ ತಿಳಿಯುತ್ತದೆ.","Hold the red SOS button at the bottom for 2 seconds. The office is told at once.")
        :tx("ಪ್ರಯಾಣದ ಸಮಯದಲ್ಲಿ ಕೆಳಗೆ ಕೆಂಪು SOS ಬಟನ್ ಇರುತ್ತದೆ.","During a trip a red SOS button stays at the bottom of the screen.")}</p>
    </section>}
    {open==="trips"&&<section id="driver-panel-trips" className="driver-panel" aria-labelledby="driver-trips-title">
      <h2 id="driver-trips-title">{both("ಇಂದಿನ ಪ್ರಯಾಣಗಳು","Today’s trips")}</h2>
      {todayList.length?<ol className="driver-today">{todayList.map(t=><li key={t.id} data-state={t.state} data-current={t.id===trip?.id||undefined}>
        <time dateTime={t.departure}>{time(t.departure)}</time><span><strong>{t.route}</strong><small>{tripState(t)}</small></span></li>)}</ol>
        :<p>{holiday?tx(`ಇಂದು ಬಸ್ ಇಲ್ಲ: ${holiday}`,`No buses today: ${holiday}`):tx("ಇಂದು ಯಾವುದೇ ಪ್ರಯಾಣ ಇಲ್ಲ.","No trips today.")}</p>}
      {active&&trip&&<><h3>{tx("ನಿಲ್ದಾಣಗಳು","Stops")}</h3><ol className="driver-stops">{trip.stops.map((stop,i)=><li key={i} data-next={stop===next}>
        <span className="driver-stop-icon" aria-hidden="true">{stop.passed?"✓":stop===next?"➜":"·"}</span>
        <span><strong>{stop.label}</strong> <small>{stop.passed?tx("ದಾಟಿದೆ","Passed"):stop===next?tx("ಮುಂದಿನದು","Next"):tx("ಮುಂದೆ","Later")}</small></span>
        <time dateTime={stop.scheduled}>{time(stop.scheduled)}</time></li>)}</ol>
        <StreetMap tiles={view?.tiles??null} label={tx("ಬಸ್ ಮಾರ್ಗದ ನಕ್ಷೆ","Bus route map")} stops={trip.stops.map(x=>({id:x.id,label:x.label,lat:x.lat??null,lon:x.lon??null,mine:x===next}))}/>
        <p className="driver-seat-count">{trip.boarded===null||trip.seats===null?tx("ಆಸನಗಳ ಬಳಕೆ ತಿಳಿದಿಲ್ಲ","Seat use unknown"):tx(`ಸುಮಾರು ${trip.boarded}/${trip.seats} ಆಸನಗಳು`,`About ${trip.boarded} of ${trip.seats} seats`)}</p></>}
    </section>}
    {showChecks&&trip&&<section className="driver-checklist driver-panel" id="driver-panel-checks"><div className="driver-row driver-section-title"><div><p className="driver-kicker">{tx("ಸುರಕ್ಷತೆ","Safety first")}</p><h2>{tx("ಪ್ರಯಾಣದ ಮುಂಚಿನ ಪರಿಶೀಲನೆ","Pre-trip check")}</h2></div>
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
    </section>}
    {showMore&&view&&<section id="driver-panel-more" className="driver-panel" aria-label={tx("ಇನ್ನಷ್ಟು","More")}>
      {active&&trip&&<div className="driver-more-item"><h2>{tx("ಬೋರ್ಡಿಂಗ್ QR","Boarding QR")}</h2>
        <button type="button" className="driver-action" disabled={busy||!trip.qrCode} onClick={()=>door(!showDoor)}>{icon("▦")} {showDoor?bilingual("QR ಮುಚ್ಚಿ","Close boarding QR"):bilingual("ಬೋರ್ಡಿಂಗ್ QR ತೆರೆಯಿರಿ","Open boarding QR")}</button>
        {showDoor&&trip.qrCode&&<BoardingQr code={trip.qrCode} label={tx("ಬೋರ್ಡಿಂಗ್ QR","Boarding QR")}/>}</div>}
      {!active&&<>
        <div className="driver-more-item" data-driver-tour="records"><h2>{tx("ನನ್ನ ದಾಖಲೆಗಳು","My records")}</h2>
          {action(tx(records?"ದಾಖಲೆ ಮುಚ್ಚಿ":"ದಾಖಲೆ ತೆರೆಯಿರಿ",records?"Close records":"Open records"),"▤",()=>void recordsToggle())}
          {records&&<>
            <p>{records.trips.length} {tx("ಪ್ರಯಾಣಗಳು","trips")} · {Math.round(records.trips.reduce((sum,r)=>sum+r.minutes,0)/6)/10} {tx("ಈ ತಿಂಗಳ ಗಂಟೆಗಳು","hours this month")}</p>
            <ul>{records.trips.map((r,i)=><li key={i}>{r.day} · {r.route} · {r.minutes} min</li>)}</ul>
            <ul>{records.reports.map(r=><li key={r.date+r.kind}>{label(r.kind)} · {label(r.state)}</li>)}</ul>
            <ul>{records.documents.map(r=><li key={r.kind}>{label(r.kind)} · {r.expiry}{r.days>=0&&r.days<=30?tx(` · ${r.days} ದಿನಗಳು ಉಳಿದಿವೆ`,` · ${r.days} days remaining`):""}</li>)}</ul>
            <ul>{records.requests.map(r=><li key={r.day+r.kind}>{r.day} · {label(r.kind)} · {label(r.state)}</li>)}</ul>
          </>}
        </div>
        <div className="driver-more-item" data-driver-tour="leave"><h2>{tx("ರಜೆ ಅಥವಾ ಪಾಳಿ ಬದಲಾವಣೆ","Leave or swap")}</h2><form onSubmit={e=>void leaveForm(e)}>
          <label>{tx("ದಿನಾಂಕ","Date")}<input name="day" type="date" required /></label>
          <label>{tx("ವಿನಂತಿ","Request")}<select name="kind"><option value="leave">{tx("ರಜೆ","Leave")}</option><option value="swap">{tx("ಬದಲಿ ಚಾಲಕರೊಂದಿಗೆ ಬದಲಾವಣೆ","Swap with backup driver")}</option></select></label>
          <button className="driver-action">{icon("➜")} {tx("ಕಚೇರಿಗೆ ಕಳುಹಿಸಿ","Send to office")}</button>
        </form></div>
      </>}
      <div className="driver-more-item"><button type="button" className="driver-action" data-driver-tour="lock" disabled={busy||locked}
        onClick={()=>{if(queueTag.current){setPending(queueTag.current,[]);keepTour(queueTag.current,null);}setPanel(null);void post({operation:"lock"}).then(refresh);}}>
        {icon("▣")} {tx("ಫೋನ್ ಲಾಕ್ ಮಾಡಿ","Lock this phone")}
      </button></div>
    </section>}
    {trip&&active&&trip.messages.length>0&&<section className="driver-messages"><h2>{tx("ಕಚೇರಿ ಸಂದೇಶಗಳು","Office messages")}</h2>
      {(locked?trip.messages.slice(0,1):trip.messages).map(message=><div key={message.id}>
        <p>{english?message.body_en:message.body_kn}</p>
        <button type="button" className="driver-action" onClick={()=>speak(message)}>{icon("◖")} {tx("ಧ್ವನಿಯಲ್ಲಿ ಓದಿ","Read aloud")}</button>{" "}
        {!locked&&!message.read&&action(tx("ಸರಿ, ಅರ್ಥವಾಯಿತು","OK, understood"),"✓",()=>void act("ack",{message:message.id}))}
      </div>)}
      {voiceUnavailable&&<p role="status">{tx("ಧ್ವನಿ ಲಭ್ಯವಿಲ್ಲ. ಮೇಲಿನ ಸಂದೇಶವನ್ನು ಓದಿ.","Speech is unavailable. The written message is above.")}</p>}
    </section>}
    {trip&&active&&<section className="driver-sos" aria-label={tx("ತುರ್ತು ಸಹಾಯ","SOS")}>
      <button type="button" className="driver-action driver-danger"
        onPointerDown={armSos} onPointerUp={cancelSos} onPointerLeave={cancelSos} onPointerCancel={cancelSos}
        onKeyDown={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();armSos();}}}
        onKeyUp={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();cancelSos();}}}
        onBlur={cancelSos}>{icon("!")} {bilingual("SOS · 2 ಸೆಕೆಂಡ್ ಹಿಡಿಯಿರಿ","Hold 2 seconds to send SOS")}</button>
    </section>}
    {tourShown&&<Walkthrough steps={tourSteps} save={closeTour} words={tourWords[english?"en":"kn"]}/>}
  </main>;
}
