import type { ReactNode } from "react";
import styles from "./transport-ops.module.css";
import { Meter } from "./design-charts";
import type { TriageItem, VehicleStatusRow, PassRegister } from "../../lib/transport/ops-overview";

// Transport office and driver-office visuals (Design Bible p25, rows 230, 233-236, 240, 242). Real records only; each drawing
// sits beside its words, and an empty board says what is missing and where to set it up. Nothing here changes a record.

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayName = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ist = (d: Date | string) => `${clock.format(new Date(d))} IST`;
const ago = (seconds: number) => seconds < 90 ? `${Math.max(0, Math.round(seconds))} s ago` : seconds < 5400 ? `${Math.round(seconds / 60)} min ago` : `${Math.round(seconds / 3600)} h ago`;

/** Empty board: what is missing and the step that adds it. */
export function OpsEmpty({ children, href, action }: { children: ReactNode; href?: string; action?: string }) {
  return <p className={`empty-state ${styles.empty}`}>{children}{href && action && <> <a href={href}>{action}</a></>}</p>;
}

/* ───────── Row 235: incident queue by urgency ───────── */

const levels = [
  { key: "now", title: "Act now", family: "rose" },
  { key: "today", title: "Today", family: "apricot" },
  { key: "later", title: "When free", family: "sky" },
] as const;
const kindWord = { sos: "SOS", disruption: "Disruption", lost: "Lost item" } as const;

export function TriageBoard({ items, title }: { items: readonly TriageItem[]; title: string }) {
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    {items.length ? <div className={styles.columns} role="group" aria-label={`${title}: ${levels.map(l => `${items.filter(i => i.level === l.key).length} ${l.title.toLowerCase()}`).join(", ")}`}>
      {levels.map(l => { const cards = items.filter(i => i.level === l.key);
        return <div key={l.key} className={styles.column} data-family={l.family}>
          <h4>{l.title} <span>{cards.length}</span></h4>
          {cards.length ? <ul>{cards.map(c => <li key={c.key}><a href={c.href}>
            <small className={styles.kicker}>{kindWord[c.kind]}{c.at && c.kind !== "lost" ? ` · ${ist(c.at)}` : ""}</small>
            <strong>{c.title}</strong><span>{c.detail}</span></a></li>)}</ul> : <p>Nothing here</p>}
        </div>; })}
    </div> : <OpsEmpty>Nothing waiting: no rider SOS in the last 24 hours, no open bus disruption and no lost-item report to review.</OpsEmpty>}
    {items.length > 0 && <p className={styles.note}>Act now: SOS in the last 2 hours, an injury, or an overdue promised update. Each card opens its full record lower on this page.</p>}
  </figure>;
}

/* ───────── Row 236: vehicle status ───────── */

const stateWords = { "on-trip": "On a live trip", ready: "Ready", repair: "Needs repair", retired: "Retired" } as const;
const stateFamily = { "on-trip": "mint", ready: "sky", repair: "apricot", retired: "lavender" } as const;
const gpsWords = { "no device": "No GPS phone bound", "off duty": "No active live trip", waiting: "Waiting for this trip's first ping", stale: "GPS signal stale", receiving: "GPS reaching College OS" } as const;

export function VehicleStatusBoard({ rows, title, now, setupHref }: { rows: readonly VehicleStatusRow[]; title: string; now: number; setupHref: string }) {
  if (!rows.length) return <figure className={styles.figure}><figcaption className={styles.title}>{title}</figcaption>
    <OpsEmpty href={setupHref} action="Go to setup to add a bus">No buses are recorded yet.</OpsEmpty></figure>;
  const order = ["on-trip", "ready", "repair", "retired"] as const;
  const counts = order.map(k => [k, rows.filter(r => r.state === k).length] as const).filter(([, n]) => n);
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <p className={styles.stack} role="img" aria-label={`${title}: ${counts.map(([k, n]) => `${n} ${stateWords[k].toLowerCase()}`).join(", ")}`}>
      {counts.map(([k, n]) => <span key={k} data-family={stateFamily[k]} style={{ flexGrow: n }} />)}</p>
    <p className={styles.key}>{counts.map(([k, n]) => <span key={k} data-family={stateFamily[k]}>{stateWords[k]} {n}</span>)}</p>
    <ul className={styles.tiles}>{rows.map(r => <li key={r.id} className={styles.tile} data-family={stateFamily[r.state]}>
      <strong>{r.label}</strong>
      <span className={styles.chip}>{stateWords[r.state]}</span>
      <small>{r.gps ? gpsWords[r.gps] : "Not in the GPS check"}{r.last_ping ? ` · last ping ${ago((now - new Date(r.last_ping).getTime()) / 1000)}` : ""}</small>
      <small>{r.seats} seats · {r.permitted} riders permitted · {plural(r.upcoming, "trip")} to run{r.open_repairs ? ` · ${plural(r.open_repairs, "open repair")}` : ""}</small>
    </li>)}</ul>
  </figure>;
}

/* ───────── Row 242: signal freshness ───────── */

