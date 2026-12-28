import { twelveHourFormat, hourLabel } from "../../lib/time-format";
import type { ReactNode } from "react";
import { BoardingQr } from "../transport/board/qr";
import styles from "./campus-life-charts.module.css";

// Campus life visuals from the Design Bible (p22 CLUBVERSE, p23 Sports OS), drawn only from real club and sports records:
// QR check-in sheet, term timeline, checklists, event hero, volunteer board, budget breakdown, expense ledger, week grids,
// discovery mosaic tiles, knockout bracket with connecting lines and a venue availability grid. Every chart has an accessible
// name that states the data and sits beside a visible text version; nothing is drawn when there is no record.

type Family = "sky" | "mint" | "apricot" | "lavender" | "rose";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const short = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** Day key (YYYY-MM-DD) of an instant in a time zone. */
export function dayIn(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(at);
}
/** Seven day keys starting at the given day key. */
export function weekFrom(day: string) {
  const start = new Date(`${day}T00:00:00Z`).getTime();
  return Array.from({ length: 7 }, (_, i) => new Date(start + i * 86400000).toISOString().slice(0, 10));
}
const dayLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/* ---------- 184 QR sheet ---------- */

/** Officer's check-in sheet: a large code that opens the event's check-in page, with the live counts beside it. */
export function QrSheet({ link, title, registered, checkedIn, verified, window }: {
  link: string; title: string; registered: number; checkedIn: number; verified: number; window: string;
}) {
  return <div className={styles.qrSheet}>
    <div className={styles.qrCode}><BoardingQr code={link} label={`Check-in code for ${title}`} /></div>
    <div className={styles.qrText}>
      <p className={styles.title}>Scan to check in</p>
      <p className={styles.note}>Registered students scan this with their phone camera and tap Check in. It records that they arrived; you still verify attendance below.</p>
      <ul className={styles.qrCounts}>
        <li><strong>{registered}</strong> registered</li><li><strong>{checkedIn}</strong> checked in</li><li><strong>{verified}</strong> verified</li>
      </ul>
      <p className={styles.note}>{window}</p>
      <p className={styles.qrLink}><a href={link}>{link}</a></p>
    </div>
  </div>;
}

/* ---------- 179 Term timeline ---------- */

export type Term = { id: string; name: string; kind: string; from: Date; until: Date | null };

/** Officer and advisor terms as bars on one time axis, with a line for today. An open term runs to the right edge. */
export function TermTimeline({ terms, now, timeZone, title = "Term timeline" }: { terms: readonly Term[]; now: Date; timeZone: string; title?: string }) {
  if (!terms.length) return null;
  const date = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone });
  const sorted = [...terms].sort((a, b) => a.from.getTime() - b.from.getTime() || a.name.localeCompare(b.name));
  const start = Math.min(now.getTime(), ...sorted.map(t => t.from.getTime()));
  const end = Math.max(now.getTime() + 30 * 86400000, ...sorted.map(t => (t.until ?? t.from).getTime()));
  const W = 360, L = 112, R = 6, ROW = 30, TOP = 26, H = TOP + sorted.length * ROW + 22;
  const x = (t: number) => L + (W - L - R) * (t - start) / Math.max(1, end - start);
  const label = `${title}: ` + sorted.map(t => `${t.name}, ${t.kind === "advisor" ? "faculty advisor" : "officer"}, from ${date.format(t.from)}${t.until ? ` to ${date.format(t.until)}` : ", no end date"}`).join("; ") + ".";
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg className={styles.svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <text className={styles.axis} x={L} y={14}>{date.format(new Date(start))}</text>
      <text className={styles.axis} x={W - R} y={14} textAnchor="end">{date.format(new Date(end))}</text>
      {sorted.map((t, i) => {
        const y = TOP + i * ROW, x1 = x(t.from.getTime()), x2 = t.until ? x(t.until.getTime()) : W - R;
        const state = t.until && t.until <= now ? "past" : t.from > now ? "next" : "now";
        return <g key={t.id}>
          <text className={styles.rowLabel} x={L - 10} y={y + 15} textAnchor="end">{short(t.name, 15)}</text>
          <rect className={styles.termTrack} x={L} y={y + 6} width={W - L - R} height={14} rx={7} />
          <rect className={styles.termBar} data-kind={t.kind === "advisor" ? "advisor" : "officer"} data-state={state}
            x={x1} y={y + 6} width={Math.max(6, x2 - x1)} height={14} rx={7} strokeDasharray={t.until ? undefined : "4 3"} />
        </g>;
      })}
      <line className={styles.today} x1={x(now.getTime())} x2={x(now.getTime())} y1={TOP - 4} y2={H - 16} />
      <text className={styles.axis} x={Math.min(W - 24, Math.max(24, x(now.getTime())))} y={H - 4} textAnchor="middle">Today</text>
    </svg>
    <p className={styles.note}>Lavender bars are officers, mint bars are faculty advisors. A dashed bar has no end date; a faded bar has ended.</p>
  </figure>;
}

