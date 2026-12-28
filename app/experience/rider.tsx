import { wallTime } from "../../lib/time-format";
import Link from "next/link";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { transportCatalog, type TransportRoute } from "../../lib/transport/catalog";
import { upcomingRiderTrips } from "../../lib/transport/rider-schedule";
import { riderDisruptions } from "../../lib/transport/disruptions";
import { verifiedEmergency } from "../../lib/campus-extra";
import { transportGuidance } from "../../lib/transport/safety-office";
import { MyBusHero, type MyBusView } from "./rider-charts";
import styles from "./rider-charts.module.css";

// Student My bus (Design Bible p23-25, Mobility; rows 216, 218, 227, 231, 362). Built from the rider's own route choice,
// dated trips, published weekly timetable and notices, with the same scoping as the queries behind the page. No coordinates.
// While a trip runs, the live page draws the hero from its polled record instead (pass live=true here).

const IST = "Asia/Kolkata";
const weekday = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const todayIst = () => new Intl.DateTimeFormat("en-CA", { timeZone: IST }).format(new Date());
// 24-hour "HH:MM" for comparing with stored times, never shown.
const nowIst = () => new Intl.DateTimeFormat("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isoWeekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
const hm = (base: string, minutes: number) => {
  const [h, m] = base.split(":").map(Number), total = h * 60 + m + Math.round(minutes);
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};
const istInstant = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`).toISOString();
const dayWords = (day: string, today: string) => day === today ? "Today" : day === addDays(today, 1) ? "Tomorrow"
  : new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function nextWeekly(route: TransportRoute, offset: number, today: string, now: string) {
  const start = isoWeekday(today);
  for (let k = 0; k < 8; k++) {
    const wd = ((start - 1 + k) % 7) + 1;
    const hit = route.schedules.filter(s => s.day === wd).map(s => ({ ...s, pickup: hm(s.departure, offset) }))
      .filter(s => k > 0 || s.pickup >= now).sort((a, b) => a.pickup.localeCompare(b.pickup))[0];
    if (hit) return { day: addDays(today, k), pickup: hit.pickup, vehicle: hit.vehicle };
  }
  return null;
}

async function riderRoute(scope: Scope) {
  if (scope.role !== "student") return null;
  const catalog = await transportCatalog(scope);
  const route = catalog?.routes.find(r => r.id === catalog.choice?.route_id);
  const stop = route?.stops.find(t => t.id === catalog?.choice?.stop_id);
  return route && stop ? { route, stop } : null;
}

/** The My bus hero while no trip is running (the live page draws its own from the polled trip). Students with a saved route and stop. */
export async function RiderMyBus({ scope, live }: { scope: Scope; live: boolean }) {
  const mine = live ? null : await riderRoute(scope);
  if (!mine) return null;
  const { route, stop } = mine;
  const [trips, notices] = await Promise.all([upcomingRiderTrips(scope), riderDisruptions(scope)]);
  const today = todayIst(), now = nowIst();
  const ahead = trips.filter(t => t.day > today || (t.day === today && t.pickup_at >= now));
  const next = ahead.find(t => t.state === "scheduled");
  const cancelled = ahead.find(t => t.state === "cancelled" && (!next || `${t.day} ${t.pickup_at}` <= `${next.day} ${next.pickup_at}`));
  const weekly = next ? null : nextWeekly(route, stop.offset, today, now);
  const latest = new Map<string, (typeof notices)[number]>();
  for (const n of notices) if (!latest.has(n.id)) latest.set(n.id, n);
  const notice = [...latest.values()].find(n => !n.expired && n.stage !== "all_clear");
  const pickup = next ? { day: next.day, time: next.pickup_at } : weekly ? { day: weekly.day, time: weekly.pickup } : null;
  const hero: MyBusView = {
    route: route.label, direction: route.direction, vehicle: weekly?.vehicle ?? null, simulated: next?.mode === "simulated",
    stop: stop.label, day: pickup ? dayWords(pickup.day, today) : null,
    window: pickup ? { kind: "scheduled", from: istInstant(pickup.day, pickup.time), to: null } : null,
    eta: pickup ? null : { word: "No trips published yet" },
    freshness: next ? { tone: "plan", text: next.mode === "simulated" ? "Simulated trip · timetable time" : "Planned time. You see the bus live once the trip starts", at: null }
      : weekly ? { tone: "plan", text: "Planned time, from the weekly timetable", at: null }
      : { tone: "none", text: "Nothing scheduled for your stop", at: null },
    step: pickup ? 0 : null,
    tone: cancelled ? "stopped" : notice ? "late" : "calm",
    stops: route.stops.map(t => ({ id: t.id, label: t.label, pickup: t.id === stop.id, passed: false })),
    busAfter: null, seats: null,
    alert: cancelled ? { title: `Trip cancelled: ${dayWords(cancelled.day, today)} at ${wallTime(cancelled.pickup_at)}`, body: null, href: "#bus-notices", link: "Read the notice" }
      : notice ? { title: notice.stage === "cancelled" ? "Trip cancelled" : "New bus notice", body: notice.body, lang: notice.locale, href: "#bus-notices", link: "Read the notice" }
      : null,
    action: { label: "See full route", href: `#route-${route.id}`,
      hint: pickup ? undefined : "Trips appear here once the transport office publishes them. Ask the office if your bus runs but isn’t shown." },
  };
  return <MyBusHero view={hero} />;
}