export type FreshBus = { key: string; label: string; detail?: string; received: Date | string | null };
const STALE = 90, SCALE = 600;

/** How long since each bus's last accepted position: a bar per bus on a 10-minute scale, with the 90-second stale line. */
export function FreshnessBars({ buses, now, title }: { buses: readonly FreshBus[]; now: number; title: string }) {
  if (!buses.length) return null;
  const age = (b: FreshBus) => b.received === null ? null : Math.max(0, (now - new Date(b.received).getTime()) / 1000);
  const words = buses.map(b => { const a = age(b); return `${b.label}: ${a === null ? "no position yet" : `${ago(a)}, ${a > STALE ? "stale" : "fresh"}`}`; }).join("; ");
  const W = 320, rowH = 26, H = buses.length * rowH + 18, x0 = 0, span = W, x = (s: number) => x0 + span * Math.min(s, SCALE) / SCALE;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img" aria-label={`${title}. ${words}.`}>
      {buses.map((b, i) => { const a = age(b), y = i * rowH;
        return <g key={b.key} data-state={a === null ? "waiting" : a > STALE ? "stale" : "fresh"}>
          <rect x={0} y={y + 14} width={W} height={6} rx={3} className={styles.track} />
          {a !== null && <rect x={0} y={y + 14} width={Math.max(6, x(a))} height={6} rx={3} className={styles.fill} />}
          <text x={0} y={y + 10} className={styles.label}>{b.label}</text>
          <text x={W} y={y + 10} textAnchor="end" className={styles.axis}>{a === null ? "No position yet" : ago(a)}</text>
        </g>; })}
      <line x1={x(STALE)} x2={x(STALE)} y1={0} y2={H - 14} className={styles.staleLine} />
      <text x={x(STALE) + 4} y={H - 2} className={styles.axis}>90 s: stale</text>
      <text x={W} y={H - 2} textAnchor="end" className={styles.axis}>10 min+</text>
    </svg>
    <p className={styles.key}><span data-family="mint">Fresh, under 90 seconds</span><span data-family="apricot">Stale</span></p>
  </figure>;
}

/* ───────── Row 230: driver assignment board ───────── */

export type BoardTrip = { id: string; day: string; departure: string; vehicle: string; route: string; mode: "live" | "simulated"; state: string; operator: string | null };

/** The next 7 service days as columns; every scheduled or running trip shows its driver, or a clear "No driver" gap. */
export function DriverBoard({ trips, today, title, drivers }: { trips: readonly BoardTrip[]; today: string; title: string; drivers: number }) {
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${today}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
  const shown = trips.filter(t => days.includes(t.day) && (t.state === "scheduled" || t.state === "active"));
  const open = shown.filter(t => !t.operator).length;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    {!drivers && <OpsEmpty href="#trip-operations-drivers" action="Then set up each driver's phone">No staff member holds the driver role yet, so no trip can be given a driver. Ask the college admin to add your drivers.</OpsEmpty>}
    {shown.length ? <>
      <p className={styles.note}>{plural(shown.length, "trip")} in the next 7 days · {open ? `${open} without a driver` : "every trip has a driver"}</p>
      <div className={styles.days}>{days.filter(d => shown.some(t => t.day === d)).map(d => <dl key={d} className={styles.day} data-today={d === today || undefined}>
        <dt>{d === today ? "Today" : dayName.format(new Date(`${d}T00:00:00Z`))}</dt>
        {shown.filter(t => t.day === d).sort((a, b) => a.departure.localeCompare(b.departure)).map(t =>
          <dd key={t.id} data-open={!t.operator || undefined}>
            <span className={styles.time}>{t.departure}</span>
            <span><strong>{t.vehicle}</strong> <small>{t.route}{t.mode === "simulated" ? " · Fictional" : ""}{t.state === "active" ? " · on the road" : ""}</small></span>
            <span className={styles.who}>{t.operator ?? "No driver"}</span>
          </dd>)}
      </dl>)}</div>
    </> : <OpsEmpty href="#trip-operations" action="Create trips">No trips are scheduled for the next 7 days.</OpsEmpty>}
  </figure>;
}

/* ───────── Row 233: pass register ───────── */

export function PassRegisterView({ data, title }: { data: PassRegister; title: string }) {
  if (!data.riders && !data.valid && !data.pending && !data.expired && !data.revoked)
    return <figure className={styles.figure}><figcaption className={styles.title}>{title}</figcaption>
      <OpsEmpty>No rider has chosen a bus route yet, so there is no pass to issue. Riders choose their route and stop in My bus once a route is published.</OpsEmpty></figure>;
  const figures = [["Riders with a route", data.riders], ["Valid passes", data.valid], ["Starting later", data.pending], ["Ending within 14 days", data.expiring], ["Riders without a pass", data.without]] as const;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <dl className={styles.figures}>{figures.map(([label, n]) => <div key={label} data-attention={(label === "Riders without a pass" || label === "Ending within 14 days") && n > 0 || undefined}>
      <dt>{label}</dt><dd>{n}</dd></div>)}</dl>
    {data.routes.length > 0 && <ul className={styles.coverage}>{data.routes.map(r => <li key={r.route}>
      <span><strong>{r.route}</strong> <small>{r.covered} of {r.riders} riders hold a pass</small></span>
      <Meter value={r.covered} max={r.riders} family={r.covered < r.riders ? "apricot" : "mint"} label={`${r.covered} of ${r.riders}`} decorative />
    </li>)}</ul>}
    <p className={styles.note}>{[data.expired && `${data.expired} expired`, data.revoked && `${data.revoked} revoked`, data.route_changed && `${data.route_changed} no longer match the rider's route`].filter(Boolean).join(" · ") || "No expired, revoked or out-of-date passes."}</p>
  </figure>;
}

