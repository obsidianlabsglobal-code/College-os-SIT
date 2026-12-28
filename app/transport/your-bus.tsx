import type React from "react";
import type { Scope } from "../../lib/scope";
import type { BusChoice, BusView, MyBus } from "../../lib/transport/bus-list";
import { mergeLive, twelveHour, type RailStop } from "../../lib/transport/bus-list-sheet";
import { busListAction } from "../actions/bus-list";
import { BusRail } from "../experience/bus-rail";
import { RememberBusView } from "../experience/bus-rail-client";
import { AlertsPrompt } from "./alerts-prompt";
import { SaveStopPlace } from "./stop-place";
import { ActionForm } from "../forms";
import { StreetMap } from "../experience/street-map";
import { transportTileTemplate } from "../../lib/transport/route-setup";
import { minutesClock } from "../../lib/time-format";
import styles from "./your-bus.module.css";

type LiveStop = { id?: string; label: string; passed: boolean; expected: string | null };
export const railStops = (bus: BusView, live?: readonly LiveStop[] | null): RailStop[] => {
  const stops = bus.stops.map(s => ({ id: s.id, label: s.label, planned: s.time, expected: null, passed: false, riders: s.riders, routeStop: s.routeStop }));
  return live?.length ? mergeLive(stops, live) : stops;
};
const removedLine = "Your stop was removed from the bus list. Choose another stop.";
const noMap = "The bus shows on the map while the driver is on a trip.";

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

/** The bus at a glance on the ink slab: contacts, then the journey line (bus, plate, pickup line, stops and live times). */
export function BusSlab({ heading, headingId, data, live, stopLabel, level = 2, updatedAt = null, mapHref = null, share = true, owner = "Your", placeHere = null,
  streetMap = false }: { heading: string;
  headingId: string; data: MyBus; live?: readonly LiveStop[] | null; stopLabel: string; level?: 2 | 3; updatedAt?: string | null;
  mapHref?: string | null; share?: boolean; owner?: string; placeHere?: React.ReactNode; streetMap?: boolean }) {
  const Heading = level === 3 ? "h3" : "h2";
  const { bus } = data;
  const stop = bus.stops.find(s => s.id === data.stop);
  // The rider's own live trip (with the map) when there is one; otherwise the bus's running trip, stop by stop.
  const stops = live?.length ? live : data.live?.stops ?? null;
  const updated = live?.length ? updatedAt : data.live?.updatedAt ?? null;
  return <div className={`panel stack nx-slab ${styles.slab}`}>
    <Heading id={headingId}>{heading}</Heading>
    {data.evening && <p className="meta">{`Trip back from college, leaving at ${minutesClock(data.evening.departure)}. Stops are in reverse order. Drop times are estimates from the morning times.`}</p>}
    {!stop && <p>{data.removed ? owner === "Your" ? removedLine : `${stopLabel} was removed from the bus list. The student can choose another stop in My bus.`
      : `${data.evening ? "Your stop" : stopLabel}: none chosen yet.`}</p>}
    {streetMap && <BusStreetMap data={data} />}
    <BusRail stops={railStops(bus, stops)} mine={data.stop} live={Boolean(stops?.length)} counts label={`Stops of ${bus.code}`}
      title={`${bus.code} · ${bus.area}`} plate={bus.plate} updatedAt={updated} mapHref={mapHref} share={share} owner={owner} mineExtra={placeHere} evening={Boolean(data.evening)} />
    {!bus.plate && <p className="meta">Number plate not added yet.</p>}
    <BusContacts bus={bus} />
  </div>;
}

/** The bus's stops on a real street map, the rider's own stop larger. Mysuru until a stop has its place saved. */
export function BusStreetMap({ data }: { data: MyBus }) {
  return <StreetMap tiles={transportTileTemplate()} label={`Map of ${data.bus.code} stops`}
    stops={data.bus.stops.map(s => ({ id: s.id, label: s.label, lat: s.lat, lon: s.lon, mine: s.id === data.stop }))} />;
}

export type BusViewChoice = "stops" | "map";
/** Two full views of the bus, chosen at the top and remembered: the stop line, or the map. */
export function BusViewSwitch({ view, base }: { view: BusViewChoice; base: string }) {
  const link = (v: BusViewChoice, text: string) => <a className={styles.tab} aria-current={view === v ? "page" : undefined}
    href={`${base}${base.includes("?") ? "&" : "?"}view=${v}`}>{text}</a>;
  return <nav className={styles.tabs} aria-label="How to see your bus">{link("stops", "Stops")}{link("map", "Map")}<RememberBusView view={view} /></nav>;
}

