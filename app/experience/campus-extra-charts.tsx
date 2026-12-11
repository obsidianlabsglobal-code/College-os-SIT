import type { CSSProperties, ReactNode } from "react";
import styles from "./campus-extra-charts.module.css";

// Campus-extra visuals (11 Dec, Design Bible p18 DH, p23 SP, p24 TR, p26 CR, Board 04): an event month calendar, an equipment
// condition grid, a route card with its facts, a course topic map and a printable dossier sheet. Real records only; each one sits
// beside a visible text version (a list, table or definition list) and draws nothing when there is no record.

export type Family = "sky" | "mint" | "apricot" | "lavender" | "rose";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export type MonthItem = { key: string; day: string; time?: string; title: string; kind: string; family: Family; href?: string; detail?: string };

/** Month calendars (up to three months that hold items) with coloured marks per kind, each marked day a link to its agenda entry below. */
export function EventMonths({ items, today, title, id, legend, locale = "en-IN" }: { items: readonly MonthItem[]; today: string; title: string; id: string;
  legend: readonly { kind: string; label: string; family: Family }[]; locale?: string }) {
  if (!items.length) return null;
  const byDay = new Map<string, MonthItem[]>();
  for (const item of [...items].sort((a, b) => (a.day + (a.time ?? "")).localeCompare(b.day + (b.time ?? "")))) byDay.set(item.day, [...(byDay.get(item.day) ?? []), item]);
  const months = [...new Set([...byDay.keys()].map(d => d.slice(0, 7)))].sort().slice(0, 3);
  const shown = [...byDay].filter(([d]) => months.includes(d.slice(0, 7)));
  const count = shown.reduce((n, [, list]) => n + list.length, 0);
  const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
  const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <p className={styles.key}>{legend.filter(l => items.some(i => i.kind === l.kind)).map(l => <span key={l.kind} data-family={l.family}>
      {l.label} {items.filter(i => i.kind === l.kind).length}</span>)}</p>
    <div className={styles.months}>{months.map(month => {
      const [y, m] = month.split("-").map(Number);
      const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7, days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)];
      const inMonth = shown.filter(([d]) => d.startsWith(month)).reduce((n, [, l]) => n + l.length, 0);
      return <div key={month} className={styles.month} role="group" aria-label={`${monthName(month)}: ${plural(inMonth, "entry", "entries")}`}>
        <h3 className={styles.monthName}>{monthName(month)}</h3>
        <div className={styles.monthHead} aria-hidden="true">{WEEKDAYS.map(d => <span key={d}>{d}</span>)}</div>
        <div className={styles.monthDays}>{cells.map((d, i) => {
          if (d === null) return <span key={`x${i}`} aria-hidden="true" />;
          const list = byDay.get(d);
          return <span key={d} data-today={d === today || undefined}>
            {list ? <a href={`#${id}-${d}`} aria-label={`${dayName(d)}: ${list.map(x => x.title).join("; ")}`}>{Number(d.slice(8))}
              <i>{list.slice(0, 4).map(x => <b key={x.key} data-family={x.family} />)}</i></a> : <em aria-hidden="true">{Number(d.slice(8))}</em>}
          </span>;
        })}</div>
      </div>;
    })}</div>
    <ol className={styles.agenda} aria-label={`${title}: ${plural(count, "entry", "entries")} by day`}>{shown.map(([d, list]) => <li key={d} id={`${id}-${d}`}>
      <strong>{dayName(d)}{d === today && " · today"}</strong>
      <ul>{list.map(x => <li key={x.key} data-family={x.family}>
        <span className={styles.kind}>{legend.find(l => l.kind === x.kind)?.label ?? x.kind}</span>{" "}
        {x.time && <span className={styles.meta}>{x.time} · </span>}{x.href ? <a href={x.href}>{x.title}</a> : x.title}
        {x.detail && <span className={styles.meta}> · {x.detail}</span>}
      </li>)}</ul>
    </li>)}</ol>
  </figure>;
}

