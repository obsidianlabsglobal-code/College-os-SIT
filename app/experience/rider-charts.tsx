import type { StudentTimeline } from "../../lib/transport/student-timeline";
import { Meter } from "./design-charts";
import styles from "./rider-charts.module.css";

// Student "My bus" visuals (Design Bible p24-25, Mobility; Living Geometry route line). No database imports: the live bus page
// (a client component) and the server page both draw the same hero card. Every figure comes from the rider's own trip or
// published timetable; the route line is ordinal (stop order only) and never carries a coordinate.

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ist = (iso: string) => clock.format(new Date(iso));

export const tripSteps = ["Scheduled", "On the way", "Near your stop", "Arrived"] as const;
export type HeroStop = { id: string; label: string; pickup: boolean; passed: boolean };
export type MyBusView = {
  route: string; direction: string; vehicle: string | null; simulated: boolean;
  stop: string;
  /** Day words for a scheduled pickup ("Today", "Tomorrow", "Mon 15 Dec"); null during a running trip. */
  day: string | null;
  /** Pickup window: scheduled time alone, or the estimate range while the trip runs. ISO times. */
  window: { kind: "scheduled" | "estimate"; from: string; to: string | null } | null;
  /** Minutes until pickup as a range, or a word when there is no number to show. */
  eta: { low: number; high: number | null } | { word: string } | null;
  freshness: { tone: "live" | "recent" | "none" | "offline" | "plan"; text: string; at: string | null };
  step: 0 | 1 | 2 | 3 | null;
  tone: "calm" | "late" | "stopped";
  stops: HeroStop[];
  /** Index of the last stop the bus has passed (-1 before the first); null when progress is unknown. */
  busAfter: number | null;
  seats: { count: number; seats: number; at: string; corrected: boolean } | null | "none";
  alert: { title: string; body: string | null; lang?: string; href?: string; link?: string } | null;
  action: { label: string; href: string; hint?: string };
};

function RouteLine({ stops, busAfter }: { stops: HeroStop[]; busAfter: number | null }) {
  const n = stops.length, pick = stops.findIndex(s => s.pickup);
  if (n < 2 || pick < 0) return null;
  const x = (i: number) => 14 + i * (292 / (n - 1));
  const done = busAfter === null ? null : Math.max(0, Math.min(n - 1, busAfter + (busAfter < n - 1 ? .5 : 0)));
  const ahead = busAfter === null ? null : pick - busAfter - 1;
  const words = `${n} stops from ${stops[0].label} to ${stops[n - 1].label}. Your stop, ${stops[pick].label}, is stop ${pick + 1}.`
    + (ahead === null ? "" : ahead < 0 ? " The bus has passed your stop." : ahead === 0 ? " Your stop is next." : ` ${ahead} ${ahead === 1 ? "stop" : "stops"} before yours.`);
  return <figure className={styles.line}>
    <svg viewBox="0 0 320 36" role="img" aria-label={`Route line: ${words}`} className={styles.lineSvg}>
      <line className={styles.track} x1={x(0)} x2={x(n - 1)} y1={18} y2={18} />
      {done !== null && done > 0 && <line className={styles.travelled} x1={x(0)} x2={x(done)} y1={18} y2={18} />}
      {stops.map((s, i) => <circle key={s.id} cx={x(i)} cy={18} r={s.pickup ? 7 : 3.5} className={styles.dot}
        data-pickup={s.pickup || undefined} data-passed={s.passed || undefined}><title>{s.label}</title></circle>)}
      {done !== null && <g className={styles.bus} transform={`translate(${x(done)} 18)`} aria-hidden="true"><rect x={-8} y={-6} width={16} height={12} rx={3} /></g>}
    </svg>
    <div className={styles.ends}><span>{stops[0].label}</span><span>{stops[n - 1].label}</span></div>
    <figcaption className={styles.note}>{ahead === null ? `Your stop is stop ${pick + 1} of ${n}.` : ahead < 0 ? "The bus has passed your stop."
      : ahead === 0 ? "Your stop is the next one." : `${ahead} ${ahead === 1 ? "stop" : "stops"} before yours · stop ${pick + 1} of ${n}.`}</figcaption>
  </figure>;
}