/** Rows 231 and 218: the rider's own route timetable (with the time at their stop) and stop list. */
export async function RiderRoute({ scope }: { scope: Scope }) {
  const mine = await riderRoute(scope);
  if (!mine) return null;
  const { route, stop } = mine;
  const today = todayIst();
  const first = route.stops[0], last = route.stops.at(-1)!;
  const arrival = route.direction === "inbound" ? "Campus arrival" : "Final stop";
  const weekdayToday = isoWeekday(today);
  return <div className={styles.grid}>
      <section className="panel stack" aria-label="Your route timetable">
        <h2>Your route timetable</h2>
        <p className="meta">{route.label} · the weekly times. Your stop’s time adds its minutes from the first stop.</p>
        {route.schedules.length ? <div className={styles.scroll}><table className={styles.table}>
          <thead><tr><th scope="col">Day</th><th scope="col">Leaves {first.label}</th><th scope="col">At your stop</th><th scope="col">{arrival}</th></tr></thead>
          <tbody>{route.schedules.map(t => <tr key={t.id} data-today={t.day === weekdayToday || undefined}>
            <th scope="row">{weekday[t.day]}{t.day === weekdayToday && <span className={styles.today}> · today</span>}</th>
            <td>{wallTime(t.departure)}</td><td data-mine="true">{wallTime(hm(t.departure, stop.offset))}</td><td>{wallTime(hm(t.departure, last.offset))}</td>
          </tr>)}</tbody>
        </table></div> : <p className="empty-state">No weekly service is published for your route yet. The transport office adds it.</p>}
        {route.schedules.length > 0 && <p className="meta">Bus: {[...new Set(route.schedules.map(t => t.vehicle))].join(", ")}. Holidays and notices can change a day’s trip.</p>}
      </section>
      <section className="panel stack" aria-label="Stops on your route">
        <h2>Stops on your route</h2>
        <ol className={styles.stops}>{route.stops.map(t => <li key={t.id} data-mine={t.id === stop.id || undefined}>
          <span aria-hidden="true" />
          <span><strong>{t.label}</strong>{t.id === stop.id && <span className={styles.mine}>Your stop</span>}</span>
          <small>+{t.offset} min</small>
        </li>)}</ol>
        <p className="meta">Minutes are counted from the departure at {first.label}. To change your stop, use the route card below.</p>
      </section>
    </div>;
}

/** Row 227: a calm card that says whether approved emergency steps exist and who approved them. No phone numbers. */
export async function RiderSafety({ scope }: { scope: Scope }) {
  if (scope.role !== "student") return null;
  const [guidance, verified] = await Promise.all([transportGuidance(scope), verifiedEmergency(scope)]);
  const current = guidance.find(g => g.approved);
  const approved = current && verified?.id === current.id ? verified : null;
  return <section className="panel stack" aria-label="Bus safety">
    <h2>Bus safety</h2>
    {current ? <p>Your college has published emergency steps for the bus.{approved ? ` Approved by ${approved.approved_by}, principal, on ${approved.approved_at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: IST })}.` : ""}</p>
      : <p className="empty-state">No approved emergency steps are published yet. In immediate danger, seek emergency help directly when safe.</p>}
    <p className="meta">This card does not send an alert. On a trip you boarded, the help button appears on this page.</p>
    <p><Link className="button secondary" href={`/transport/safety?${workspaceQuery(scope)}`}>Read the safety steps</Link></p>
  </section>;
}