/* ---------- 180 / 211 Checklists ---------- */

export type CheckItem = { key: string; label: string; state: "done" | "waiting" | "missing" | "stopped" | "rule"; detail?: string };
const checkWord = { done: "Done", waiting: "Waiting", missing: "Not met", stopped: "Stopped", rule: "Rule" } as const;

/** A short checklist: each step with a mark and a word for its state, so colour is never the only signal. */
export function Checklist({ items, title, words }: { items: readonly CheckItem[]; title: string; words?: Partial<Record<CheckItem["state"], string>> }) {
  if (!items.length) return null;
  return <div className={styles.checklist} role="group" aria-label={title}>
    <p className={styles.title}>{title}</p>
    <ul>{items.map(item => <li key={item.key} data-state={item.state}>
      <span className={styles.mark} aria-hidden="true" />
      <span><strong>{item.label}</strong>{item.detail && <small>{item.detail}</small>}</span>
      <em>{words?.[item.state] ?? checkWord[item.state]}</em>
    </li>)}</ul>
  </div>;
}

/* ---------- 181 Event hero ---------- */

export function EventHero({ href, title, club, starts, ends, timeZone, location, state, taken, capacity, now, children }: {
  href: string; title: string; club?: string; starts: Date; ends: Date; timeZone: string; location: string; state: string;
  taken: number | null; capacity: number; now: Date; children?: ReactNode;
}) {
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...options, timeZone }).format(starts);
  const time = twelveHourFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone });
  const days = Math.round((new Date(`${dayIn(starts, timeZone)}T00:00:00Z`).getTime() - new Date(`${dayIn(now, timeZone)}T00:00:00Z`).getTime()) / 86400000);
  const when = starts <= now && ends > now ? "Happening now" : days <= 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`;
  const share = taken !== null && capacity > 0 ? Math.min(100, Math.round(100 * taken / capacity)) : null;
  return <div className={styles.hero} role="group" aria-label={`Coming up: ${title}`}>
    <div className={styles.heroDate} aria-hidden="true"><span>{part({ weekday: "short" })}</span><strong>{part({ day: "numeric" })}</strong><span>{part({ month: "short" })}</span></div>
    <div className={styles.heroBody}>
      <p className={styles.heroKicker}>Next event · {when}</p>
      <p className={styles.heroTitle}><a href={href}>{title}</a></p>
      <p>{club && `${club} · `}{part({ weekday: "long", day: "numeric", month: "long" })} · {time.format(starts)} – {time.format(ends)} · {location}</p>
      <p className={styles.note}>{state}{taken !== null && ` · ${taken} of ${capacity} places taken`}</p>
      {share !== null && <span className={styles.heroBar} aria-hidden="true"><span style={{ inlineSize: `${share}%` }} data-full={share >= 100 || undefined} /></span>}
      {children}
    </div>
  </div>;
}

/* ---------- 186 Volunteer board ---------- */

export type Shift = { id: string; duty: string; volunteer: string; starts_at: Date; ends_at: Date };

/** Volunteer shifts as a three-column board: coming up, on now, finished. */
export function ShiftBoard({ shifts, now, timeZone, title = "Shift board", action, format }: {
  shifts: readonly Shift[]; now: Date; timeZone: string; title?: string; action?: (shift: Shift) => ReactNode; format?: (at: Date) => string;
}) {
  if (!shifts.length) return null;
  const time = format ? { format } : twelveHourFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone });
  const sorted = [...shifts].sort((a, b) => a.starts_at.getTime() - b.starts_at.getTime());
  const columns: { key: string; title: string; family: Family; cards: Shift[] }[] = [
    { key: "next", title: "Coming up", family: "sky", cards: sorted.filter(s => s.starts_at > now) },
    { key: "now", title: "On now", family: "apricot", cards: sorted.filter(s => s.starts_at <= now && s.ends_at > now) },
    { key: "done", title: "Finished", family: "mint", cards: sorted.filter(s => s.ends_at <= now) },
  ];
  return <div className={styles.board} role="group" aria-label={title}>
    {columns.map(c => <div key={c.key} className={styles.col} data-family={c.family}>
      <p className={styles.colHead}>{c.title} <span>{c.cards.length}</span></p>
      {c.cards.length ? <ul>{c.cards.map(s => <li key={s.id}><strong>{s.duty}</strong><small>{s.volunteer}</small>
        <small>{time.format(s.starts_at)} – {time.format(s.ends_at)}</small>{action?.(s)}</li>)}</ul> : <p className={styles.note}>None</p>}
    </div>)}
  </div>;
}

/* ---------- 191 Budget breakdown ---------- */

export type BudgetLine = { id: string; title: string; amount: number; spent: number; state: "approved" | "waiting" | "declined" };

/** Every budget request of the club on one stacked bar (approved ones split into spent and left), then one row per budget. */
export function BudgetBreakdown({ lines, money, title = "Budget breakdown" }: { lines: readonly BudgetLine[]; money: (paise: number) => string; title?: string }) {
  const total = lines.reduce((n, l) => n + l.amount, 0);
  if (!total) return null;
  const approved = lines.filter(l => l.state === "approved"), waiting = lines.filter(l => l.state === "waiting"), declined = lines.filter(l => l.state === "declined");
  const sum = (ls: readonly BudgetLine[], f: (l: BudgetLine) => number) => ls.reduce((n, l) => n + f(l), 0);
  const spent = sum(approved, l => l.spent), left = sum(approved, l => l.amount - l.spent);
  const parts = [
    { key: "spent", label: "Spent", value: spent }, { key: "left", label: "Approved, not yet spent", value: left },
    { key: "waiting", label: "Waiting for the office", value: sum(waiting, l => l.amount) }, { key: "declined", label: "Declined", value: sum(declined, l => l.amount) },
  ].filter(p => p.value > 0);
  const pct = (v: number) => `${(100 * v / total).toFixed(2)}%`;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.stack} role="img" aria-label={`${title}: ${parts.map(p => `${p.label} ${money(p.value)}`).join(", ")}; ${money(total)} asked for in all.`}>
      {parts.map(p => <span key={p.key} data-part={p.key} style={{ inlineSize: pct(p.value) }} />)}
    </div>
    <ul className={styles.key}>{parts.map(p => <li key={p.key} data-part={p.key}><b>{money(p.value)}</b> {p.label}</li>)}</ul>
    {approved.length > 0 && <ul className={styles.lines}>{approved.map(l => <li key={l.id}>
      <span className={styles.lineName}>{l.title}</span>
      <span className={styles.lineBar} aria-hidden="true"><span style={{ inlineSize: `${Math.min(100, 100 * l.spent / Math.max(1, l.amount))}%` }} /></span>
      <span className={styles.lineValue}>{money(l.spent)} of {money(l.amount)} spent</span>
    </li>)}</ul>}
    <p className={styles.note}>Totals come from each request&apos;s amount and the office&apos;s spending evidence. Items inside a request are written as text, so they are not split here.</p>
  </figure>;
}

/* ---------- 194 Expense ledger ---------- */

export type LedgerEntry = { key: string; day: string; reference: string; summary: string; amount: number };

/** One approved budget's spending evidence in date order with the balance left after each entry. */
export function ExpenseLedger({ budget, entries, money, title }: { budget: number; entries: readonly LedgerEntry[]; money: (paise: number) => string; title: string }) {
  if (!entries.length) return null;
  const rows = entries.map((e, i) => ({ ...e, balance: budget - entries.slice(0, i + 1).reduce((n, x) => n + x.amount, 0) }));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.scroll}><table className={styles.ledger}>
      <thead><tr><th scope="col">Date</th><th scope="col">Office reference</th><th scope="col">Spent</th><th scope="col">Left</th></tr></thead>
      <tbody>
        <tr><td>—</td><td>Approved budget</td><td>—</td><td>{money(budget)}</td></tr>
        {rows.map(r => <tr key={r.key}><td><time dateTime={r.day}>{new Date(`${r.day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</time></td><td>{r.reference}<small>{r.summary}</small></td><td>−{money(r.amount)}</td>
          <td data-low={r.balance <= budget * .1 || undefined}>{money(r.balance)}</td></tr>)}
      </tbody>
    </table></div>
  </figure>;
}