/** Row 362: the rider's bus at a glance. One card, one main action. */
export function MyBusHero({ view: v }: { view: MyBusView }) {
  const eta = v.eta;
  return <section className={styles.hero} data-tone={v.tone} aria-label="Your bus at a glance">
    <div className={styles.head}>
      <div className={styles.where}>
        <p className={styles.eyebrow}>Next pickup{v.simulated ? " · simulated trip" : ""}</p>
        <h2 className={styles.stop}>{v.stop}</h2>
        <p className={styles.route}>{v.route} · {v.direction === "inbound" ? "To campus" : "From campus"}{v.vehicle ? ` · ${v.vehicle}` : ""}</p>
      </div>
      <div className={styles.when}>
        {eta && "low" in eta ? <p className={styles.eta}><strong>{eta.low}{eta.high !== null && eta.high > eta.low && <>–{eta.high}</>}</strong> min</p>
          : eta ? <p className={styles.etaWord}>{eta.word}</p>
          : v.window ? <p className={styles.eta}><strong>{ist(v.window.from)}</strong> IST</p> : null}
        {v.window && <p className={styles.window}>{v.window.kind === "estimate"
          ? <>Pickup window <time dateTime={v.window.from}>{ist(v.window.from)}</time>{v.window.to && v.window.to !== v.window.from && <>–<time dateTime={v.window.to}>{ist(v.window.to)}</time></>} IST</>
          : <>{v.day ? `${v.day} · ` : ""}scheduled, not live</>}</p>}
        <p className={styles.fresh} data-tone={v.freshness.tone}><span aria-hidden="true" />{v.freshness.text}
          {v.freshness.at && <> · <time dateTime={v.freshness.at}>{ist(v.freshness.at)} IST</time></>}</p>
      </div>
    </div>
    {v.alert && <aside className={styles.alert} aria-label="Disruption on your route">
      <span aria-hidden="true">!</span>
      <div><strong>{v.alert.title}</strong>{v.alert.body && <p lang={v.alert.lang}>{v.alert.body}</p>}
        {v.alert.href && <a href={v.alert.href}>{v.alert.link}</a>}</div>
    </aside>}
    {v.step !== null && <ol className={styles.rail} aria-label="Trip progress">
      {tripSteps.map((label, i) => <li key={label} data-step={i < v.step! ? "done" : i === v.step ? "now" : "next"} aria-current={i === v.step ? "step" : undefined}>
        <span aria-hidden="true" />{label}</li>)}
    </ol>}
    <RouteLine stops={v.stops} busAfter={v.busAfter} />
    {v.seats === "none" ? <p className={styles.note}>No staff seat count on this trip yet.</p>
      : v.seats && <div className={styles.seats}>
        <p><strong>{v.seats.count}</strong> riders counted · {v.seats.seats} seats</p>
        <Meter value={v.seats.count} max={Math.max(v.seats.seats, v.seats.count)} target={v.seats.seats} family={v.seats.count > v.seats.seats ? "apricot" : "sky"}
          label={`${v.seats.count} counted of ${v.seats.seats} seats`} />
        <p className={styles.note}>Last staff count <time dateTime={v.seats.at}>{ist(v.seats.at)} IST</time>{v.seats.corrected ? " (corrected)" : ""} · not a live count</p>
      </div>}
    <a className={styles.action} href={v.action.href}>{v.action.label}</a>
    {v.action.hint && <p className={styles.hint}>{v.action.hint}</p>}
  </section>;
}

/** The hero for a running trip, from the same polled record and figures the live sheet uses. */
export function tripHeroView(data: StudentTimeline, f: { offline: boolean; status: string; minutes: number | null; upper: number | null;
  replacement: string | null }): MyBusView {
  const pickupIndex = data.timeline.findIndex(t => t.pickup), pickup = data.timeline[pickupIndex];
  const lastPassed = data.timeline.reduce((last, t, i) => t.passed ? i : last, -1);
  const arrived = Boolean(pickup && (pickup.passed || pickup.arrival));
  const near = !arrived && (data.closeToPickup || (f.minutes !== null && f.minutes <= 5));
  const unknown = f.offline || f.status === "breakdown" || (data.state === "no-signal" && lastPassed < 0);
  const freshness: MyBusView["freshness"] = f.offline ? { tone: "offline", text: "Offline · last update kept", at: data.observedAt }
    : data.usedBackup ? { tone: "recent", text: "Approximate · rider backup", at: null }
    : data.state === "fresh" ? { tone: "live", text: data.mode === "simulated" ? "Simulated position" : "Live position", at: data.observedAt }
    : data.state === "recent" ? { tone: "recent", text: "Position not recent", at: data.observedAt }
    : { tone: "none", text: "No bus signal · timetable times", at: null };
  const from = pickup?.expected ?? null;
  const to = from && f.minutes !== null && f.upper !== null ? new Date(Date.parse(data.estimatedAt) + f.upper * 60_000).toISOString() : null;
  return {
    route: data.route, direction: data.direction, vehicle: data.vehicle, simulated: data.mode === "simulated",
    stop: pickup?.label ?? "Your stop", day: null,
    window: f.status !== "breakdown" && !f.offline && from && f.minutes !== null ? { kind: "estimate", from, to } : null,
    eta: f.status === "breakdown" ? { word: f.replacement ? "Replacement bus coming" : "Service interrupted" }
      : arrived ? { word: "Bus has reached your stop" } : f.minutes === null ? { word: "No live estimate" } : f.minutes === 0 ? { word: "Due now" }
      : { low: f.minutes, high: f.upper },
    freshness, step: arrived ? 3 : near ? 2 : 1,
    tone: f.status === "breakdown" ? "stopped" : f.status === "delayed" ? "late" : "calm",
    stops: data.timeline.map(t => ({ id: t.id, label: t.label, pickup: t.pickup, passed: t.passed })),
    busAfter: unknown ? null : lastPassed,
    seats: data.seats && data.occupancy ? { count: data.occupancy.count, seats: data.seats, at: data.occupancy.at, corrected: data.occupancy.corrected } : "none",
    alert: f.status === "breakdown" ? { title: f.replacement ? `${f.replacement} will pick you up` : "This bus has stopped service", body: null }
      : f.status === "delayed" ? { title: (pickup?.delay ?? 0) > 0 ? `Running about ${pickup!.delay} min late` : "Running late", body: null, href: "#bus-notices", link: "Read the notice" } : null,
    action: f.status === "breakdown" ? { label: "Read the notice", href: "#bus-notices" }
      : !arrived && pickupIndex >= 0 ? { label: "Scan to board", href: "#bus-boarding", hint: "Opens the scanner lower on this page." }
      : { label: "See full route", href: "#bus-stops-heading" },
  };
}
