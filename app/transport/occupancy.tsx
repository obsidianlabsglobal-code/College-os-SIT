import type {Scope} from "../../lib/scope";
import {officeOccupancy} from "../../lib/transport/occupancy";
import {transportAction} from "../actions/transport";
import {ActionForm} from "../forms";
import {CapacityBars} from "../experience/campus-ops-charts";
import {officeTripLoads} from "../../lib/transport/boarding";
import {BoardingTimeline} from "../experience/transport-ops";
const when=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});

export async function OfficeOccupancy({scope}:{scope:Scope}){
  const [trips,loads]=await Promise.all([officeOccupancy(scope),officeTripLoads(scope,14)]);
  if(!trips.length&&!loads.length)return null;
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(new Date());
  return <section className="panel stack" aria-label="Passenger counts">
    <h2>Passenger counts</h2>
    <p>Record a confirmed staff count only. Counts are not inferred from QR check-ins.</p>
    <CapacityBars title="Last staff count against capacity" rows={trips.map(t=>({key:t.id,label:`${t.vehicle} · ${t.route}`,count:t.observation?.count??null,seats:t.seats,capacity:t.capacity}))}/>
    <BoardingTimeline title="Boardings per trip, last 14 days" today={today} loads={loads.slice(0,40)}/>
    {trips.map(t=><details key={t.id}><summary>{t.vehicle} · {t.route}</summary>
      <p>{t.seats===null?"Seat count unavailable":`${t.seats} seats`} · {t.capacity} riders permitted</p>
      {t.observation?<p>{t.observation.count} riders · Staff {t.observation.corrected?"corrected the":"recorded a"} count observed at <time dateTime={t.observation.at}>{when.format(new Date(t.observation.at))} IST</time>
        {t.observation.count>t.capacity&&<> · <strong>Above permitted capacity</strong></>}
      </p>:<p className="empty-state">No staff count recorded; current occupancy is unknown.</p>}
      <ActionForm action={transportAction} context={scope} operation="record-count" label="Record passenger count">
        <input type="hidden" name="trip" value={t.id}/>
        <label>Confirmed passengers<input type="number" name="count" min={0} max={600} required/></label>
      </ActionForm>
      {t.observation&&<ActionForm action={transportAction} context={scope} operation="correct-count" label="Correct latest count" secondary>
        <input type="hidden" name="trip" value={t.id}/>
        <input type="hidden" name="previous" value={t.observation.id}/>
        <label>Corrected passengers<input type="number" name="count" min={0} max={600} required/></label>
        <label>Reason for correction<input name="reason" maxLength={160} required/></label>
      </ActionForm>}
    </details>)}
  </section>;
}