/* ---------- 192 / 203 Week grid ---------- */

export type WeekItem = { key: string; row: string; day: string; time: string; text: string; tone?: "confirmed" | "requested" | "training" };

/** A seven-day grid: one row per resource or team, one column per day, each booking or session as a chip in its cell. */
export function WeekGrid({ days, rows, items, title, note }: {
  days: readonly string[]; rows: readonly { key: string; label: string }[]; items: readonly WeekItem[]; title: string; note?: string;
}) {
  const shown = items.filter(i => days.includes(i.day));
  if (!shown.length) return null;
  const used = rows.filter(r => shown.some(i => i.row === r.key));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.scroll}><table className={styles.week}>
      <thead><tr><th scope="col">{plural(shown.length, "entry", "entries")}</th>{days.map(d => <th scope="col" key={d}>{dayLabel(d)}</th>)}</tr></thead>
      <tbody>{used.map(r => <tr key={r.key}><th scope="row">{r.label}</th>{days.map(d => <td key={d}>
        {shown.filter(i => i.row === r.key && i.day === d).map(i => <span key={i.key} className={styles.chip} data-tone={i.tone ?? "confirmed"}><b>{i.time}</b>{i.text}</span>)}
      </td>)}</tr>)}</tbody>
    </table></div>
    {note && <p className={styles.note}>{note}</p>}
  </figure>;
}