const STATES: readonly { key: string; label: string; family: Family }[] = [
  { key: "available", label: "Available", family: "mint" }, { key: "on loan", label: "On loan", family: "sky" },
  { key: "overdue", label: "Overdue", family: "apricot" }, { key: "under repair", label: "Under repair", family: "rose" },
  { key: "retired", label: "Retired", family: "lavender" }, { key: "disposed", label: "Disposed", family: "lavender" },
];
const CONDITIONS = [["good", "Good"], ["damaged", "Damaged"], ["lost", "Lost"], ["", "No return yet"]] as const;

/** Equipment condition grid: one tile per status with its count and share, then status by last-returned condition as a table. */
export function ConditionGrid({ items, title }: { items: readonly { state: string; last_condition: string | null }[]; title: string }) {
  if (!items.length) return null;
  const states = STATES.filter(s => items.some(i => i.state === s.key));
  const cell = (state: string, condition: string) => items.filter(i => i.state === state && (i.last_condition ?? "") === condition).length;
  const columns = CONDITIONS.filter(([c]) => items.some(i => (i.last_condition ?? "") === c));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.stateTiles} aria-label={`${title}: ${states.map(s => `${items.filter(i => i.state === s.key).length} ${s.label.toLowerCase()}`).join(", ")}, ${items.length} in all`}>
      {states.map(s => { const n = items.filter(i => i.state === s.key).length; return <li key={s.key} data-family={s.family}>
        <strong>{n}</strong><span>{s.label}</span>
        <span className={styles.share} aria-hidden="true"><span style={{ inlineSize: `${100 * n / items.length}%` }} /></span>
      </li>; })}
    </ul>
    <div className={styles.scroll}><table className={styles.matrix}>
      <caption className={styles.meta}>Each item by its status now and the condition recorded at its last return</caption>
      <thead><tr><th scope="col">Status</th>{columns.map(([c, label]) => <th key={c} scope="col">{label}</th>)}</tr></thead>
      <tbody>{states.map(s => <tr key={s.key} data-family={s.family}><th scope="row">{s.label}</th>
        {columns.map(([c]) => { const n = cell(s.key, c); return <td key={c} data-zero={n === 0 || undefined} data-alert={(n > 0 && c !== "good" && c !== "") || undefined}>{n}</td>; })}</tr>)}</tbody>
    </table></div>
  </figure>;
}

/** A small definition list of facts (label, value); empty values are left out. */
export function FactSheet({ facts, label }: { facts: readonly (readonly [string, ReactNode | null | undefined])[]; label?: string }) {
  const shown = facts.filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!shown.length) return null;
  return <dl className={styles.facts} aria-label={label}>{shown.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

export type RouteEnd = { label: string; place: string; time?: string };

/** Route card: where a trip starts and ends on one line (with its times), the remaining facts below. */
export function RouteCard({ title, from, to, facts, tag, tone, children }: { title: string; from: RouteEnd; to: RouteEnd;
  facts: readonly (readonly [string, ReactNode | null | undefined])[]; tag?: string; tone?: "calm" | "attention"; children?: ReactNode }) {
  return <article className={styles.route} data-tone={tone ?? "calm"}>
    <div className={styles.routeHead}><h3>{title}</h3>{tag && <span className={tone === "attention" ? "tag tag-attention" : "tag"}>{tag}</span>}</div>
    <div className={styles.path}>
      <p><span className={styles.meta}>{from.label}</span><strong>{from.place}</strong>{from.time && <span className={styles.meta}>{from.time}</span>}</p>
      <span className={styles.line} aria-hidden="true" />
      <p><span className={styles.meta}>{to.label}</span><strong>{to.place}</strong>{to.time && <span className={styles.meta}>{to.time}</span>}</p>
    </div>
    <FactSheet facts={facts} />
    {children}
  </article>;
}

export type MapColumn = { key: string; title: string; family: Family; empty: string;
  nodes: readonly { key: string; title: string; detail?: string; href?: string; chips?: readonly string[] }[] };

/** Course topic map: course outcomes, plan topics and materials as three columns read left to right, each node with what the records link
 *  to it (concepts and tagged assignments for an outcome, classes delivered for a topic). The note says what is not linked yet. */
export function TopicMap({ columns, title, note }: { columns: readonly MapColumn[]; title: string; note: string }) {
  if (!columns.some(c => c.nodes.length)) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.map} role="group" aria-label={`${title}: ${columns.map(c => `${c.nodes.length} ${c.title.toLowerCase()}`).join(", ")}`}>
      {columns.map((c, i) => <div key={c.key} className={styles.mapCol} data-family={c.family} role="group" aria-label={`${c.title}, ${c.nodes.length}`}>
        <h3><span>{i + 1}</span>{c.title} <small>{c.nodes.length}</small></h3>
        {c.nodes.length ? <ol>{c.nodes.map(n => <li key={n.key}>
          <strong>{n.href ? <a href={n.href}>{n.title}</a> : n.title}</strong>
          {n.detail && <span className={styles.meta}>{n.detail}</span>}
          {n.chips && n.chips.length > 0 && <span className={styles.chips}>{n.chips.map(ch => <i key={ch}>{ch}</i>)}</span>}
        </li>)}</ol> : <p className={styles.meta}>{c.empty}</p>}
      </div>)}
    </div>
    <p className={styles.note}>{note}</p>
  </figure>;
}

