import type { Scope } from "../../lib/scope";
import { liveTripsOn, tripDays, weekWords, type NoBusDay, type WeekPlan } from "../../lib/transport/week-trips";
import { transportAction } from "../actions/transport";
import { ActionForm } from "../forms";
import styles from "./week-trips.module.css";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;

/** Transport office: how far trips are made, the days left out and why, trips a new holiday left behind, and the switch. */
export function WeekTrips({ current, plan, skipped, today }: { current: Scope; plan: WeekPlan; skipped: readonly NoBusDay[]; today: string }) {
  if (!liveTripsOn()) return <section className="panel stack" id="week-trips" aria-labelledby="week-trips-title">
    <h2 id="week-trips-title">Trips for the next 7 days</h2>
    <p>Live operation is off on this server, so no trips are made.</p>
  </section>;
  const words = weekWords(plan);
  return <section className="panel stack" id="week-trips" aria-labelledby="week-trips-title">
    <h2 id="week-trips-title">Trips for the next 7 days</h2>
    <p className={styles.status} data-attention={words.attention || undefined}><strong>{words.title}</strong> {words.next}</p>
    <ol className={styles.days} aria-label="Trips on each day">{plan.days.map(d => {
      const holiday = d.holiday !== null, state = d.missing ? "missing" : d.trips ? holiday ? "check" : "made" : holiday ? "holiday" : "none";
      return <li key={d.day} data-state={state}>
        <span className={styles.day}>{d.day === today ? "Today" : tripDays([d.day])}</span>
        <span>{d.missing ? `${d.trips ? `${plural(d.trips, "trip")}, ` : ""}${d.missing} missing` : d.trips ? plural(d.trips, "trip") : holiday ? "No trips" : "No service"}</span>
        {holiday && <small>{d.holiday}</small>}
      </li>;
    })}</ol>
    {skipped.length > 0 && <p className="meta">Left out because the college calendar has a holiday: {skipped.map(d => `${tripDays([d.day])}: ${d.title}`).join(" · ")}</p>}
    {plan.onHoliday.map(h => <div key={h.entry} className={styles.offer} role="group" aria-label={`Trips on a holiday: ${h.title}`}>
      <h3>{plural(h.trips + h.busy, "trip")} still planned on a holiday</h3>
      <p>{tripDays(h.days)}: {h.title}. If buses run that day anyway, leave them as they are.</p>
      {h.busy > 0 && <p className="meta">{h.busy === 1 ? "1 trip is" : `${h.busy} trips are`} already in use or {h.busy === 1 ? "has" : "have"} a notice. Cancel {h.busy === 1 ? "it" : "them"} under <a href="#disruptions">Bus disruptions</a>.</p>}
      {h.trips > 0 && <ActionForm action={transportAction} context={current} operation="cancel-holiday-trips" label={`Cancel ${plural(h.trips, "trip")}`} secondary
        confirmationTitle={`Cancel ${plural(h.trips, "trip")}?`} confirmationLabel="Cancel trips and tell riders"
        confirmation={`${tripDays(h.days)}: ${h.title}. Riders and their parents get one message now. If the holiday is removed later, the trips come back.`}>
        {hidden("entry", h.entry)}
      </ActionForm>}
    </div>)}
    {plan.back.trips > 0 && <div className={styles.offer} role="group" aria-label="Buses run again">
      <h3>Buses run again on {tripDays(plan.back.days)}</h3>
      <p>The holiday was removed, so {plan.back.trips === 1 ? "1 trip is" : `${plan.back.trips} trips are`} back. Riders were told that these trips are cancelled.</p>
      <ActionForm action={transportAction} context={current} operation="tell-buses-back" label="Tell riders the buses run" />
    </div>}
    <ActionForm action={transportAction} context={current} operation="create-week-trips" label="Create trips for the next 7 days" secondary={!words.attention}>
      <p className="meta">Adds the missing trips of your weekly services now, each with the bus’s main driver. Trips that exist stay as they are. Riders get no message.</p>
    </ActionForm>
    <div className={styles.switch}>
      <p><strong>Make trips automatically: {plan.automatic ? "On" : "Off"}</strong><br />
        <span className="meta">{plan.automatic ? "Every night College OS adds the trips your weekly services still need, and leaves out holidays." : "Nothing is added at night. Only the button above adds trips."}</span></p>
      <ActionForm action={transportAction} context={current} operation="automatic-trips" label={plan.automatic ? "Turn off automatic trips" : "Turn on automatic trips"} secondary>
        {hidden("on", String(!plan.automatic))}
      </ActionForm>
    </div>
  </section>;
}
