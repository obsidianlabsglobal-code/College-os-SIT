import styles from "./command-centre.module.css";
import type {Scope} from "../../lib/scope";
import {transportCommandCentre} from "../../lib/transport/command-centre";
import {punctualityTrend} from "../../lib/transport/campus-ops";
import {PunctualityTrend} from "../experience/campus-ops-charts";
const clock=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const label={receiving:"Receiving positions",stale:"Signal is stale",waiting:"Waiting for first position"};

export async function CommandCentre({scope}:{scope:Scope}){
  const [data,trend]=await Promise.all([transportCommandCentre(scope),punctualityTrend(scope)]);
  if(!data)return null;
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(new Date());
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
    {scope.role==="transport"&&<div>
      <h3>Active bus signals</h3>
      {data.buses.length?<ul className="items">{data.buses.map(b=><li key={b.mode+":"+b.vehicle+":"+b.route}>
        <strong>{b.vehicle}</strong> · {b.route} · {b.mode==="simulated"?"Fictional":"Live"} · {label[b.signal]}
        {b.last_received&&<> · Last received {clock.format(b.last_received)} IST</>}
      </li>)}</ul>:<p className="empty-state">No active trips.</p>}
    </div>}
  </section>;
}