/* ---------- 204 Knockout bracket ---------- */

export type BracketBox = { round: number; position: number; home: string | null; away: string | null; winner: string | null; bye: boolean };

/** The knockout draw as boxes joined by lines from each match to the one its winner goes on to. */
export function BracketTree({ matches, title }: { matches: readonly BracketBox[]; title: string }) {
  if (!matches.length) return null;
  const last = Math.max(...matches.map(m => m.round));
  const firstCount = Math.max(1, ...matches.filter(m => m.round === 1).map(m => m.position));
  const BW = 168, BH = 46, GAP = 14, COL = 48, PAD = 4;
  const centre = (round: number, position: number): number => round <= 1 ? PAD + (position - 1) * (BH + GAP) + BH / 2
    : (centre(round - 1, position * 2 - 1) + centre(round - 1, position * 2)) / 2;
  const x = (round: number) => PAD + (round - 1) * (BW + COL);
  const W = x(last) + BW + PAD, H = PAD * 2 + firstCount * (BH + GAP) - GAP;
  const roundName = (r: number) => r === last ? "Final" : r === last - 1 ? "Semifinal" : `Round ${r}`;
  const known = new Set(matches.map(m => `${m.round}.${m.position}`));
  const label = `${title}: ` + [...matches].sort((a, b) => b.round - a.round || a.position - b.position).map(m =>
    `${roundName(m.round)} ${m.position}: ${m.bye ? `${m.home ?? "to be decided"} has a bye` : `${m.home ?? "awaiting winner"} v ${m.away ?? "awaiting winner"}`}${m.winner ? `, winner ${m.winner}` : ""}`).join("; ") + ".";
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.scroll}>
      <svg className={styles.bracket} viewBox={`0 0 ${W} ${H}`} style={{ minInlineSize: `${W}px` }} role="img" aria-label={label}>
        {matches.filter(m => m.round > 1).flatMap(m => [m.position * 2 - 1, m.position * 2].filter(p => known.has(`${m.round - 1}.${p}`)).map(p => {
          const x1 = x(m.round - 1) + BW, y1 = centre(m.round - 1, p), x2 = x(m.round), y2 = centre(m.round, m.position), mid = x1 + COL / 2;
          return <path key={`${m.round}.${m.position}.${p}`} className={styles.link} d={`M${x1} ${y1}H${mid}V${y2}H${x2}`} />;
        }))}
        {matches.map(m => { const top = centre(m.round, m.position) - BH / 2, left = x(m.round);
          const side = (name: string | null, y: number, empty: string) => <text className={styles.team} data-win={name && m.winner === name ? "" : undefined}
            data-empty={name ? undefined : ""} x={left + 10} y={y}>{short(name ?? empty, 20)}</text>;
          return <g key={`${m.round}.${m.position}`}>
            <rect className={styles.match} data-done={m.winner ? "" : undefined} x={left} y={top} width={BW} height={BH} rx={10} />
            <line className={styles.split} x1={left} x2={left + BW} y1={top + BH / 2} y2={top + BH / 2} />
            {side(m.home, top + 16, "Awaiting winner")}{side(m.bye ? null : m.away, top + 38, m.bye ? "Bye" : "Awaiting winner")}
          </g>; })}
      </svg>
    </div>
    <p className={styles.note}>Winners are in bold. Each line shows the match a winner goes on to.</p>
  </figure>;
}

