import styles from "./command-centre.module.css";
import {workspaceQuery,type Scope} from "../../lib/scope";
import {transportCommandCentre} from "../../lib/transport/command-centre";
import {punctualityTrend} from "../../lib/transport/campus-ops";
import {PunctualityTrend} from "../experience/campus-ops-charts";
import {fleetMap} from "../../lib/transport/fleet-map";
import {officeTripStatus} from "../../lib/transport/trips";
import {DispatchBoard,FleetMap} from "../experience/campus3-charts";
import {officeClock,officePassRegister,officeTriage,officeVehicleStatus} from "../../lib/transport/ops-overview";
import {FreshnessBars,PassRegisterView,TriageBoard,VehicleStatusBoard} from "../experience/transport-ops";
const clock=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const label={receiving:"Receiving positions",stale:"Signal is stale",waiting:"Waiting for first position"};

export async function CommandCentre({scope}:{scope:Scope}){
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(new Date());
  const office=scope.role==="transport";
  const [data,trend,fleet,board,triage,vehicles,passes]=await Promise.all([transportCommandCentre(scope),punctualityTrend(scope),fleetMap(scope),officeTripStatus(scope,today),
    office?officeTriage(scope):[],office?officeVehicleStatus(scope):[],office?officePassRegister(scope,today):null]);
  if(!data)return null;
  const now=officeClock();
  // Row 363: today's trips by state, only for the modes the counts above show (live when enabled, fictional when rehearsals are on).
  const shownMode=(mode:string)=>mode==="live"?data.liveEnabled:process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED==="true";
  const trips=board.filter(t=>shownMode(t.mode)).map(t=>({id:t.id,route:t.route,vehicle:t.vehicle,mode:t.mode,service_state:t.service_state,
    departure:t.departure,started_at:t.started_at,ended_at:t.ended_at,last_position:t.state==="active"?t.position?.receivedAt??null:null}));
  return <section className="panel stack" aria-label="Transport command centre">
    <h2>Service health</h2>
    <p className="meta">Active trips now and today’s scheduled, completed and cancelled trips in IST. No student or driver records in this summary.</p>
    <div className={styles.compare}>{data.counts.filter(c=>c.mode==="live"||process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED==="true").map(c=><div className="stack" key={c.mode}>
      <h3>{c.mode==="live"?"Live service":"Fictional rehearsal"}</h3>
      {c.mode==="live"&&!data.liveEnabled?<p>Live tracking is not enabled.</p>:<>
        <p><strong>{c.active} active</strong> · {c.scheduled} scheduled · {c.completed} completed · {c.cancelled} cancelled</p>
        <p>Of scheduled trips: {c.preparing} preparing. Of active trips: {c.delayed} delayed · {c.paused} paused.</p>
        <p>Positions: {c.receiving} receiving · {c.waiting} waiting for first update · {c.stale} stale</p>
        <p>{c.disruptions} open disruptions · {c.overdue} promised updates overdue</p>
        <p>{c.eta_ratings?`${c.eta_accurate} of ${c.eta_ratings} riders rated the estimate accurate in the last 30 days.`:"No rider ratings of estimates in the last 30 days."} These are rider ratings.</p>
        <p aria-label="Final stop punctuality">{c.service_samples
          ? `${c.service_on_time} of ${c.service_samples} completed trips reached their final stop by the scheduled time (staff-confirmed, last 30 days).`
          : "No completed trips with a staff-confirmed final stop in the last 30 days."}</p>
        <PunctualityTrend title="Final-stop punctuality, last 30 days" today={today} days={trend.filter(d=>d.mode===c.mode)}/>
        <p aria-label="Measured ETA error">{c.forecast_mean_error_seconds!==null
          ? `Estimates differed from staff-confirmed arrivals by ${c.forecast_mean_error_seconds} seconds on average (${c.forecast_samples} stops, last 30 days).`
          : "No estimates matched to a staff-confirmed arrival in the last 30 days."} Only forecasts made within five minutes are counted.</p>
      </>}
    </div>)}</div>
    {fleet&&<FleetMap map={fleet} title={scope.role==="transport"?"Fleet map: routes, stops and each active bus":"Fleet map: published routes and stops"}/>}
    {office&&<TriageBoard items={triage} title="Incident queue by urgency"/>}
    {scope.role==="transport"&&<DispatchBoard trips={trips} title="Today’s trips by state"/>}
    {office&&<VehicleStatusBoard rows={vehicles} now={now} title="Vehicle status now" setupHref={`/transport/setup?${workspaceQuery(scope)}`}/>}
    {scope.role==="transport"&&<div>
      <h3>Active bus signals</h3>
      <FreshnessBars title="Time since each bus’s last position" now={now} buses={data.buses.map(b=>({key:b.mode+":"+b.vehicle+":"+b.route,label:`${b.vehicle}${b.mode==="simulated"?" (fictional)":""}`,received:b.last_received}))}/>
      {data.buses.length?<ul className="items">{data.buses.map(b=><li key={b.mode+":"+b.vehicle+":"+b.route}>
        <strong>{b.vehicle}</strong> · {b.route} · {b.mode==="simulated"?"Fictional":"Live"} · {label[b.signal]}
        {b.last_received&&<> · Last received {clock.format(b.last_received)} IST</>}
      </li>)}</ul>:<p className="empty-state">No active trips.</p>}
    </div>}
    {office&&passes&&<PassRegisterView data={passes} title="Pass register"/>}
  </section>;
}