export type DossierRecord = { key: string; kind: string; title: string; detail: string; issuer: string; when: string };
const dossierKinds: Record<string, string> = { certificate: "Certificates", milestone: "Accepted project milestones", result: "Published results", participation: "Sport played" };

/** A one-page placement dossier of the student's verified records, laid out to print on A4 (the rest of the page hides when printing). */
export function Dossier({ name, college, printed, records, action }: { name: string; college: string | null; printed: string; records: readonly DossierRecord[]; action?: ReactNode }) {
  const kinds = [...new Set(records.map(r => r.kind))].sort((a, b) => Object.keys(dossierKinds).indexOf(a) - Object.keys(dossierKinds).indexOf(b));
  return <section className={`panel ${styles.dossier}`} aria-labelledby="dossier-title">
    <div className={styles.dossierHead}>
      <div><p className={styles.kicker}>Placement dossier</p><h2 id="dossier-title">{name}</h2>
        <p className={styles.meta}>{college ? `${college} · ` : ""}Verified records as of {printed}</p></div>
      {action && <div className={styles.noPrint}>{action}</div>}
    </div>
    <ul className={styles.dossierCounts} aria-label="Records by type">{kinds.map(k => <li key={k}><strong>{records.filter(r => r.kind === k).length}</strong> {dossierKinds[k] ?? k}</li>)}</ul>
    {kinds.map(k => <div key={k} className={styles.dossierGroup}>
      <h3>{dossierKinds[k] ?? k}</h3>
      <ul>{records.filter(r => r.kind === k).map(r => <li key={r.key}><strong>{r.title}</strong><span>{r.detail}</span><span className={styles.meta}>{r.issuer} · {r.when}</span></li>)}</ul>
    </div>)}
    <p className={styles.meta}>Each record was issued or confirmed by the college in NEXUS and is still valid today. To let someone check them online, issue a passport link below.</p>
  </section>;
}

export type BoardColumn = { key: string; title: string; family: Family; cards: readonly { id: string; title: string; meta?: string }[] };

/** Resource sheet: requests as a board, one column per state, each card a link to its full record (and form) lower on the page.
 *  Plain blocks, not list items, so the record list below stays the one list of requests. */
export function RequestBoard({ columns, title }: { columns: readonly BoardColumn[]; title: string }) {
  const total = columns.reduce((n, c) => n + c.cards.length, 0);
  if (!total) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.scroll}><div className={styles.board} style={{ "--cols": columns.length } as CSSProperties}>{columns.map(c => <div key={c.key} className={styles.boardCol} data-family={c.family} role="group"
      aria-label={`${c.title}: ${plural(c.cards.length, "request", "requests")}`}>
      <h3>{c.title} <span>{c.cards.length}</span></h3>
      {c.cards.length ? c.cards.map(card => <a key={card.id} href={`#${card.id}`} className={styles.card}><strong>{card.title}</strong>{card.meta && <small>{card.meta}</small>}</a>)
        : <p className={styles.meta}>None</p>}
    </div>)}</div></div>
  </figure>;
}
