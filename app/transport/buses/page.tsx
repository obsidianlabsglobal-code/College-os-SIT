import Link from "next/link";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { canSeeBusList, officeBusList } from "../../../lib/transport/bus-list";
import { busListAction, returnTripsAction } from "../../actions/bus-list";
import { Chrome } from "../../chrome";
import { BusRail } from "../../experience/bus-rail";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import { BusContacts, railStops } from "../your-bus";
import { StreetMap } from "../../experience/street-map";
import { transportTileTemplate } from "../../../lib/transport/route-setup";
import { BusImport } from "./bus-import";
import { BusTrips } from "./bus-trips";
import { minutesClock } from "../../../lib/time-format";
import styles from "./bus-list.module.css";

const when = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

export const metadata = { title: "Bus list" };

/** Bus list: the college's own sheet of buses, riders and pickup times, for the transport office and admins
 * (the principal reads it). Rider changes made in the app show here until someone marks them seen. */
export default async function BusList({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [p, user] = await Promise.all([searchParams, account()]);
  const s = await scope(p.institution, p.role);
  if (!canSeeBusList(s)) notFound();
  const list = await officeBusList(s);
  if (!list) notFound();
  const q = workspaceQuery(s);
  const notes = [...new Set(list.buses.flatMap(b => b.notes))];
  const riders = list.buses.reduce((n, b) => n + b.riders.length, 0);
  const waiting = list.buses.filter(b => !b.routeId).length, running = list.buses.length - waiting;
  const linkedStops = list.buses.flatMap(b => b.stops.filter(x => x.routeStop));
  const unplaced = linkedStops.filter(x => x.placed === false).length, unchecked = list.unchecked;
  const tiles = transportTileTemplate();
  const noEvening = list.buses.filter(b => b.routeId && b.evening === null);
  const evenings = new Set(list.buses.flatMap(b => b.evening === null ? [] : [b.evening]));
  return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Bus list" parent={s.role === "transport" ? { href: `/transport?${q}`, label: "Transport office" } : { href: `/?${q}`, label: "Today" }}
      context={list.unseen ? `${list.unseen} ${list.unseen === 1 ? "change" : "changes"} from riders not seen yet.`
        : list.buses.length ? `${list.buses.length} ${list.buses.length === 1 ? "bus" : "buses"} · ${riders} riders.` : "Buses, riders and pickup times from the college’s route sheet."} />
    {list.unseen > 0 && <p className="nx-page-links"><a className="button secondary" href="#rider-changes">See changes from riders</a></p>}
    {list.write && <BusImport institution={s.institution} role={s.role} />}
    {list.write && waiting > 0 && <BusTrips institution={s.institution} role={s.role} waiting={waiting} />}
    {list.write && running > 0 && <section className="panel stack" aria-labelledby="evening-trips-title">
      <h2 id="evening-trips-title">Evening trips back from college</h2>
      {noEvening.length ? <>
        <p>{noEvening.length} {noEvening.length === 1 ? "bus has" : "buses have"} no trip back yet. Each gets a trip from college that goes to the same stops in reverse order, on the same bus and driver. Drop times are estimates from the morning times; a place saved for a stop counts for both trips.</p>
        <ActionForm action={returnTripsAction} context={s} operation="return-trips" label="Add evening trips">
          <label>Buses leave college at<input name="departure" type="time" required defaultValue="16:30" /></label>
          <label>Minutes from college to the first drop<input name="lead" type="number" min={0} max={120} inputMode="numeric" required defaultValue={10} /></label>
          <fieldset className={styles.days}><legend>Days</legend>
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => <label key={d} className={styles.day}><input type="checkbox" name="days" value={i + 1} defaultChecked={i < 6} />{d}</label>)}
          </fieldset>
        </ActionForm>
      </> : <p>Every bus has its trip back{evenings.size === 1 ? `, leaving college at ${minutesClock([...evenings][0]!)}` : ""}. Create trips for the next 7 days on the Transport page to add new days.</p>}
    </section>}
    {list.write && running > 0 && <section className="panel stack" aria-labelledby="stop-places-title">
      <h2 id="stop-places-title">Stop places on the map</h2>
      <p>{unplaced ? `${unplaced} ${unplaced === 1 ? "stop has" : "stops have"} no place on the map yet. ` : "Every stop has a place on the map. "}
        {unchecked ? `${unchecked} ${unchecked === 1 ? "was" : "were"} placed by a phone and ${unchecked === 1 ? "needs" : "need"} checking.` : ""}</p>
      <p><Link className="button secondary" href={`/transport/buses/places?${q}`}>Place and check stops</Link></p>
    </section>}
    {!list.buses.length && <section className="panel stack" aria-label="No bus list yet">
      <h2>No bus list yet</h2>
      <p>{list.write ? "Import the college’s route sheet above. Riders see their bus as soon as it is saved." : "The transport office hasn’t imported the college’s route sheet yet."}</p>
    </section>}
    {list.buses.map(b => <section key={b.id} className={styles.bus} aria-labelledby={`bus-${b.id}`}>
      <div className={`panel stack nx-slab ${styles.slab}`}>
        <h2 id={`bus-${b.id}`}>{b.code} · {b.area}</h2>
        <p>{b.plate ? <>Number plate <strong>{b.plate}</strong></> : "Number plate not added yet"}{b.routeId ? (b.seats ? ` · ${b.seats} seats` : " · seats not added yet") : ""}{b.route ? <> · runs as <strong>{b.route}</strong></> : ""}</p>
        <p>{b.riders.length} riders · {b.linked} linked · {b.waiting} waiting to link</p>
        <BusContacts bus={b} />
        <BusRail stops={railStops(b)} counts label={`Stops of ${b.code}`} title={`${b.code} · ${b.area}`} plate={b.plate}
          editHref={list.write ? (b.routeId ? `/transport/buses/places?${workspaceQuery(s)}&route=${b.routeId}` : `#bus-${b.id}-details`) : null} />
      </div>
      <div className="panel stack">
        {b.routeId && <details><summary className={styles.summary}>Map of this bus</summary>
          <StreetMap tiles={tiles} label={`Map of ${b.code} stops`} stops={b.stops.map(x => ({ id: x.id, label: x.label, lat: x.lat, lon: x.lon }))} />
        </details>}
        {list.write && <details id={`bus-${b.id}-details`}><summary className={styles.summary}>Number plate and live route</summary>
          <ActionForm action={busListAction} context={s} operation="set-bus-details" label="Save bus details">
            <input type="hidden" name="bus" value={b.id} />
            <label>Number plate<input name="plate" maxLength={20} defaultValue={b.plate ?? ""} autoCapitalize="characters" placeholder="KA 09 AB 1234" /></label>
            {b.routeId && <label>Seats in this bus<input name="seats" type="number" min={1} max={250} inputMode="numeric" defaultValue={b.seats ?? ""} /></label>}
            <label>Runs as this route on the map<select name="route" defaultValue={b.routeId ?? ""}>
              <option value="">Not on the map yet</option>
              {list.routes.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select></label>
            <p className="meta">Riders see live times once the driver starts the trip. Stops are matched to the route by name.</p>
          </ActionForm>
        </details>}
        <details><summary className={styles.summary}>Riders ({b.riders.length})</summary>
          {b.riders.length ? <div className={styles.tableWrap}><table className={styles.table}>
            <caption className="meta">Riders of {b.code} in stop order</caption>
            <thead><tr><th scope="col">No.</th><th scope="col">Name</th><th scope="col">Year</th><th scope="col">Stop</th><th scope="col">Account</th></tr></thead>
            <tbody>{b.riders.map(r => <tr key={r.id}>
              <td>{r.listNo ?? "–"}</td>
              <td>{r.name}{r.note && <span className={styles.note}>{r.note}</span>}</td>
              <td>{r.year ?? (r.kind === "faculty" ? "Faculty" : "–")}</td>
              <td>{r.stop ?? "No stop"}</td>
              <td>{r.linked ? (r.source === "self" ? "Linked · chose in app" : "Linked") : "Waiting to join"}</td>
            </tr>)}</tbody>
          </table></div> : <p className="meta">No riders on this bus yet.</p>}
        </details>
      </div>
    </section>)}
    {list.buses.length > 0 && <section className="panel stack" aria-labelledby="check-rows">
      <h2 id="check-rows">Check these rows</h2>
      {notes.length ? <ul className="items">{notes.map(n => <li key={n}>{n}</li>)}</ul> : <p className="meta">Nothing odd in the last import.</p>}
    </section>}
    <section className="panel stack" id="rider-changes" tabIndex={-1} aria-labelledby="changes-title">
      <h2 id="changes-title">Changes from riders{list.unseen ? ` · ${list.unseen} new` : ""}</h2>
      {list.changes.length ? <>
        {list.write && list.unseen > 1 && <ActionForm action={busListAction} context={s} operation="mark-changes-seen" label="Mark all as seen" secondary>
          <input type="hidden" name="change" value="" /></ActionForm>}
        <ul className={styles.changes}>{list.changes.map(c => <li key={c.id} className={c.seen ? styles.change : `${styles.change} ${styles.unseen}`}>
          <p><strong>{c.who}</strong> moved {c.from ? <>from {c.from} </> : ""}to <strong>{c.to}</strong></p>
          <p className="meta"><time dateTime={c.at.toISOString()}>{when.format(c.at)}</time>{c.seen ? " · Seen" : " · New"}</p>
          {list.write && !c.seen && <ActionForm action={busListAction} context={s} operation="mark-changes-seen" label="Mark seen" secondary>
            <input type="hidden" name="change" value={c.id} /></ActionForm>}
        </li>)}</ul>
      </> : <p className="meta">No rider has changed their bus or stop yet.</p>}
    </section>
    {s.role === "transport" && <p className="nx-page-links"><Link className="button secondary" href={`/transport?${q}`}>Back to the transport office</Link></p>}
  </Chrome>;
}
