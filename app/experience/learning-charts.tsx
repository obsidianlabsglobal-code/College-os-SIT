import type { CSSProperties, ReactNode } from "react";
import styles from "./learning-charts.module.css";
import { wallClock } from "../../lib/locale-format";

// Learning visuals (Design Bible rows 35, 37, 40/326, 41, 44, 45, 49/297, 52, 69/334, 325) on the student's own records only.
// Each drawing has its figures in words (accessible name and a visible line or table), colour is never the only cue, and a
// visual with no records is not drawn.

type Family = "sky" | "mint" | "apricot" | "lavender" | "rose";
const dayMonth = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
const minutes = (n: number) => n >= 60 ? `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ""}` : `${n} min`;
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/* ---------- 44 Goal trend ---------- */

export type GoalTrendData = { weeks: readonly string[]; current: string; goals: readonly { id: string; title: string; done: boolean; weeks: readonly { week: string; done: number; planned: number }[] }[] };

/** Study minutes linked to each goal, week by week: done (mint) under still-planned (sky), this week outlined. */
export function GoalTrend({ data, title }: { data: GoalTrendData; title: string }) {
  const max = Math.max(...data.goals.flatMap(g => g.weeks.map(w => w.done + w.planned)), 0);
  if (!max) return null;
  const n = data.weeks.length;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.goals}>{data.goals.map(g => {
      const total = g.weeks.reduce((s, w) => s + w.done, 0);
      const now = g.weeks.find(w => w.week === data.current);
      const busy = g.weeks.filter(w => w.done + w.planned > 0);
      const words = `${g.title}: ${busy.map(w => `week of ${dayMonth(w.week)} ${w.done} minutes done, ${w.planned} planned`).join("; ")}`;
      return <li key={g.id} className={styles.goal}>
        <p className={styles.goalHead}><strong>{g.done ? <s>{g.title}</s> : g.title}</strong>{g.done && <span className="tag" data-tone="complete">Done</span>}</p>
        <div className={styles.weeks} role="img" aria-label={words} style={{ "--n": n } as CSSProperties}>
          {g.weeks.map(w => <span key={w.week} className={styles.week} data-current={w.week === data.current || undefined}
            title={`Week of ${dayMonth(w.week)}: ${w.done} min done, ${w.planned} min planned`}>
            <span className={styles.weekDone} style={{ blockSize: `${100 * w.done / max}%` }} />
            <span className={styles.weekPlanned} style={{ blockSize: `${100 * w.planned / max}%` }} />
          </span>)}
        </div>
        <p className={styles.note}>{minutes(total)} done over these weeks{now && ` · this week ${now.done} min done, ${now.planned} min planned`}</p>
      </li>;
    })}</ul>
    <ol className={styles.weekAxis} aria-hidden="true" style={{ "--n": n } as CSSProperties}>
      {data.weeks.map((w, i) => <li key={w} data-current={w === data.current || undefined}>{i % 2 === 0 || w === data.current ? dayMonth(w) : ""}</li>)}
    </ol>
    <p className={styles.key}><span data-family="mint">Done</span><span data-family="sky">Planned, not yet done</span><span data-family="outline">This week</span></p>
    <details className={styles.numbers}><summary>Minutes per week, as numbers</summary>
      <div className="table-scroll"><table>
        <thead><tr><th scope="col">Goal</th>{data.weeks.map(w => <th key={w} scope="col">{dayMonth(w)}</th>)}</tr></thead>
        <tbody>{data.goals.map(g => <tr key={g.id}><th scope="row">{g.title}</th>
          {g.weeks.map(w => <td key={w.week}>{w.done + w.planned ? `${w.done} / ${w.done + w.planned}` : "–"}</td>)}</tr>)}</tbody>
      </table></div>
      <p className={styles.note}>Each cell: minutes done / minutes planned that week. Weeks start on Monday.</p>
    </details>
  </figure>;
}

/* ---------- 41 Week grid ---------- */

export type PlanBlock = { id: string; day: string; start: string; minutes: number; topic: string; done: boolean; goal: string | null };

