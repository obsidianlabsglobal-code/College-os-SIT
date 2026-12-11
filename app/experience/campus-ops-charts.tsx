import { clockTime, axisClock } from "../../lib/time-format";
import type { CSSProperties, ReactNode } from "react";
import styles from "./campus-ops-charts.module.css";

// Campus operations visuals (Design Bible p24, p25, p27), drawn only from real records: the bus pass as a wallet card,
// pickup estimate changes, passenger counts against capacity, repairs over time, final-stop punctuality, a week of room
// time, and monthly resource figures with their units. Each chart sits beside words that state the same figures.

const IST = "Asia/Kolkata";
const dayMonth = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const clock = { format: (d: Date | string | number) => clockTime(d, IST) };
const num = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const pct = (v: number, max: number) => `${max > 0 ? Math.min(100, Math.max(0, 100 * v / max)) : 0}%`;

/* ───────── TR: pass wallet ───────── */

/** A transport pass shown as a wallet card. The children carry the pass's own wording; the card adds the validity bar. */
export function WalletPass({ tone, starts, ends, today, children }: { tone: "valid" | "waiting" | "ended"; starts: string; ends: string; today: string; children: ReactNode }) {
  const day = 86_400_000, from = Date.parse(`${starts}T00:00:00Z`), to = Date.parse(`${ends}T00:00:00Z`), now = Date.parse(`${today}T00:00:00Z`);
  const total = Math.round((to - from) / day) + 1, used = Math.min(total, Math.max(0, Math.round((now - from) / day) + 1));
  const left = Math.max(0, total - used);
  return <div className={styles.wallet} data-tone={tone}>
    <div className={styles.walletTop} aria-hidden="true"><span>College bus pass</span><span className={styles.walletChip} /></div>
    {children}
    {tone === "valid" && <div className={styles.walletUse}>
      <span className={styles.walletTrack} aria-hidden="true"><span style={{ inlineSize: pct(used, total) }} /></span>
      <span>{left === 0 ? "Last day of this pass" : `${plural(left, "day", "days")} left of ${total}`}</span>
    </div>}
    <div className={styles.walletEnds} aria-hidden="true"><span>{dayMonth(starts)}</span><span>{dayMonth(ends)}</span></div>
  </div>;
}

/* ───────── TR: pickup estimate history ───────── */

export type EtaChange = { at: string; expected: string };

/** How the pickup estimate moved during this trip: one row per change, with the minutes it moved by. */
export function EtaHistory({ scheduled, changes }: { scheduled: string; changes: readonly EtaChange[] }) {
  if (changes.length < 2) return null;
  const shown = changes.slice(-6);
  return <div className={styles.etaHistory}>
    <h3>How your pickup estimate changed</h3>
    <ol className={styles.etaSteps}>
      <li data-kind="plan"><time dateTime={scheduled}>{clock.format(new Date(scheduled))}</time><span>Scheduled pickup</span></li>
      {shown.map((c, i) => {
        const prev = i ? shown[i - 1] : changes[changes.length - shown.length - 1];
        const moved = prev ? Math.round((Date.parse(c.expected) - Date.parse(prev.expected)) / 60_000) : null;
        return <li key={c.at} data-kind={moved === null ? "first" : moved > 0 ? "later" : "earlier"}>
          <time dateTime={c.expected}>{clock.format(new Date(c.expected))}</time>
          <span>{moved === null ? "First estimate" : moved > 0 ? `${plural(moved, "minute", "minutes")} later` : `${plural(-moved, "minute", "minutes")} earlier`}
            {" "}· at {clock.format(new Date(c.at))} IST</span>
        </li>;
      })}
    </ol>
    <p className={styles.note}>Worked out from where the bus was at each time on this trip.</p>
  </div>;
}

/* ───────── TO: capacity bars ───────── */

export type CapacityRow = { key: string; label: string; count: number | null; seats: number | null; capacity: number };

/** Latest staff count per active trip against seats (dashed mark) and permitted riders (solid mark). Over the limit is red with words. */
export function CapacityBars({ rows, title }: { rows: readonly CapacityRow[]; title: string }) {
  if (!rows.length) return null;
  const max = Math.max(...rows.map(r => Math.max(r.capacity, r.count ?? 0))) * 1.08;
  const over = rows.filter(r => r.count !== null && r.count > r.capacity).length;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.bars}>{rows.map(r => {
      const isOver = r.count !== null && r.count > r.capacity;
      return <li key={r.key} className={styles.barRow} data-over={isOver || undefined}>
        <span className={styles.barLabel}>{r.label}</span>
        <span className={styles.track} aria-hidden="true">
          {r.count !== null && <span className={styles.fill} style={{ inlineSize: pct(r.count, max) }} />}
          {r.seats !== null && <span className={styles.seatMark} style={{ insetInlineStart: pct(r.seats, max) }} />}
          <span className={styles.limitMark} style={{ insetInlineStart: pct(r.capacity, max) }} />
        </span>
        <span className={styles.value}>{r.count === null ? "No count" : `${r.count} of ${r.capacity}`}{isOver && <em>Over the limit</em>}</span>
      </li>;
    })}</ul>
    <p className={styles.key}><span data-tone="fill">Last staff count</span><span data-tone="seats">Seats</span><span data-tone="limit">Riders permitted</span></p>
    {over > 0 && <p className={styles.note}>{plural(over, "trip is", "trips are")} above the permitted number of riders.</p>}
  </figure>;
}