/* ---------- 208 Availability grid ---------- */

export type VenueHours = { id: string; name: string; busy: readonly boolean[] };

/** Sports venues down the side, hours of the day across the top: filled is in use, open is free. */
export function AvailabilityGrid({ venues, hours, day, title }: { venues: readonly VenueHours[]; hours: readonly number[]; day: string; title: string }) {
  if (!venues.length) return null;
  const clock = hourLabel;
  const ranges = (busy: readonly boolean[]) => {
    const out: string[] = [];
    for (let i = 0; i < hours.length; i++) if (!busy[i] && (i === 0 || busy[i - 1])) {
      let j = i; while (j + 1 < hours.length && !busy[j + 1]) j++;
      out.push(`${clock(hours[i])} to ${clock(hours[j] + 1)}`);
    }
    return out;
  };
  const text = venues.map(v => ({ ...v, free: ranges(v.busy) }));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.scroll}>
      <div className={styles.avail} style={{ gridTemplateColumns: `minmax(7rem, 10rem) repeat(${hours.length}, minmax(1.5rem, 1fr))` }} role="img"
        aria-label={`${title} on ${dayLabel(day)}: ` + text.map(v => `${v.name} free ${v.free.length ? v.free.join(", ") : "at no hour"}`).join("; ") + "."}>
        <span />{hours.map(h => <span key={h} className={styles.hour}>{h % 3 === 0 ? clock(h) : ""}</span>)}
        {venues.map(v => [<span key={`n-${v.id}`} className={styles.venue}>{short(v.name, 18)}</span>,
          ...v.busy.map((b, i) => <span key={`${v.id}-${i}`} className={styles.slot} data-busy={b || undefined} title={`${v.name} ${clock(hours[i])}: ${b ? "in use" : "free"}`} />)])}
      </div>
    </div>
    <ul className={styles.freeList}>{text.map(v => <li key={v.id}><strong>{v.name}</strong> · {v.free.length ? `free ${v.free.join(", ")}` : "in use all day"}</li>)}</ul>
    <p className={styles.note}>Hours from {clock(hours[0])} to {clock(hours[hours.length - 1] + 1)}. A filled square is in use for some or all of that hour; an open square is free for the whole hour.</p>
  </figure>;
}

/** Category colour for a club tile, stable by category position. */
export const mosaicFamily = (index: number): Family => (["sky", "lavender", "mint", "apricot", "rose"] as const)[Math.max(0, index) % 5];
export const mosaicStyles = { list: styles.mosaic, tile: styles.tile, badge: styles.badge };