/** Seven-day calendar grid of study blocks: one column a day, each block placed at its start time and as tall as it lasts. */
export function WeekGrid({ start, blocks, today, title }: { start: string; blocks: readonly PlanBlock[]; today: string; title: string }) {
  const base = new Date(`${start}T00:00:00Z`).getTime();
  const days = Array.from({ length: 7 }, (_, i) => new Date(base + i * 86_400_000).toISOString().slice(0, 10));
  const shown = blocks.filter(b => days.includes(b.day));
  if (!shown.length) return null;
  const first = Math.floor(Math.min(...shown.map(b => toMinutes(b.start))) / 60);
  const last = Math.min(24, Math.max(first + 3, Math.ceil(Math.max(...shown.map(b => toMinutes(b.start) + b.minutes)) / 60)));
  const hours = Array.from({ length: last - first }, (_, i) => first + i);
  const words = shown.map(b => `${weekday(b.day)} ${dayMonth(b.day)} ${wallClock(b.start)}, ${b.minutes} min, ${b.topic}, ${b.done ? "done" : "planned"}`).join("; ");
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.cal} role="img" aria-label={`${title}: ${words}`} style={{ "--hours": last - first } as CSSProperties}>
      <span className={styles.calCorner} />
      {days.map(d => <span key={d} className={styles.calDay} data-today={d === today || undefined}>{weekday(d)}<b>{new Date(`${d}T00:00:00Z`).getUTCDate()}</b></span>)}
      <span className={styles.calHours}>{hours.map(h => <span key={h}>{wallClock(`${String(h).padStart(2, "0")}:00`).replace(":00", "")}</span>)}</span>
      {days.map(d => {
        const mine = shown.filter(b => b.day === d).sort((a, b) => a.start.localeCompare(b.start));
        // Overlapping blocks sit side by side in lanes.
        const ends: number[] = [];
        const lane = mine.map(b => {
          const s = toMinutes(b.start);
          let i = ends.findIndex(e => e <= s);
          if (i < 0) i = ends.push(0) - 1;
          ends[i] = s + b.minutes;
          return i;
        });
        const lanes = Math.max(ends.length, 1);
        return <span key={d} className={styles.calCol} data-today={d === today || undefined}>
          {mine.map((b, i) => <span key={b.id} className={styles.block} data-state={b.done ? "done" : b.goal ? "goal" : "planned"}
            title={`${wallClock(b.start)} · ${b.minutes} min · ${b.topic}${b.done ? " · done" : ""}`}
            style={{ insetBlockStart: `${100 * (toMinutes(b.start) - first * 60) / ((last - first) * 60)}%`, blockSize: `${100 * b.minutes / ((last - first) * 60)}%`,
              insetInlineStart: `${100 * lane[i] / lanes}%`, inlineSize: `${100 / lanes}%` }}>
            <span>{b.topic}</span>
          </span>)}
        </span>;
      })}
    </div>
    <p className={styles.key}><span data-family="sky">Planned</span><span data-family="lavender">Revision for a goal</span><span data-family="mint">Done</span></p>
  </figure>;
}

/* ---------- 45 Flip cards ---------- */

/** A card that turns over on tap (CSS 3D, no script). A checkbox holds the state, so it also works before JavaScript loads;
 * with reduced motion the answer simply opens under the question. */
export function FlipCard({ id, label, front, back }: { id: string; label: string; front: ReactNode; back: ReactNode }) {
  const toggle = `flip-${id}`;
  return <article className={styles.flip} aria-label={label}>
    <input type="checkbox" id={toggle} className={styles.flipToggle} />
    <div className={styles.flipInner}>
      <div className={`${styles.face} ${styles.front}`}>{front}<label htmlFor={toggle} className={styles.turn}>Show answer</label></div>
      <div className={`${styles.face} ${styles.back}`}>{back}<label htmlFor={toggle} className={`${styles.turn} ${styles.turnBack}`}>Show question</label></div>
    </div>
  </article>;
}