/* ───────── Row 234: boarding timeline ───────── */

export type TripLoad = { id: string; day: string; departure: string; vehicle: string; route: string; boarded: number; assigned: number; capacity: number; state: string };

/** Started trips, newest first: QR boardings against riders expected on the trip, with the permitted-riders mark. Counts only. */
export function BoardingTimeline({ loads, title, today }: { loads: readonly TripLoad[]; title: string; today: string }) {
  if (!loads.length) return null;
  const max = Math.max(...loads.map(l => Math.max(l.capacity, l.assigned, l.boarded)));
  const pct = (n: number) => `${Math.min(100, 100 * n / max)}%`;
  const days = [...new Set(loads.map(l => l.day))];
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.timeline}>{days.map(d => <li key={d}>
      <h4>{d === today ? "Today" : dayName.format(new Date(`${d}T00:00:00Z`))}</h4>
      <ul>{loads.filter(l => l.day === d).map(l => <li key={l.id} className={styles.load}>
        <span className={styles.time}>{l.departure}</span>
        <span className={styles.loadText}><strong>{l.vehicle}</strong> <small>{l.route}{l.state === "active" ? " · on the road" : ""}</small></span>
        <span className={styles.loadBar} aria-hidden="true">
          <span className={styles.loadExpected} style={{ inlineSize: pct(l.assigned) }} />
          <span className={styles.loadBoarded} style={{ inlineSize: pct(l.boarded) }} />
          <span className={styles.loadLimit} style={{ insetInlineStart: pct(l.capacity) }} />
        </span>
        <span className={styles.num}>{l.boarded} of {l.assigned} boarded</span>
      </li>)}</ul>
    </li>)}</ol>
    <p className={styles.key}><span data-family="mint">Boarded by QR</span><span data-family="track">Riders expected</span><span data-family="limit">Riders permitted</span></p>
    <p className={styles.note}>A missing QR check-in does not prove a rider was absent.</p>
  </figure>;
}

/* ───────── Row 240: feasible route compare ───────── */

export type MergePair = { routes: string; shared: number; a: number; b: number; sa: number; sb: number };

/** Route pairs that pass the merge screen: each route's recorded boardings as a share of seats run, against the 40% screen line. */
export function MergeCompare({ pairs, title }: { pairs: readonly MergePair[]; title: string }) {
  if (!pairs.length) return null;
  const share = (n: number, seats: number) => Math.round(100 * n / seats);
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.pairs}>{pairs.map(p => { const [ra, rb] = p.routes.split(" + ");
      return <li key={p.routes}>
        <strong>{p.routes}</strong> <small>{plural(p.shared, "shared stop")}</small>
        {([[ra, p.a, p.sa], [rb, p.b, p.sb]] as const).map(([name, n, seats]) => <span key={name} className={styles.pairRow}>
          <span>{name}</span>
          <span className={styles.pairBar} aria-hidden="true"><span style={{ inlineSize: `${Math.min(100, share(n, seats))}%` }} /><i style={{ insetInlineStart: "40%" }} /></span>
          <span className={styles.num}>{share(n, seats)}% of seats</span>
        </span>)}
        <small>Together: {p.a + p.b} boardings for {Math.max(p.sa, p.sb)} seats on the larger route ({share(p.a + p.b, Math.max(p.sa, p.sb))}%).</small>
      </li>; })}</ul>
    <p className={styles.key}><span data-family="lavender">Boardings as a share of seats run</span><span data-family="limit">40% screening line</span></p>
  </figure>;
}

/* ───────── Row 241: simulation zone ───────── */

/** A clearly marked fictional-rehearsal area: striped edge, its own heading and a plain reminder that nothing reaches riders as real. */
export function RehearsalZone({ on, children }: { on: boolean; children?: ReactNode }) {
  return <div className={styles.rehearsal} data-on={on || undefined}>
    <p className={styles.rehearsalTag}><span aria-hidden="true">◇</span> Fictional rehearsal {on ? "is on" : "is off"}</p>
    {!children && <p className={styles.note}>{on ? "Simulated trips use made-up positions you type in. Riders see them marked as simulated, and they never count as live service."
      : "Typed-in practice positions are switched off for this college, so a simulated trip shows no bus position. Live trips are not affected."}</p>}
    {children}
  </div>;
}