/* ───────── TO: repair timeline ───────── */

export type Repair = { id: string; vehicle: string; summary: string; recorded: string; service: string | null; cleared: string | null };

/** Each repair as a bar from the day it was logged to the day it was cleared (or today, still open), with the service day marked. */
export function RepairTimeline({ items, today, title }: { items: readonly Repair[]; today: string; title: string }) {
  if (!items.length) return null;
  const t = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
  const start = Math.min(...items.map(i => t(i.recorded))), end = Math.max(t(today), ...items.map(i => t(i.cleared ?? today))) + 86_400_000;
  const at = (iso: string) => pct(t(iso) - start, end - start);
  const span = (a: string, b: string) => pct(t(b) - t(a) + 86_400_000, end - start);
  const open = items.filter(i => !i.cleared).length;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.repairs}>{items.map(i => {
      const days = Math.round((t(i.cleared ?? today) - t(i.recorded)) / 86_400_000);
      return <li key={i.id} data-open={!i.cleared || undefined}>
        <p><strong>{i.vehicle}</strong> · {i.summary}</p>
        <span className={styles.repairTrack} aria-hidden="true">
          <span className={styles.repairBar} style={{ insetInlineStart: at(i.recorded), inlineSize: span(i.recorded, i.cleared ?? today) }} />
          {i.service && <span className={styles.repairService} style={{ insetInlineStart: at(i.service) }} />}
        </span>
        <p className={styles.note}>Logged {dayMonth(i.recorded)}{i.service ? ` · serviced ${dayMonth(i.service)}` : ""}
          {i.cleared ? ` · cleared ${dayMonth(i.cleared)} (${days === 0 ? "same day" : plural(days, "day", "days")})` : ` · open for ${plural(days, "day", "days")}`}</p>
      </li>;
    })}</ol>
    <div className={styles.ends} aria-hidden="true"><span>{dayMonth(new Date(start).toISOString().slice(0, 10))}</span><span>Today</span></div>
    <p className={styles.key}><span data-tone="cleared">Cleared</span><span data-tone="open">Still open</span><span data-tone="service">Service day</span></p>
    <p className={styles.note}>{open ? `${plural(open, "repair is", "repairs are")} still open.` : "Every repair shown is cleared."}</p>
  </figure>;
}

/* ───────── TO: punctuality trend ───────── */

export type PunctualDay = { day: string; samples: number; on_time: number; late_minutes: number | null };

