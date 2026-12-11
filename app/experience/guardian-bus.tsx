import type { GuardianBusMap } from "../../lib/transport/guardian-map";
import timeline from "../transport/timeline.module.css";
import { pulseStyles } from "./campus3-charts";
import styles from "./guardian-bus.module.css";

// Row 147 (Bible p20): the guardian's "map with freshness". It draws the route the way the rider's My Bus schematic does
// (app/transport/timeline.tsx, reused styles, no street tiles), the bus's last accepted position, and the same signal words
// the student sees. Only rendered while the student's trip is in progress; lib/transport/guardian-map.ts decides that.

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const time = (iso: string) => clock.format(new Date(iso));

/** "Updated N min ago" from the last accepted position, at the time the guardian's page was checked. */
function updated(map: GuardianBusMap) {
  if (!map.observedAt) return "Waiting for a position";
  const minutes = Math.floor(Math.max(0, Date.parse(map.checkedAt) - Date.parse(map.observedAt)) / 60_000);
  return minutes < 1 ? "Updated less than a minute ago" : `Updated ${minutes} min ago`;
}

export function GuardianBusMapCard({ map, student, refreshHref }: { map: GuardianBusMap; student: string; refreshHref: string }) {
  const mine = map.stops.find(s => s.mine);
  const stopKind = map.direction === "outbound" ? "drop-off stop" : "pickup stop";
  // The same words the student's My Bus status line uses for the bus signal.
  const signal = map.signal === "no-signal" ? "No signal" : map.signal === "recent" ? "Recently updated"
    : map.mode === "simulated" ? "Simulated signal" : "Live signal";
  const paused = map.status === "paused";
  const state = paused ? "breakdown" : map.status === "delayed" ? "delayed" : map.signal === "no-signal" ? "schedule" : "on-time";
  const pulse = paused || !map.position ? null : map.signal === "fresh"
    ? { kind: "live", label: map.mode === "simulated" ? "Simulated position" : "Live position" }
    : { kind: "stale", label: "Position not recent" };

  // The rider schematic's projection: stops fitted into a 320 x 240 box, north up.
  const lats = map.stops.map(s => s.lat), lons = map.stops.map(s => s.lon);
  const minLa = Math.min(...lats), maxLa = Math.max(...lats), minLo = Math.min(...lons), maxLo = Math.max(...lons);
  const pt = (p: { lat: number; lon: number }) => [32 + (p.lon - minLo) / Math.max(.001, maxLo - minLo) * 256,
    206 - (p.lat - minLa) / Math.max(.001, maxLa - minLa) * 172] as const;
  const path = map.stops.map(s => pt(s).join(",")).join(" ");
  const bus = map.position ? pt(map.position) : null;
  const next = map.stops.find(s => !s.passed);
  const etaText = paused ? "The bus is stopped for safety. Waiting for an update."
    : map.eta && mine ? null
    : mine?.passed ? `The bus has passed ${student}'s ${stopKind}.`
    : "No live estimate right now.";
  const description = `Route map of ${map.route} with ${map.stops.length} stops. ${student}'s ${stopKind} is ${mine?.label ?? "not on this route"}.`
    + (map.position ? ` The bus was last seen ${next ? `before ${next.label}` : "near the last stop"}, ${updated(map).toLowerCase()}.` : " No bus position to show.");

  return <section className={styles.card} aria-labelledby="guardian-bus-heading" data-state={state}>
    <header className={styles.head}>
      <h3 id="guardian-bus-heading">Bus on the map</h3>
      <span className={styles.chip} data-signal={map.signal}><span aria-hidden="true" />{signal}</span>
    </header>
    <div className={styles.map} data-state={state}>
      <svg role="img" aria-label={description} viewBox="0 0 320 240" className={timeline.schematic}>
        <polyline className={timeline.routeCasing} points={path} fill="none" strokeWidth="11" strokeLinejoin="round" strokeLinecap="round" />
        <polyline className={timeline.routeLine} points={path} fill="none" strokeWidth="6" strokeLinejoin="round" strokeLinecap="round" />
        {map.stops.map(s => { const [x, y] = pt(s); return <g key={s.id}><title>{s.label}</title>
          <circle className={timeline.mapStop} cx={x} cy={y} r={s.mine ? 9 : 4} strokeWidth={s.mine ? 4 : 2} />
          {s.mine && <circle className={styles.mine} cx={x} cy={y} r={14} />}</g>; })}
        {bus && pulse && <circle className={pulseStyles.ring} data-signal={pulse.kind} cx={bus[0]} cy={bus[1]} r="22" aria-hidden="true" />}
        {bus && <g className={timeline.marker} transform={`translate(${bus[0]} ${bus[1]})`}>
          <circle r="17" stroke="var(--surface)" strokeWidth="3" />
          <path d="M-8 4V-5q0-3 3-3H5q3 0 3 3v9zM-8 0H8M-5 4v3m10-3v3" />
        </g>}
        {bus && pulse && (() => { const w = Math.round(pulse.label.length * 5.2 + 14), x = Math.min(316 - w, Math.max(4, bus[0] - w / 2)), y = bus[1] > 196 ? bus[1] - 46 : bus[1] + 24;
          return <g aria-hidden="true"><rect className={pulseStyles.label} x={x} y={y} width={w} height={16} rx={8} />
            <text className={pulseStyles.labelText} x={x + w / 2} y={y + 8} textAnchor="middle" dy="0.35em">{pulse.label}</text></g>; })()}
      </svg>
      <p className={styles.caption}>Route schematic · Not street navigation</p>
    </div>
    <div className={styles.eta}>
      {etaText ? <p className={styles.etaNote}>{etaText}</p>
        : <p className={styles.etaValue}>{map.eta!.low}{map.eta!.high > map.eta!.low && <>–{map.eta!.high}</>} <span>min</span></p>}
      {mine && <p>{student}&apos;s {stopKind}: <strong>{mine.label}</strong>
        {mine.arrived ? <> · arrived {time(mine.arrived)} IST</> : mine.expected && !mine.passed && map.eta ? <> · about {time(mine.expected)} IST</>
          : <> · scheduled {time(mine.scheduled)} IST</>}</p>}
    </div>
    <p role="status" className={styles.fresh}><strong>{signal}</strong> · {updated(map)}{map.observedAt && <> · last position {time(map.observedAt)} IST</>}</p>
    <ol className={styles.stops} aria-label="Stops on this trip">{map.stops.map(s => <li key={s.id} data-mine={s.mine} data-passed={s.passed}>
      <span>{s.label}{s.mine && <em> · {student}&apos;s {stopKind}</em>}</span>
      <small>{s.arrived ? `Arrived ${time(s.arrived)} IST` : s.passed ? "Passed" : s.expected && map.signal !== "no-signal" && !paused ? `About ${time(s.expected)} IST` : `Scheduled ${time(s.scheduled)} IST`}</small>
    </li>)}</ol>
    {map.mode === "simulated" && <p className="meta">Fictional trip, not real bus tracking.</p>}
    <p className="meta">Shown only while this trip is running. Checked at {time(map.checkedAt)} IST.</p>
    <a className="button secondary" href={refreshHref}>Check again</a>
  </section>;
}