/* ---------- 49 / 297 Concept graph ---------- */

type GraphNode = { id: string; title: string; x: number; y: number };
type GraphEdge = { from: string; to: string; label: string | null; a: { x: number; y: number }; b: { x: number; y: number } };

/** The concept picture with focusable circles: hovering or focusing one lights its links and neighbours and dims the rest
 * (pure CSS with :has; browsers without it simply show the whole map). */
export function ConceptGraph({ nodes, edges, labelledBy }: { nodes: readonly GraphNode[]; edges: readonly GraphEdge[]; labelledBy: string }) {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const near = new Map(nodes.map(n => [n.id, new Set<number>()]));
  for (const e of edges) { near.get(e.from)?.add(index.get(e.to)!); near.get(e.to)?.add(index.get(e.from)!); }
  const titleOf = new Map(nodes.map(n => [n.id, n.title]));
  // One rule set per node; selectors carry only indexes and this module's class names.
  const g = `.${styles.graph}`;
  const css = nodes.map((_, i) => {
    const on = `${g}:has([data-i=n${i}]:is(:hover,:focus-visible))`;
    return `${on} .${styles.edge}:not([data-a=n${i}],[data-b=n${i}]),${on} .${styles.node}:not([data-i=n${i}],[data-near~=n${i}]){opacity:.16}`
      + `${on} .${styles.edge}:is([data-a=n${i}],[data-b=n${i}]){stroke:var(--sky-strong);stroke-width:2.5}`;
  }).join("");
  return <>
    <style dangerouslySetInnerHTML={{ __html: css }} />
    <svg viewBox="0 0 360 360" role="img" aria-labelledby={labelledBy} className={`concept-picture ${styles.graph}`}>
      {edges.map(e => <line key={`${e.from}-${e.to}`} x1={e.a.x} y1={e.a.y} x2={e.b.x} y2={e.b.y} className={styles.edge}
        data-a={`n${index.get(e.from)}`} data-b={`n${index.get(e.to)}`} />)}
      {nodes.map((n, i) => {
        const links = [...near.get(n.id)!].map(j => nodes[j].title);
        const out = edges.filter(e => e.from === n.id).map(e => `${e.label ? `${e.label} ` : ""}${titleOf.get(e.to)}`);
        return <g key={n.id} className={styles.node} data-i={`n${i}`} data-near={[...near.get(n.id)!].map(j => `n${j}`).join(" ")} tabIndex={0}
          aria-label={`${n.title}: ${links.length ? `linked with ${links.join(", ")}` : "no links yet"}`}>
          <title>{`${n.title}${out.length ? ` → ${out.join(", ")}` : ""}`}</title>
          <circle cx={n.x} cy={n.y} r={14} className={styles.hit} />
          <circle cx={n.x} cy={n.y} r={7} className={styles.dot} />
          <text x={n.x} y={n.y - 12} textAnchor="middle">{n.title.length > 18 ? `${n.title.slice(0, 17)}…` : n.title}</text>
        </g>;
      })}
    </svg>
  </>;
}

/* ---------- 52 Prerequisite ladder ---------- */

export type LadderData = { course_id: string; offering: string; course: string; rungs: readonly { depth: number; courses: readonly { id: string; name: string; status: "now" | "before" | "none" }[] }[] };
const ladderStatus = { now: "On it now", before: "On your earlier courses", none: "Not on your record here" } as const;

