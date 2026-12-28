import { wallTime } from "../../lib/time-format";
import type {Scope} from "../../lib/scope";
import {upcomingRiderTrips} from "../../lib/transport/rider-schedule";
import {tripDays,type NoBusDay} from "../../lib/transport/week-trips";
const date=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",dateStyle:"long"});

export async function RiderSchedule({scope,noBuses=[]}:{scope:Scope;noBuses?:readonly NoBusDay[]}){
  const trips=await upcomingRiderTrips(scope);
  return <section className="panel stack" aria-label="Upcoming dated trips">
    <h2>Upcoming trips</h2>
    <p className="meta">Published service for your selected pickup over the next two weeks. These are scheduled times, not predictions.</p>
    {noBuses.length>0&&<ul className="items" aria-label="Days with no buses">{noBuses.map(d=><li key={d.day}><strong>{tripDays([d.day])}</strong> · No buses: {d.title}</li>)}</ul>}
    {trips.length?<ul className="items">{trips.map(t=><li key={t.id}>
      <strong><time dateTime={t.day}>{date.format(new Date(t.day))}</time></strong>
      {t.mode==="simulated"&&<> · Fictional trip</>}
      {t.state==="cancelled"?<p>Trip cancelled. <a href="#bus-notices">Read the latest bus notice</a>.</p>
        :<p>{t.stop} at {wallTime(t.pickup_at)} IST · {t.direction==="inbound"?"Campus arrival":"Final stop"}: {t.destination} at {wallTime(t.arrival_at)} IST</p>}
    </li>)}</ul>:<p className="empty-state">No dated trips are currently published for this stop.</p>}
  </section>;
}
