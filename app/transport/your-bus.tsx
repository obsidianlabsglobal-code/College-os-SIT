import Link from "next/link";
import type { Scope } from "../../lib/scope";
import type { BusChoice, BusView, MyBus } from "../../lib/transport/bus-list";
import { mergeLive, twelveHour, type RailStop } from "../../lib/transport/bus-list-sheet";
import { busListAction } from "../actions/bus-list";
import { BusRail } from "../experience/bus-rail";
import { ActionForm } from "../forms";
import styles from "./your-bus.module.css";

type LiveStop = { label: string; passed: boolean; expected: string | null };
export const railStops = (bus: BusView, live?: readonly LiveStop[] | null): RailStop[] => {
  const stops = bus.stops.map(s => ({ id: s.id, label: s.label, planned: s.time, expected: null, passed: false, riders: s.riders }));
  return live?.length ? mergeLive(stops, live) : stops;
};
const noMap = "The map shows the bus once the office places your stops on the map and the driver starts the trip.";

/** Driver and route in-charge, each with a Call button when a phone is listed. */
export function BusContacts({ bus }: { bus: BusView }) {
  const person = (role: string, name: string | null, phone: string | null) => <li className={styles.contact}>
    <span className={styles.contactText}><span className={styles.role}>{role}</span> <strong>{name ?? "Not listed yet"}</strong></span>
    {phone && <a className={styles.call} href={`tel:${phone}`} aria-label={`Call the ${role.toLowerCase()}${name ? `, ${name}` : ""}`}>Call</a>}
  </li>;
  return <ul className={styles.contacts}>
    {person("Driver", bus.driverName, bus.driverPhone)}
    {person("Route in-charge", bus.inchargeName, bus.inchargePhone)}
  </ul>;
}

/** The bus at a glance on the ink slab: code and area, number plate, the pickup stop, contacts and the stop rail. */
export function BusSlab({ heading, headingId, data, live, stopLabel, level = 2 }: { heading: string; headingId: string; data: MyBus;
  live?: readonly LiveStop[] | null; stopLabel: string; level?: 2 | 3 }) {
  const Heading = level === 3 ? "h3" : "h2";
  const { bus } = data;
  const stop = bus.stops.find(s => s.id === data.stop);
  return <div className={`panel stack nx-slab ${styles.slab}`}>
    <Heading id={headingId}>{heading}</Heading>
    <p className={styles.code}><strong>{bus.code}</strong> · {bus.area}</p>
    <p>{bus.plate ? <>Number plate <strong>{bus.plate}</strong></> : "Number plate not added yet"}</p>
    <p>{stop ? <>{stopLabel} <strong>{stop.label}</strong>{stop.time !== null && <> · pickup {twelveHour(stop.time)}</>}</> : "No pickup stop chosen yet."}</p>
    <BusContacts bus={bus} />
    <BusRail stops={railStops(bus, live)} mine={data.stop} live={Boolean(live?.length)} counts label={`Stops of ${bus.code}`} />
  </div>;
}

/** "Your bus" for a student or teacher on /transport: the slab, the live map one tap away, and the change form. */
export function YourBus({ scope, data, choices, live, liveHref }: { scope: Scope; data: MyBus | null; choices: BusChoice[];
  live?: readonly LiveStop[] | null; liveHref?: string | null }) {
  const form = choices.length ? <details className={styles.change}><summary className={styles.summary}>Change bus or stop</summary>
    <ActionForm action={busListAction} context={scope} operation="change-my-bus" label="Save bus and stop">
      <label>Bus and stop<select name="choice" required defaultValue={data?.stop ? `${data.bus.id}:${data.stop}` : ""}>
        <option value="" disabled>Choose a bus and stop</option>
        {choices.map(b => <optgroup key={b.id} label={`${b.code} · ${b.area}`}>
          {b.stops.map(s => <option key={s.id} value={`${b.id}:${s.id}`}>{s.label}{s.time !== null ? ` · ${twelveHour(s.time)}` : ""}</option>)}
        </optgroup>)}
      </select></label>
      <p className="meta">The transport office sees every change.</p>
    </ActionForm>
  </details> : <p className="meta">The transport office hasn’t added the college bus list yet.</p>;
  const parents = process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED === "true" && scope.role === "student";
  if (!data) return <section className="panel stack" aria-labelledby="your-bus-heading">
    <h2 id="your-bus-heading">Your bus</h2>
    <p>You’re not on a bus list yet.</p>
    {form}
  </section>;
  return <section className={styles.card} aria-label="Your bus">
    <BusSlab heading="Your bus" headingId="your-bus-heading" data={data} live={live} stopLabel="Your stop" />
    <div className="panel stack">
      {liveHref ? <p><Link className="button" href={liveHref}>Live map</Link></p> : <p className="meta">{noMap}</p>}
      {parents && <p className="meta">Your parents can see your bus during trips.</p>}
      {form}
    </div>
  </section>;
}

export const parentNoMapLine = "The map shows the bus once the office places the stops on the map and the driver starts the trip.";