/** The courses that lead up to a course, foundation at the bottom and the course itself at the top. */
export function PrerequisiteLadder({ ladder, href }: { ladder: LadderData; href?: string }) {
  if (!ladder.rungs.length) return null;
  const rungs = [...ladder.rungs].sort((a, b) => b.depth - a.depth);
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{href ? <a href={href}>{ladder.course}</a> : ladder.course}</figcaption>
    <ol className={styles.ladder} aria-label={`Courses that lead to ${ladder.course}, foundation first`}>
      {rungs.map(r => <li key={r.depth} className={styles.rung}>
        <span className={styles.rungStep}>{r.depth === 1 ? "Just before" : `${r.depth} steps back`}</span>
        <span className={styles.rungCourses}>{r.courses.map(c => <span key={c.id} className={styles.rungCourse} data-status={c.status}>
          <strong>{c.name}</strong><small>{ladderStatus[c.status]}</small></span>)}</span>
      </li>)}
      <li className={`${styles.rung} ${styles.rungTop}`}>
        <span className={styles.rungStep}>This course</span>
        <span className={styles.rungCourses}><span className={styles.rungCourse} data-status="now"><strong>{ladder.course}</strong><small>On it now</small></span></span>
      </li>
    </ol>
  </figure>;
}

/* ---------- 35 Topic cards ---------- */

/** Course-plan topics as numbered cards in teaching order; approved plans show classes delivered so far. */
export function TopicCards({ items, approved }: { items: readonly { id: string; sequence: number; topic: string; delivered: number }[]; approved: boolean }) {
  const most = Math.max(...items.map(i => i.delivered), 1);
  return <ol className={`items ${styles.topics}`}>{items.map(item => <li key={item.id} className={styles.topic} data-delivered={approved && item.delivered > 0 || undefined}>
    <span className={styles.topicNo} aria-hidden="true">{String(item.sequence).padStart(2, "0")}</span>
    <span className={styles.topicName}>{item.topic}{approved && <span className="meta"> · {item.delivered ? `delivered in ${item.delivered} ${item.delivered === 1 ? "class" : "classes"}` : "not yet delivered"}</span>}</span>
    {approved && <span className={styles.topicBar} aria-hidden="true"><span style={{ inlineSize: `${100 * item.delivered / most}%` }} /></span>}
  </li>)}</ol>;
}

/* ---------- 37 Evidence bars ---------- */

/** Labelled horizontal bars, each a share of 100, with an optional line (dashed tick). Figures are printed beside each bar. */
export function EvidenceBars({ rows, line, title, lineLabel }: { title: string; line?: number; lineLabel?: string;
  rows: readonly { key: string; label: string; value: number | null; detail: string; family?: Family }[] }) {
  if (!rows.some(r => r.value !== null)) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.bars} style={line !== undefined ? { "--line": `${line}%` } as CSSProperties : undefined}>{rows.map(r => <li key={r.key}>
      <span className={styles.barLabel}>{r.label}</span>
      <span className={styles.bar} aria-hidden="true" data-family={r.family ?? (line !== undefined && r.value !== null && r.value < line ? "rose" : "mint")}>
        {r.value !== null && <span style={{ inlineSize: `${Math.min(100, Math.max(0, r.value))}%` }} />}
        {line !== undefined && <i />}
      </span>
      <span className={styles.barValue}>{r.detail}</span>
    </li>)}</ul>
    {line !== undefined && lineLabel && <p className={styles.note}>The dashed line marks {lineLabel}.</p>}
  </figure>;
}

/* ---------- 325 Recovery trajectory ---------- */

export type Trajectory = { id: string; label: string; href: string; before: number; practice: number | null; after: number | null };

