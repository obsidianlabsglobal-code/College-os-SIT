import type {Scope} from "../../lib/scope";
import {officeStopEvents} from "../../lib/transport/stop-events";
import {transportAction} from "../actions/transport";
import {ActionForm} from "../forms";
import { localeDateFormat } from "../../lib/locale-format";

const clock = localeDateFormat({timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
export async function StopEvents({scope}:{scope:Scope}){
  const trips=await officeStopEvents(scope);
  if(!trips.length)return null;
  return <section className="panel stack" aria-label="Actual stop events">
    <h2>Actual stop events</h2>
    <p>Record only a confirmed arrival or departure. These times are not GPS estimates.</p>
    {trips.map(t=>{
      const currentIndex=t.stops.findLastIndex(s=>s.arrival);
      const current=t.stops[currentIndex], awaitingDeparture=current?.arrival&&!current.departure;
      const options=awaitingDeparture?[current]:t.stops.slice(currentIndex+1);
      return <details key={t.trip}><summary>{t.vehicle} · {t.route}</summary>
        {!!options.length&&<ActionForm action={transportAction} context={scope} operation="record-stop-event" label={awaitingDeparture?"Record departure":"Record arrival"}>
          <input type="hidden" name="trip" value={t.trip}/>
          <input type="hidden" name="kind" value={awaitingDeparture?"departure":"arrival"}/>
          <label>Confirmed stop<select required name="stop" defaultValue={awaitingDeparture?current.id:""}><option value="" disabled>Choose stop</option>
            {options.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}
          </select></label>
        </ActionForm>}
        <ol className="items">{t.stops.map(s=><li key={s.id}><strong>{s.label}</strong>
          {s.arrival&&<> · Arrived <time dateTime={s.arrival}>{clock.format(new Date(s.arrival))} IST</time></>}
          {s.departure&&<> · Departed <time dateTime={s.departure}>{clock.format(new Date(s.departure))} IST</time></>}
        </li>)}</ol>
      </details>;
    })}
  </section>;
}