/** "Your bus" for a student or teacher on /transport: Stops or Map, the change form and the bus alerts. */
export function YourBus({ scope, data, choices, live, liveHref, view = "stops", base, updatedAt = null, publicKey = null, removed = false, picked = false }: { scope: Scope;
  data: MyBus | null; choices: BusChoice[]; live?: readonly LiveStop[] | null; liveHref?: string | null; view?: BusViewChoice; base: string;
  updatedAt?: string | null; publicKey?: string | null; removed?: boolean; /** Their stop is on a published route, shown on this page. */ picked?: boolean }) {
  // Keyed by the saved choice: after a save the list remounts on the new stop, so the form reset can’t bring back the old one.
  const current = data?.stop ? `${data.bus.id}:${data.stop}` : "";
  const form = choices.length ? <details className={styles.change} open={removed || data?.removed || undefined}><summary className={styles.summary}>{removed || data?.removed ? "Choose another stop" : "Change bus or stop"}</summary>
    <ActionForm action={busListAction} context={scope} operation="change-my-bus" label="Save bus and stop">
      <label>Bus and stop<select name="choice" required key={current} defaultValue={current}>
        <option value="" disabled>Choose a bus and stop</option>
        {choices.map(b => <optgroup key={b.id} label={`${b.code} · ${b.area}`}>
          {b.stops.map(s => <option key={s.id} value={`${b.id}:${s.id}`}>{s.label}{s.time !== null ? ` · ${twelveHour(s.time)}` : ""}</option>)}
        </optgroup>)}
      </select></label>
      <p className="meta">The transport office sees every change.</p>
    </ActionForm>
  </details> : <p className="meta">The transport office hasn’t added the college bus list yet.</p>;
  const parents = process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED === "true" && scope.role === "student";
  const alerts = <AlertsPrompt publicKey={publicKey} target={{ institution: scope.institution, role: scope.role }} />;
  if (!data) return <section className="panel stack" aria-labelledby="your-bus-heading">
    <h2 id="your-bus-heading">{picked && !removed ? "The college bus list" : "Your bus"}</h2>
    <p>{removed ? removedLine : picked ? "Your stop is below. If your bus is also on this list, choose it here." : "You’re not on a bus list yet."}</p>
    {form}
  </section>;
  const own = data.bus.stops.find(s => s.id === data.stop);
  // Own stop runs as a route stop with no place on the map yet: the rider can save it while standing there.
  const placeHere = own?.routeStop && own.placed === false ? <SaveStopPlace institution={scope.institution} role={scope.role} stop={own.label} /> : null;
  return <section className={styles.card} aria-label="Your bus">
    <BusViewSwitch view={view} base={base} />
    {view === "stops"
      ? <BusSlab heading="Your bus" headingId="your-bus-heading" data={data} live={live} stopLabel="Your stop" updatedAt={updatedAt}
          mapHref={`${base}${base.includes("?") ? "&" : "?"}view=map`} placeHere={placeHere} />
      : <div className={`panel stack nx-slab ${styles.slab}`}>
          <h2 id="your-bus-heading">Your bus on the map</h2>
          {data.removed && <p>{removedLine}</p>}
          <p><strong>{data.bus.code}</strong> · {data.bus.area}{data.bus.plate ? ` · ${data.bus.plate}` : ""}</p>
          <BusStreetMap data={data} />
          {liveHref ? <p><a className="button" href={liveHref}>Follow the bus live</a></p> : <p className="meta">{noMap}</p>}
          {placeHere}
          {own && <p><a className="button secondary" target="_blank" rel="noreferrer"
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${own.label}, Mysuru`)}`}>Open {own.label} in Google Maps</a></p>}
          <BusContacts bus={data.bus} />
        </div>}
    <div className="panel stack">
      {parents && <p className="meta">Your parents can see your bus during trips.</p>}
      {form}
    </div>
    {alerts}
  </section>;
}

export const parentNoMapLine = "The live map shows the bus while the driver is on a trip. Stops show on it once their place is saved.";