/** Before → practice → check, one small line per outcome, against the recovery line. */
export function RecoveryTrajectory({ items, line, title }: { items: readonly Trajectory[]; line: number; title: string }) {
  const shown = items.filter(t => t.practice !== null || t.after !== null);
  if (!shown.length) return null;
  const W = 200, H = 80, top = 8, bottom = 60, xs = [24, 100, 178];
  const y = (v: number) => bottom - (bottom - top) * Math.min(100, Math.max(0, v)) / 100;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.trajectories}>{shown.map(t => {
      const pts = [t.before, t.practice, t.after].map((v, i) => v === null ? null : { x: xs[i], y: y(v), v });
      const drawn = pts.filter((p): p is { x: number; y: number; v: number } => p !== null);
      const end = t.after ?? t.practice!;
      const words = `${t.label}: before ${t.before}%${t.practice !== null ? `, practice ${t.practice}%` : ""}${t.after !== null ? `, check on new questions ${t.after}%` : ", check not taken yet"}`;
      return <li key={t.id} className={styles.trajectory}>
        <a href={t.href}>{t.label}</a>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={words} className={styles.trajSvg}>
          <line x1={8} x2={W - 8} y1={y(line)} y2={y(line)} className={styles.trajLine} />
          <path d={drawn.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y.toFixed(1)}`).join("")} className={styles.trajPath} data-up={end >= t.before || undefined} />
          {drawn.map(p => <circle key={p.x} cx={p.x} cy={p.y} r={3.5} className={p.v < line ? styles.trajLow : styles.trajDot} />)}
          {xs.map((x, i) => <text key={x} x={x} y={H - 2} textAnchor="middle">{["Before", "Practice", "Check"][i]}</text>)}
        </svg>
        <p className={styles.note}>{t.before}% → {t.practice !== null ? `${t.practice}%` : "–"} → {t.after !== null ? `${t.after}%` : "not yet"}</p>
      </li>;
    })}</ul>
    <p className={styles.note}>Dashed line: {line}%. A higher score on a few questions is a good sign, not proof that you have mastered the outcome.</p>
  </figure>;
}

/* ---------- 40 / 326 Hint ladder ---------- */

export type Rung = { position: number; state: "covered" | "missed" | "open" | "locked"; content: ReactNode };
const rungWord = { covered: "Every key point covered", missed: "Hint opened", open: "Your turn", locked: "Opens after the step before" } as const;

/** Guided steps drawn as a ladder: answered rungs below, the open rung next, later rungs locked until you climb to them. */
export function HintLadder({ rungs }: { rungs: readonly Rung[] }) {
  return <ol className={`items ${styles.hints}`}>{rungs.map(r => <li key={r.position} className={styles.hint} data-state={r.state}>
    <span className={styles.hintMark} aria-hidden="true">{r.state === "covered" ? "✓" : r.position}</span>
    <div className="stack">{r.content}<span className={styles.hintState}>{rungWord[r.state]}</span></div>
  </li>)}</ol>;
}

/* ---------- 69 / 334 Evidence mosaic ---------- */

export type MosaicItem = { key: string; kind: string; title: string; detail: string; issuer?: string; when?: string };
const kindFamily: Record<string, Family> = { certificate: "sky", milestone: "lavender", result: "mint", participation: "apricot", club: "rose", contribution: "lavender", skill: "apricot" };
const kindLabel: Record<string, string> = { certificate: "Certificate", milestone: "Project milestone", result: "Published result", participation: "Sport",
  club: "Club achievement", contribution: "Research", skill: "Skill" };

/** Verified records as a mosaic of cards, grouped by type, with a count per type. Certificates take a wider tile. */
export function EvidenceMosaic({ items, title }: { items: readonly MosaicItem[]; title: string }) {
  if (!items.length) return null;
  const kinds = [...new Set(items.map(i => i.kind))].sort((a, b) => Object.keys(kindLabel).indexOf(a) - Object.keys(kindLabel).indexOf(b));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <p className={styles.key}>{kinds.map(k => <span key={k} data-family={kindFamily[k] ?? "sky"}>{kindLabel[k] ?? k} {items.filter(i => i.kind === k).length}</span>)}</p>
    <div className={styles.mosaic}>{kinds.flatMap(k => items.filter(i => i.kind === k)).map(i =>
      <div key={i.key} className={styles.tile} data-family={kindFamily[i.kind] ?? "sky"} data-wide={i.kind === "certificate" || undefined}>
        <span className={styles.tileKind}>{kindLabel[i.kind] ?? i.kind}</span>
        {/* Title drawn by CSS: the list below the mosaic stays the one text copy of each record. */}
        <strong className={styles.tileTitle} data-title={i.title} aria-hidden="true" />
        <span className={styles.tileMeta}>{[i.detail, i.issuer, i.when].filter(Boolean).join(" · ")}</span>
      </div>)}</div>
  </figure>;
}