/** Thirty days of completed trips with a staff-confirmed final-stop arrival: on time (green) and late (orange) per day. */
export function PunctualityTrend({ days, today, title }: { days: readonly PunctualDay[]; today: string; title: string }) {
  if (!days.some(d => d.samples > 0)) return null;
  const end = Date.parse(`${today}T00:00:00Z`);
  const axis = Array.from({ length: 30 }, (_, i) => new Date(end - (29 - i) * 86_400_000).toISOString().slice(0, 10));
  const byDay = new Map(days.map(d => [d.day, d]));
  const max = Math.max(...days.map(d => d.samples));
  const W = 300, H = 96, bw = W / 30, y = (v: number) => H * v / max;
  const total = days.reduce((n, d) => n + d.samples, 0), onTime = days.reduce((n, d) => n + d.on_time, 0);
  const label = `${title}: ${onTime} of ${total} trips on time across ${plural(days.filter(d => d.samples).length, "day", "days")}. `
    + days.filter(d => d.samples).map(d => `${dayMonth(d.day)} ${d.on_time} of ${d.samples}`).join(", ") + ".";
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H + 2}`} className={styles.svg} role="img" aria-label={label}>
      <line x1={0} x2={W} y1={H + 1} y2={H + 1} className={styles.base} />
      {axis.map((iso, i) => {
        const d = byDay.get(iso);
        if (!d?.samples) return <rect key={iso} x={i * bw + bw * .4} width={bw * .2} y={H - 1} height={1} className={styles.none} />;
        const late = d.samples - d.on_time;
        return <g key={iso}><title>{`${dayMonth(iso)}: ${d.on_time} of ${d.samples} on time${d.late_minutes !== null ? `, late ones ${d.late_minutes} min late on average` : ""}`}</title>
          <rect x={i * bw + bw * .15} width={bw * .7} y={H - y(d.samples)} height={y(late)} className={styles.late} rx={1.5} />
          <rect x={i * bw + bw * .15} width={bw * .7} y={H - y(d.on_time)} height={y(d.on_time)} className={styles.onTime} rx={1.5} />
        </g>;
      })}
    </svg>
    <div className={styles.ends} aria-hidden="true"><span>{dayMonth(axis[0])}</span><span>Today</span></div>
    <p className={styles.key}><span data-tone="onTime">On time</span><span data-tone="late">Late</span></p>
    <details className={styles.dayTable}><summary>Day by day</summary>
      <div className={styles.scroll}><table><thead><tr><th scope="col">Day</th><th scope="col">Trips</th><th scope="col">On time</th><th scope="col">Average late</th></tr></thead>
        <tbody>{days.filter(d => d.samples).map(d => <tr key={d.day}><th scope="row">{dayMonth(d.day)}</th><td>{d.samples}</td><td>{d.on_time}</td>
          <td>{d.late_minutes === null ? "—" : `${d.late_minutes} min`}</td></tr>)}</tbody></table></div>
    </details>
  </figure>;
}

/* ───────── OP: a week of room time ───────── */

export type Span = { starts_at: Date; ends_at: Date };
export type RoomDay = { date: string; label: string; opens: Date; closes: Date; taken: (Span & { kind: string })[]; waiting?: Span[]; free: Span[] };
const kindWords: Record<string, string> = { class: "class", exam: "exam", booked: "booking", event: "event" };

/** Week grid: one row per day from opening to closing time; taken time in blue, waiting requests hatched, free time green.
 * `slot` renders what sits next to each free gap (a booking drawer), so the request starts from the chosen time. */
export function WeekTrack({ days, title, slot, listTaken }: { days: readonly RoomDay[]; title: string; slot?: (day: RoomDay, free: Span) => ReactNode; listTaken?: boolean }) {
  if (!days.length) return null;
  const first = days[0], hours = (+first.closes - +first.opens) / 3_600_000;
  const step = hours > 12 ? 4 : 2;
  const ticks = Array.from({ length: Math.floor(hours / step) + 1 }, (_, i) => new Date(+first.opens + i * step * 3_600_000));
  const range = (s: Span) => `${clock.format(s.starts_at)}–${clock.format(s.ends_at)}`;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.weekHours} aria-hidden="true">{ticks.map(t => <span key={+t} style={{ insetInlineStart: pct(+t - +first.opens, +first.closes - +first.opens) }}>{axisClock(t, IST)}</span>)}</div>
    <ol className={styles.week}>{days.map(d => {
      const span = +d.closes - +d.opens;
      const place = (s: Span) => ({ insetInlineStart: pct(Math.max(0, +s.starts_at - +d.opens), span), inlineSize: pct(Math.min(+s.ends_at, +d.closes) - Math.max(+s.starts_at, +d.opens), span) });
      const words = `${d.label}: ${d.free.length ? `free ${d.free.map(range).join(", ")}` : "no free time"}`
        + (d.taken.length ? `; taken ${d.taken.map(t => `${range(t)} ${kindWords[t.kind] ?? t.kind}`).join(", ")}` : "")
        + (d.waiting?.length ? `; waiting requests ${d.waiting.map(range).join(", ")}` : "");
      return <li key={d.date}>
        <span className={styles.weekDay}>{d.label}</span>
        <div className={styles.weekTrack} role="img" aria-label={words}>
          {d.free.map(f => <span key={`f${+f.starts_at}`} className={styles.free} style={place(f)} title={`Free ${range(f)}`} />)}
          {d.taken.map((t, i) => <span key={`t${i}`} className={styles.taken} data-kind={t.kind} style={place(t)} title={`${range(t)} ${kindWords[t.kind] ?? t.kind}`} />)}
          {d.waiting?.map((t, i) => <span key={`w${i}`} className={styles.waiting} style={place(t)} title={`${range(t)} waiting request`} />)}
        </div>
        {listTaken && <p className={styles.note}>{d.taken.length ? `Taken ${d.taken.map(t => `${range(t)} (${kindWords[t.kind] ?? t.kind})`).join(", ")}` : d.free.length ? "Nothing taken" : "Closed"}</p>}
        {slot && d.free.length > 0 && <div className={styles.slots}>{d.free.map(f => <div key={+f.starts_at}>{slot(d, f)}</div>)}</div>}
      </li>;
    })}</ol>
    <p className={styles.key}><span data-tone="free">Free</span><span data-tone="taken">Taken</span>{days.some(d => d.waiting?.length) && <span data-tone="waiting">Waiting for the office</span>}</p>
  </figure>;
}

/* ───────── OP: resource use with units ───────── */

export type MonthFigure = { month: string; total: number; entries: number };
const monthShort = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });

/** Monthly campus totals for one resource as columns, the unit on the scale and on every value. */
export function MonthSeries({ label, unit, months, current }: { label: string; unit: string; months: readonly MonthFigure[]; current?: string }) {
  if (!months.length) return null;
  const max = Math.max(...months.map(m => m.total)) || 1;
  const W = 300, H = 110, top = 14, bw = W / months.length;
  const y = (v: number) => (H - top) * v / max;
  const last = months.at(-1)!, prev = months.at(-2);
  const change = prev && prev.total > 0 ? Math.round(100 * (last.total - prev.total) / prev.total) : null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{label} <span className={styles.unit}>{unit}</span></figcaption>
    <svg viewBox={`0 0 ${W} ${H + 2}`} className={styles.svg} role="img"
      aria-label={`${label} per month in ${unit}: ${months.map(m => `${monthShort(m.month)} ${num.format(m.total)}`).join(", ")}`}>
      <line x1={0} x2={W} y1={top} y2={top} className={styles.grid} />
      <text x={0} y={top - 4} className={styles.axis}>{num.format(max)} {unit}</text>
      <line x1={0} x2={W} y1={H + 1} y2={H + 1} className={styles.base} />
      {months.map((m, i) => <g key={m.month}><title>{`${monthShort(m.month)}: ${num.format(m.total)} ${unit} from ${plural(m.entries, "entry", "entries")}`}</title>
        <rect x={i * bw + bw * .18} width={bw * .64} y={H - y(m.total)} height={Math.max(1, y(m.total))} rx={3} className={m.month === current ? styles.colNow : styles.col} />
      </g>)}
    </svg>
    <ol className={styles.months} style={{ "--n": months.length } as CSSProperties} aria-hidden="true">{months.map(m => <li key={m.month}>{monthShort(m.month)}</li>)}</ol>
    <p className={styles.note}>Latest {monthShort(last.month)}: {num.format(last.total)} {unit}{change !== null ? ` · ${change === 0 ? "same as" : `${Math.abs(change)}% ${change > 0 ? "more than" : "less than"}`} the month before` : ""}</p>
  </figure>;
}

/** Buildings side by side for one resource in one month, on one scale, each bar labelled with its figure and unit. */
export function BuildingBars({ label, unit, rows }: { label: string; unit: string; rows: readonly { building: string; total: number }[] }) {
  if (rows.length < 2) return null;
  const sorted = [...rows].sort((a, b) => b.total - a.total || a.building.localeCompare(b.building));
  const max = sorted[0].total || 1;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{label} by building <span className={styles.unit}>{unit}</span></figcaption>
    <ul className={styles.bars}>{sorted.map(r => <li key={r.building} className={styles.barRow}>
      <span className={styles.barLabel}>{r.building}</span>
      <span className={styles.track} aria-hidden="true"><span className={styles.fill} style={{ inlineSize: pct(r.total, max) }} /></span>
      <span className={styles.value}>{num.format(r.total)} {unit}</span>
    </li>)}</ul>
  </figure>;
}

/* ───────── OP: resource cards and the booking drawer ───────── */

export type ResourceCard = { key: string; title: string; href?: string; lines: readonly string[]; current?: boolean; tag?: string };

/** Rooms, labs or equipment as small cards: name (a link where there is a page for it), where it is and its size or owner. */
export function ResourceCards({ items, title }: { items: readonly ResourceCard[]; title?: string }) {
  if (!items.length) return null;
  return <div className={styles.figure}>
    {title && <h3 className={styles.title}>{title}</h3>}
    <ul className={styles.cards}>{items.map(i => <li key={i.key} data-current={i.current || undefined}>
      {i.href ? <a href={i.href} aria-current={i.current ? "true" : undefined}>{i.title}</a> : <strong>{i.title}</strong>}
      {i.tag && <span className={styles.cardTag}>{i.tag}</span>}
      {i.lines.map((l, n) => <span key={n} className={styles.cardLine}>{l}</span>)}
    </li>)}</ul>
  </div>;
}

/** A booking form that opens in place, beside the free time it starts from. */
export function SlotDrawer({ summary, children }: { summary: string; children: ReactNode }) {
  return <details className={styles.drawer}>
    <summary>{summary}</summary>
    <div className={styles.drawerBody}>{children}</div>
  </details>;
}

/** Charts in even columns: one on a phone, two from tablet width. */
export function ChartGrid({ children }: { children: ReactNode }) {
  return <div className={styles.chartGrid}>{children}</div>;
}
