import { attendancePercentage } from "../../lib/attendance-math";
import { wallTime, hourLabel } from "../../lib/time-format";
import type { CSSProperties } from "react";
import type { Hue } from "../../lib/areas";
import styles from "./design-charts.module.css";

// The rest of the chart family from Krishna's "Graphs, Visuals" and "Living Geometry" PDFs (10 Dec), on real records only:
// line with a target milestone, area, grouped bars, heat grid, number tiles with a trend line, subject progress tiles and the
// teaching network. Same rules as charts.tsx: ink for data, the warning colour only for "below the minimum" and always with
// words, exact figures in each mark's tooltip and accessible name, a sentence under each chart, and an honest empty state.

const pct = (part: number, whole: number) => whole ? 100 * part / whole : 0;
const fmt = (value: number) => `${value === 100 || value === 0 ? value : attendancePercentage(value, 100)}%`;
const dayMonth = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

function Empty({ title, text }: { title: string; text: string }) {
  return <figure className={styles.figure}><figcaption className={styles.title}>{title}</figcaption><p className={styles.note}>{text}</p></figure>;
}

export type TrendPoint = { key: string; label: string; present: number; recorded: number };

/** Line + milestone: attendance per week with the minimum as a dashed line and the week it was first reached marked. */
export function TrendLine({ points, target, title }: { points: readonly TrendPoint[]; target: number; title: string }) {
  const shown = points.filter(p => p.recorded > 0);
  if (!shown.length) return <Empty title={title} text="No week has marked classes yet." />;
  const W = 320, H = 120, top = 10, bottom = 100, left = 8, right = 312;
  const x = (i: number) => shown.length === 1 ? (left + right) / 2 : left + (right - left) * i / (shown.length - 1);
  const y = (v: number) => bottom - (bottom - top) * v / 100;
  const values = shown.map(p => pct(p.present, p.recorded));
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  const area = `${line}L${x(values.length - 1).toFixed(1)} ${bottom}L${x(0).toFixed(1)} ${bottom}Z`;
  const reached = values.findIndex(v => v >= target);
  const last = values.at(-1)!;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.plot}>
      <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img" aria-label={`${title}: ${shown.map((p, i) => `${p.label} ${fmt(values[i])}`).join(", ")}; minimum ${target}%`}>
        {[0, 50, 100].map(g => <line key={g} x1={left} x2={right} y1={y(g)} y2={y(g)} className={styles.grid} />)}
        <line x1={left} x2={right} y1={y(target)} y2={y(target)} className={styles.target} />
        <text x={right} y={y(target) - 4} className={styles.axis} textAnchor="end">{target}%</text>
        <path d={area} className={styles.area} />
        <path d={line} className={styles.line} pathLength={1} />
        {values.map((v, i) => <circle key={shown[i].key} cx={x(i)} cy={y(v)} r={i === values.length - 1 ? 4 : 3}
          className={v < target ? styles.dotLow : styles.dot}><title>{`${shown[i].label}: ${fmt(v)} (${shown[i].present} of ${shown[i].recorded} marks present)`}</title></circle>)}
        {reached >= 0 && <g className={styles.milestone}>
          <line x1={x(reached)} x2={x(reached)} y1={y(values[reached])} y2={top + 2} />
          <text x={x(reached) > right - 92 ? x(reached) - 8 : x(reached) + 8} y={top + 8} textAnchor={x(reached) > right - 92 ? "end" : "start"}>Reached {target}%</text>
        </g>}
      </svg>
      <ol className={styles.xLabels} style={{ "--n": shown.length } as CSSProperties}>{shown.map(p => <li key={p.key}>{p.label}</li>)}</ol>
    </div>
    <p className={styles.note}>{shown.length === 1 ? `One week marked so far: ${fmt(last)}.` : `Latest week ${fmt(last)} · ${shown.length} weeks marked`}
      {reached >= 0 ? ` · at or above ${target}% since the week of ${shown[reached].label}` : ` · not yet at ${target}%`}</p>
  </figure>;
}

export type HeldDay = { day: string; held: number; marked: number };

/** Area: classes held each day (light) and how many of them have attendance (ink), last two weeks. */
export function HeldMarkedArea({ days, title, timezone }: { days: readonly HeldDay[]; title: string; timezone: string }) {
  if (!days.some(d => d.held > 0)) return <Empty title={title} text="No timetabled class has ended in the last two weeks." />;
  const today = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone }).format(new Date());
  const end = new Date(`${today}T00:00:00Z`).getTime();
  const span = Array.from({ length: 14 }, (_, i) => new Date(end - (13 - i) * 86_400_000).toISOString().slice(0, 10));
  const byDay = new Map(days.map(d => [d.day, d]));
  const rows = span.map(day => byDay.get(day) ?? { day, held: 0, marked: 0 });
  const max = Math.max(...rows.map(r => r.held), 1);
  const W = 320, H = 110, top = 8, bottom = 96, left = 6, right = 314;
  const x = (i: number) => left + (right - left) * i / 13;
  const y = (v: number) => bottom - (bottom - top) * v / max;
  const shape = (pick: (r: HeldDay) => number) =>
    `M${x(0)} ${bottom}` + rows.map((r, i) => `L${x(i).toFixed(1)} ${y(pick(r)).toFixed(1)}`).join("") + `L${x(13)} ${bottom}Z`;
  const held = rows.reduce((n, r) => n + r.held, 0), marked = rows.reduce((n, r) => n + r.marked, 0);
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.plot}>
      <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img"
        aria-label={`${title}: ${rows.filter(r => r.held).map(r => `${dayMonth(r.day)} ${r.marked} of ${r.held} marked`).join(", ")}`}>
        <line x1={left} x2={right} y1={bottom} y2={bottom} className={styles.grid} />
        <path d={shape(r => r.held)} className={styles.areaHeld} />
        <path d={shape(r => r.marked)} className={styles.areaMarked} />
        {rows.map((r, i) => r.held > 0 && <rect key={r.day} x={x(i) - 8} y={top} width={16} height={bottom - top} className={styles.hit}>
          <title>{`${dayMonth(r.day)}: ${r.held} ${r.held === 1 ? "class" : "classes"} held, ${r.marked} marked`}</title></rect>)}
        <text x={left} y={top + 8} className={styles.axis}>{max}</text>
      </svg>
      <div className={styles.xEnds}><span>{dayMonth(span[0])}</span><span>{dayMonth(span[13])}</span></div>
    </div>
    <p className={styles.key}><span data-tone="held">Classes held</span><span data-tone="marked">Attendance taken</span></p>
    <p className={styles.note}>{marked} of {held} classes held in the last two weeks have attendance ({fmt(pct(marked, held))}).</p>
  </figure>;
}

export type SubjectClasses = { subject: string; classes: { section: string; present: number; recorded: number; students: number }[] };

/** Grouped bars: each subject with one column per class that has marked attendance, the minimum as a dashed line. */
export function GroupedBars({ groups, target, title }: { groups: readonly SubjectClasses[]; target: number; title: string }) {
  const shown = groups.map(g => ({ ...g, classes: g.classes.filter(c => c.recorded > 0) })).filter(g => g.classes.length > 0);
  if (!shown.length) return <Empty title={title} text="No subject has marked attendance yet." />;
  const short = (section: string) => section.replace(/^EEE\s+/i, "");
  const classes = [...new Set(shown.flatMap(g => g.classes.map(c => c.section)))].sort();
  const cat = (section: string) => String(classes.indexOf(section) % 4 + 1);
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.groups}>
      <span className={styles.groupTarget} style={{ bottom: `calc(2.75rem + (100% - 2.75rem) * ${target / 100})` }} aria-hidden="true"><b>{target}%</b></span>
      {shown.map(g => <div key={g.subject} className={styles.group}>
        <div className={styles.groupBars}>{g.classes.map(c => {
          const v = pct(c.present, c.recorded), low = v < target;
          const tip = `${g.subject} · ${c.section}: ${fmt(v)} (${c.present} of ${c.recorded} marks, ${c.students} ${c.students === 1 ? "student" : "students"})${low ? `, below ${target}%` : ""}`;
          return <span key={c.section} className={styles.groupBar} data-cat={cat(c.section)} data-low={low || undefined} role="img" tabIndex={0} data-tip={tip} aria-label={tip}>
            <span style={{ height: `${Math.max(v, 2)}%` }} /><small>{short(c.section)}</small>
          </span>;
        })}</div>
        <span className={styles.groupLabel}>{g.subject}</span>
      </div>)}
    </div>
    <p className={styles.key}>{classes.map(c => <span key={c} className={styles.swatch} data-cat={cat(c)}>{c}</span>)}</p>
    <p className={styles.note}>Each column is one class, with its letter under it. Dashed line = the {target}% minimum; &ldquo;!&rdquo; marks a class below it.</p>
  </figure>;
}

export type DensityCell = { weekday: number; start: string; classes: number };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Heat grid: this week's timetable, classes at each weekday and start time; darker means more classes at once. */
export function HeatGrid({ cells, title, unit = "classes" }: { cells: readonly DensityCell[]; title: string; unit?: string }) {
  if (!cells.length) return <Empty title={title} text="Nothing is on the timetable this week." />;
  const starts = [...new Set(cells.map(c => c.start))].sort();
  const days = [1, 2, 3, 4, 5, 6].filter(d => d <= 5 || cells.some(c => c.weekday === d));
  const max = Math.max(...cells.map(c => c.classes));
  const at = (d: number, s: string) => cells.find(c => c.weekday === d && c.start === s)?.classes ?? 0;
  const total = cells.reduce((n, c) => n + c.classes, 0);
  const busiest = days.map(d => ({ d, n: starts.reduce((n, s) => n + at(d, s), 0) })).sort((a, b) => b.n - a.n)[0];
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.heatScroll} role="region" aria-label={title} tabIndex={0}>
      <table className={styles.heat}>
        <thead><tr><th scope="col"><span className="sr-only">Starts at</span></th>{days.map(d => <th key={d} scope="col">{WEEKDAYS[d - 1]}</th>)}</tr></thead>
        <tbody>{starts.map(s => <tr key={s}><th scope="row">{wallTime(s)}</th>{days.map(d => {
          const n = at(d, s);
          return <td key={d} data-level={n ? Math.ceil(4 * n / max) : 0} title={`${WEEKDAYS[d - 1]} ${wallTime(s)}: ${n} ${n === 1 ? unit.replace(/es$|s$/, "") : unit}`}>
            {n || <span aria-label="none">·</span>}</td>;
        })}</tr>)}</tbody>
      </table>
    </div>
    <p className={styles.note}>{total} {total === 1 ? unit.replace(/es$|s$/, "") : unit} this week · busiest day {WEEKDAYS[busiest.d - 1]} with {busiest.n}.</p>
  </figure>;
}

export type Kpi = { label: string; value: number; suffix?: string; decimals?: number; trend?: readonly number[]; trendLabel?: string; tone?: "low";
  family?: "mint" | "sky" | "apricot" | "rose" | "lavender"; href?: string; hrefLabel?: string };

/** Number tiles with a small trend line. The number counts up once on screen (visual only; the real figure is the text). */
export function KpiTiles({ items, label }: { items: readonly Kpi[]; label: string }) {
  if (!items.length) return null;
  return <dl className={styles.kpis} aria-label={label}>{items.map(k => {
    const text = `${k.value.toFixed(k.decimals ?? 0)}${k.suffix ?? ""}`;
    return <div key={k.label} className={styles.kpi} data-tone={k.tone} data-family={k.family}>
      <dt>{k.label}</dt>
      <dd>
        <span className={styles.countUp} style={{ "--to": Math.round(k.value * 10 ** (k.decimals ?? 0)) } as CSSProperties}
          data-decimals={k.decimals ?? 0} data-suffix={k.suffix ?? ""}>{text}</span>
        {k.trend && k.trend.length > 1 && <MiniTrend values={k.trend} label={k.trendLabel ?? `${k.label} trend`} />}
      </dd>
      {k.href && <dd className={styles.kpiLink}><a href={k.href}>{k.hrefLabel ?? "Open"}<span className="sr-only">: {k.label}</span></a></dd>}
    </div>;
  })}</dl>;
}

function MiniTrend({ values, label }: { values: readonly number[]; label: string }) {
  const max = Math.max(...values, 1), min = Math.min(...values, 0);
  const x = (i: number) => 2 + 96 * i / (values.length - 1);
  const y = (v: number) => 22 - 20 * (v - min) / ((max - min) || 1);
  return <svg className={styles.mini} viewBox="0 0 100 24" role="img" aria-label={label}>
    <path pathLength={1} d={values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("")} />
    <circle cx={x(values.length - 1)} cy={y(values.at(-1)!)} r="2.5" />
  </svg>;
}

export type ProgressTile = { key: string; title: string; detail: string; scheduled: number; held: number; marked: number; next?: string; href?: string; kind?: string };

/** Course tiles with micro progress: classes held so far against the timetable, and how many of those have attendance. */
export function SubjectTiles({ tiles, title, empty }: { tiles: readonly ProgressTile[]; title: string; empty: string }) {
  if (!tiles.length) return <Empty title={title} text={empty} />;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.tiles}>{tiles.map(t => {
      const tip = `${t.title}: ${t.held} of ${t.scheduled} timetabled classes held, ${t.marked} with attendance`;
      return <li key={t.key} className={styles.tile} data-kind={t.kind}>
        <span className={styles.tileHead}>{t.href ? <a href={t.href}>{t.title}</a> : t.title}<small>{t.detail}</small></span>
        <span className={styles.micro} role="img" aria-label={tip} title={tip}>
          <span className={styles.microHeld} style={{ width: `${pct(t.held, t.scheduled)}%` }} />
          <span className={styles.microMarked} style={{ width: `${pct(t.marked, t.scheduled)}%` }} />
        </span>
        <span className={styles.tileMeta}>{t.held} of {t.scheduled} held · {t.marked} marked{t.next && <> · next {t.next}</>}</span>
      </li>;
    })}</ul>
    <p className={styles.key}><span data-tone="marked">Held with attendance</span><span data-tone="held">Held, not marked</span><span data-tone="track">Still to come</span></p>
  </figure>;
}

export type NetworkData = { teachers: { id: string; name: string }[]; classes: { section: string; students: number }[]; links: { teacher: string; section: string; subjects: number }[] };

/** Network graphic: teachers on the left, classes on the right, a line for each teacher who teaches that class (thicker = more subjects). */
export function TeachingNetwork({ data, title }: { data: NetworkData; title: string }) {
  if (!data.teachers.length || !data.classes.length) return <Empty title={title} text="No teacher is on a class's subjects yet." />;
  const rowH = 34, H = Math.max(data.teachers.length, data.classes.length) * rowH + 12, W = 320;
  const ty = (i: number) => 6 + rowH / 2 + i * rowH * (Math.max(data.classes.length, data.teachers.length) / data.teachers.length);
  const cy = (i: number) => 6 + rowH / 2 + i * rowH * (Math.max(data.classes.length, data.teachers.length) / data.classes.length);
  const tIndex = new Map(data.teachers.map((t, i) => [t.id, i])), cIndex = new Map(data.classes.map((c, i) => [c.section, i]));
  const maxSubjects = Math.max(...data.links.map(l => l.subjects), 1);
  const cat = (section: string) => String((cIndex.get(section) ?? 0) % 4 + 1);
  const summary = data.teachers.map(t => `${t.name}: ${data.links.filter(l => l.teacher === t.id).map(l => `${l.section} (${l.subjects} ${l.subjects === 1 ? "subject" : "subjects"})`).join(", ")}`).join("; ");
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.network}>
      <ul className={styles.nodesLeft} style={{ blockSize: `${H}px` }}>{data.teachers.map((t, i) => <li key={t.id} style={{ top: `${ty(i) - 11}px` }}>{t.name}</li>)}</ul>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={styles.netSvg} role="img" aria-label={`${title}. ${summary}`} style={{ blockSize: `${H}px` }}>
        {data.links.map(l => {
          const a = tIndex.get(l.teacher), b = cIndex.get(l.section);
          if (a === undefined || b === undefined) return null;
          const y1 = ty(a), y2 = cy(b);
          return <path key={`${l.teacher}${l.section}`} data-cat={cat(l.section)} d={`M4 ${y1} C${W / 2} ${y1} ${W / 2} ${y2} ${W - 4} ${y2}`}
            style={{ strokeWidth: 1 + 3 * l.subjects / maxSubjects }} className={styles.link} pathLength={1}>
            <title>{`${data.teachers[a].name} teaches ${l.subjects} ${l.subjects === 1 ? "subject" : "subjects"} in ${l.section}`}</title></path>;
        })}
        {data.teachers.map((t, i) => <circle key={t.id} cx={4} cy={ty(i)} r={4} className={styles.node} />)}
        {data.classes.map((c, i) => <rect key={c.section} data-cat={cat(c.section)} x={W - 9} y={cy(i) - 5} width={10} height={10} rx={2} className={styles.node} />)}
      </svg>
      <ul className={styles.nodesRight} style={{ blockSize: `${H}px` }}>{data.classes.map((c, i) => <li key={c.section} data-cat={cat(c.section)} style={{ top: `${cy(i) - 11}px` }}>
        {c.section}<small>{c.students} {c.students === 1 ? "student" : "students"}</small></li>)}</ul>
    </div>
    <p className={styles.note}>{data.teachers.length} {data.teachers.length === 1 ? "teacher" : "teachers"} across {data.classes.length} {data.classes.length === 1 ? "class" : "classes"}. A thicker line means more subjects in that class.</p>
  </figure>;
}

export type ShortageWeek = { week: string; below: number; students: number };

/** Shortage trend: students below the minimum at the end of each marked week. */
export function ShortageTrend({ weeks, title, target }: { weeks: readonly ShortageWeek[]; title: string; target: number }) {
  if (!weeks.length) return <Empty title={title} text="No week has marked classes yet." />;
  const max = Math.max(...weeks.map(w => w.students), 1);
  const last = weeks.at(-1)!;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.weekCols}>{weeks.map(w => {
      const tip = `Week of ${dayMonth(w.week)}: ${w.below} of ${w.students} students below ${target}%`;
      return <span key={w.week} role="img" tabIndex={0} data-tip={tip} aria-label={tip} className={styles.weekCol}>
        <span className={styles.weekStack} style={{ height: `${100 * w.students / max}%` }}>
          <span data-low style={{ height: `${pct(w.below, w.students)}%` }} />
        </span>
        <small>{dayMonth(w.week)}</small>
      </span>;
    })}</div>
    <p className={styles.key}><span data-tone="low">Below {target}%</span><span data-tone="ok">At or above</span></p>
    <p className={styles.note}>Week of {dayMonth(last.week)}: {last.below} of {last.students} students below {target}% in at least one subject.</p>
  </figure>;
}

export type SubjectWeek = { offering: string; course: string; week: string; present: number; recorded: number; target: number };

/** Weekly attendance heat grid (Design Bible SA-005): one row per subject, one column per week; mint at or above the minimum,
 * apricot below, the exact figure in every cell. */
export function AttendanceHeat({ cells, title, rowLabel = "Subject" }: { cells: readonly SubjectWeek[]; title: string; rowLabel?: string }) {
  const shown = cells.filter(c => c.recorded > 0);
  if (!shown.length) return <Empty title={title} text="No week has marked classes yet." />;
  const weeks = [...new Set(shown.map(c => c.week))].sort();
  const subjects = [...new Map(shown.map(c => [c.offering, c.course])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.heatScroll} role="region" aria-label={title} tabIndex={0}>
      <table className={styles.heat}>
        <thead><tr><th scope="col">{rowLabel}</th>{weeks.map(w => <th key={w} scope="col">{dayMonth(w)}</th>)}</tr></thead>
        <tbody>{subjects.map(([offering, course]) => <tr key={offering}><th scope="row">{course}</th>{weeks.map(w => {
          const c = shown.find(x => x.offering === offering && x.week === w);
          if (!c) return <td key={w} data-level={0}><span aria-label="no class marked">·</span></td>;
          const v = pct(c.present, c.recorded), low = v < c.target;
          return <td key={w} data-att={low ? "low" : "ok"} title={`${course}, week of ${dayMonth(w)}: ${c.present} of ${c.recorded} (${fmt(v)})${low ? `, below ${c.target}%` : ""}`}>
            {Math.floor(v)}%</td>;
        })}</tr>)}</tbody>
      </table>
    </div>
    <p className={styles.key}><span data-tone="ok">At or above the minimum</span><span data-tone="low">Below it</span></p>
  </figure>;
}

/** Micro progress under a course link (Design Bible "course tile with micro progress"): classes held so far against the
 * timetable, the part with attendance taken, and the next class. Shows nothing when the subject has no timetabled class. */
export function CourseMicro({ held, marked, scheduled, next }: { held: number; marked: number; scheduled: number; next?: string }) {
  if (!scheduled) return null;
  const tip = `${held} of ${scheduled} timetabled classes held, ${marked} with attendance${next ? `, next ${next}` : ""}`;
  return <span className={styles.courseMicro}>
    <span className={styles.micro} role="img" aria-label={tip} title={tip}>
      <span className={styles.microHeld} style={{ width: `${pct(held, scheduled)}%` }} />
      <span className={styles.microMarked} style={{ width: `${pct(marked, scheduled)}%` }} />
    </span>
    <span className={styles.tileMeta}>{held} of {scheduled} classes held · {marked} marked{next && <> · next {next}</>}</span>
  </span>;
}

export type WorkloadRow = { key: string; name: string; parts: { label: string; value: number; family: "sky" | "apricot" | "lavender" | "mint" | "rose" }[] };

/** Workload stacked bars (Design Bible DH): one bar per teacher, each part a kind of work, named in the key and the tooltip. */
export function WorkloadBars({ rows, title }: { rows: readonly WorkloadRow[]; title: string }) {
  const totals = rows.map(r => r.parts.reduce((n, p) => n + p.value, 0));
  const max = Math.max(...totals, 0);
  if (!max) return <Empty title={title} text="No classes, evaluations or open attendance for any teacher yet." />;
  const keys = rows[0]?.parts.map(p => ({ label: p.label, family: p.family })) ?? [];
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.workload}>{rows.map((r, i) => {
      const tip = `${r.name}: ${r.parts.map(p => `${p.value} ${p.label.toLowerCase()}`).join(", ")}`;
      return <li key={r.key} tabIndex={0} data-tip={tip} aria-label={tip}>
        <span className={styles.workName}>{r.name}</span>
        <span className={styles.workBar} aria-hidden="true">{r.parts.filter(p => p.value > 0).map(p =>
          <span key={p.label} data-family={p.family} style={{ width: `${100 * p.value / max}%` }} />)}</span>
        <span className={styles.workTotal}>{totals[i]}</span>
      </li>;
    })}</ul>
    <p className={styles.key}>{keys.map(k => <span key={k.label} className={styles.famSwatch} data-family={k.family}>{k.label}</span>)}</p>
  </figure>;
}

/** Bible p17: how a class scored on one assignment. Ten bands of the maximum; published results only. */
export function ScoreSpread({ marks, max, title }: { marks: readonly number[]; max: number; title: string }) {
  if (!marks.length || max <= 0) return <Empty title={title} text="The spread appears once you publish marks for this assignment." />;
  const bins = Array.from({ length: 10 }, (_, i) => marks.filter(m => Math.min(9, Math.floor(10 * m / max)) === i).length);
  const top = Math.max(...bins);
  const sorted = [...marks].sort((a, b) => a - b);
  const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.spread} aria-label={`${title}: ${bins.map((n, i) => `${i * 10}–${i === 9 ? 100 : i * 10 + 9}%: ${n}`).join(", ")}`}>
      {bins.map((n, i) => <li key={i} data-tip={`${i * 10}–${i === 9 ? 100 : i * 10 + 9}% of ${max}: ${n} ${n === 1 ? "student" : "students"}`} data-low={i < 4 || undefined}>
        <span className={styles.spreadBar} style={{ blockSize: `${n ? Math.max(6, 100 * n / top) : 0}%` }} />
        <span className={styles.spreadLabel} aria-hidden="true">{i * 10}</span></li>)}
    </ol>
    <p className={styles.note}>{marks.length} published · median {Math.round(10 * median) / 10} of {max} · lowest {sorted[0]}, highest {sorted.at(-1)}.</p>
  </figure>;
}

/** Bible p17 / FC-027: the next six days hour by hour, so a meeting can go where everyone is free. */
export function BusyGrid({ cells, title, days }: { cells: readonly { day: string; hour: number; busy: "class" | "meeting" }[]; title: string; days: readonly { iso: string; label: string }[] }) {
  const hours = [...new Set([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, ...cells.map(c => c.hour)])].sort((a, b) => a - b);
  const at = (d: string, h: number) => cells.find(c => c.day === d && c.hour === h)?.busy;
  const label = hourLabel;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.heatScroll} role="region" aria-label={title} tabIndex={0}>
      <table className={styles.heat}>
        <thead><tr><th scope="col"><span className="sr-only">Hour</span></th>{days.map(d => <th key={d.iso} scope="col">{d.label}</th>)}</tr></thead>
        <tbody>{hours.map(h => <tr key={h}><th scope="row">{label(h)}</th>{days.map(d => {
          const b = at(d.iso, h);
          return <td key={d.iso} data-busy={b ?? "free"} title={`${d.label} ${label(h)}: ${b === "class" ? "class" : b === "meeting" ? "meeting" : "free"}`}>
            {b === "class" ? "C" : b === "meeting" ? "M" : <span aria-label="free">·</span>}</td>;
        })}</tr>)}</tbody>
      </table>
    </div>
    <p className={styles.key}><span data-tone="class">C class you teach</span><span data-tone="meeting">M meeting</span><span data-tone="free">· free</span></p>
  </figure>;
}

/** Bible p19 department tree: department → class → students, subjects and teachers, with a bar for class size. */
export function DepartmentTree({ rows, title }: { rows: readonly { department: string; section: string; students: number; subjects: number; teachers: readonly string[] }[]; title: string }) {
  if (!rows.length) return <Empty title={title} text="No classes with subjects yet." />;
  const departments = [...new Set(rows.map(r => r.department))];
  const most = Math.max(1, ...rows.map(r => r.students));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.tree}>{departments.map(d => {
      const classes = rows.filter(r => r.department === d);
      const students = classes.reduce((n, r) => n + r.students, 0);
      return <li key={d}><details open>
        <summary><strong>{d}</strong> <span className={styles.treeMeta}>{classes.length} {classes.length === 1 ? "class" : "classes"} · {students} {students === 1 ? "student" : "students"}</span></summary>
        <ul>{classes.map(r => <li key={r.section} className={styles.treeClass}>
          <span className={styles.treeName}>{r.section}</span>
          <span className={styles.treeBar} aria-hidden="true"><span style={{ inlineSize: `${100 * r.students / most}%` }} /></span>
          <span className={styles.treeMeta}>{r.students} {r.students === 1 ? "student" : "students"} · {r.subjects} {r.subjects === 1 ? "subject" : "subjects"}
            {r.teachers.length ? ` · ${r.teachers.join(", ")}` : " · no teacher yet"}</span>
        </li>)}</ul>
      </details></li>;
    })}</ul>
  </figure>;
}

/** Bible p19 SLA: open requests by wait (mint under a day … rose over a week) and closed per week with the median time to close. */
export function RequestAgeing({ data, title }: { data: { open: { under_day: number; one_three: number; three_seven: number; over_week: number }; weeks: readonly { week: string; closed: number; median_hours: number | null }[] }; title: string }) {
  const parts = [["Under a day", data.open.under_day, "mint"], ["1 to 3 days", data.open.one_three, "sky"], ["3 to 7 days", data.open.three_seven, "apricot"], ["Over a week", data.open.over_week, "rose"]] as const;
  const open = parts.reduce((n, p) => n + p[1], 0);
  if (!open && !data.weeks.length) return <Empty title={title} text="No service requests yet. Waiting times show here once requests come in." />;
  const top = Math.max(1, ...data.weeks.map(w => w.closed));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    {open > 0 && <div className={styles.workBar} role="img" aria-label={`${open} open: ${parts.map(p => `${p[1]} ${p[0].toLowerCase()}`).join(", ")}`}>
      {parts.filter(p => p[1]).map(p => <span key={p[0]} data-family={p[2]} style={{ flexGrow: p[1] }} title={`${p[0]}: ${p[1]}`} />)}</div>}
    <p className={styles.key}>{parts.map(p => <span key={p[0]} className={styles.famSwatch} style={{ "--fam": `var(--${p[2]}-strong)` } as CSSProperties}>{p[0]} {p[1]}</span>)}</p>
    {data.weeks.length > 0 && <ol className={styles.spread} style={{ gridTemplateColumns: `repeat(${data.weeks.length}, minmax(0, 1fr))` }} aria-label="Requests closed each week">
      {data.weeks.map(w => <li key={w.week} data-tip={`Week of ${dayMonth(w.week)}: ${w.closed} closed${w.median_hours != null ? `, median ${w.median_hours} h` : ""}`}>
        <span className={styles.spreadBar} style={{ blockSize: `${Math.max(6, 100 * w.closed / top)}%` }} />
        <span className={styles.spreadLabel} aria-hidden="true">{dayMonth(w.week)}</span></li>)}
    </ol>}
  </figure>;
}

/** Bible scatter: attendance (across) against internal marks (up), one dot per student; the dashed lines are the attendance
 * minimum and half marks, so the lower-left corner holds the students who need help on both. */
export function AttendanceMarksScatter({ points, minimum, title }: { points: readonly { student: string; name: string; attendance: number; marks: number }[]; minimum: number; title: string }) {
  if (!points.length) return <Empty title={title} text="Shows once internal marks are published for students who also have attendance." />;
  const W = 320, H = 200, L = 30, B = 26, T = 8, R = 8;
  const x = (v: number) => L + (W - L - R) * v / 100, y = (v: number) => T + (H - T - B) * (1 - v / 100);
  const both = points.filter(p => p.attendance < minimum && p.marks < 50).length;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img" aria-label={`${title}: ${points.length} students; ${both} below ${minimum}% attendance and below half marks`}>
      {[0, 50, 100].map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={styles.grid} /><text x={L - 4} y={y(v) + 4} textAnchor="end" className={styles.axis}>{v}</text></g>)}
      <rect x={L} y={y(50)} width={x(minimum) - L} height={y(0) - y(50)} className={styles.zone} />
      <line x1={x(minimum)} x2={x(minimum)} y1={T} y2={y(0)} className={styles.target} />
      <line x1={L} x2={W - R} y1={y(50)} y2={y(50)} className={styles.target} />
      {points.map(p => <circle key={p.student} cx={x(p.attendance)} cy={y(p.marks)} r={4.5}
        className={p.attendance < minimum && p.marks < 50 ? styles.dotLow : styles.dot}><title>{`${p.name}: attendance ${p.attendance}%, marks ${p.marks}%`}</title></circle>)}
      <text x={W - R} y={H - 4} textAnchor="end" className={styles.axis}>Attendance %</text>
      <text x={L + 2} y={T + 8} className={styles.axis}>Marks %</text>
    </svg>
    <p className={styles.note}>{points.length} {points.length === 1 ? "student" : "students"} · {both} below {minimum}% attendance and below half marks (shaded corner).</p>
  </figure>;
}

/** Bible treemap: each part's share as a block whose area is its count (rows of blocks, largest first). */
export function Treemap({ items, title, unit }: { items: readonly { label: string; value: number }[]; title: string; unit: [string, string] }) {
  const shown = items.filter(i => i.value > 0).sort((a, b) => b.value - a.value);
  if (!shown.length) return <Empty title={title} text={`No ${unit[1]} yet.`} />;
  const total = shown.reduce((n, i) => n + i.value, 0);
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.treemap} role="list" aria-label={title}>
      {shown.map((i, k) => <div key={i.label} role="listitem" className={styles.tile} data-cat={String(k % 4 + 1)}
        style={{ flexGrow: i.value, flexBasis: `${Math.max(12, 100 * i.value / total)}%` }} title={`${i.label}: ${i.value} ${i.value === 1 ? unit[0] : unit[1]}`}>
        <strong>{i.label}</strong><span>{i.value} {i.value === 1 ? unit[0] : unit[1]} · {Math.round(100 * i.value / total)}%</span></div>)}
    </div>
  </figure>;
}

/** Bible radar: one value per axis (0-100), at least three axes, with a 50% ring for reference. */
export function Radar({ axes, title }: { axes: readonly { label: string; value: number }[]; title: string }) {
  if (axes.length < 3) return null;
  const C = 110, Rr = 78, n = axes.length;
  const pt = (i: number, v: number) => { const a = -Math.PI / 2 + 2 * Math.PI * i / n; return [C + Rr * v / 100 * Math.cos(a), C + Rr * v / 100 * Math.sin(a)]; };
  const poly = (v: (i: number) => number) => axes.map((_, i) => pt(i, v(i)).map(z => z.toFixed(1)).join(",")).join(" ");
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox="-62 0 344 220" className={styles.radar} role="img" aria-label={`${title}: ${axes.map(a => `${a.label} ${a.value}%`).join(", ")}`}>
      {[50, 100].map(r => <polygon key={r} points={poly(() => r)} className={styles.radarRing} />)}
      {axes.map((a, i) => { const [x, y] = pt(i, 100), [lx, ly] = pt(i, 118);
        return <g key={a.label}><line x1={C} y1={C} x2={x} y2={y} className={styles.radarRing} />
          <text x={lx} y={ly} textAnchor={Math.abs(lx - C) < 8 ? "middle" : lx > C ? "start" : "end"} dominantBaseline="middle" className={styles.radarLabel}>{a.label.length > 12 ? `${a.label.slice(0, 11)}…` : a.label}</text></g>; })}
      <polygon points={poly(i => axes[i].value)} className={styles.radarArea} />
      {axes.map((a, i) => { const [x, y] = pt(i, a.value); return <circle key={a.label} cx={x} cy={y} r={3} className={styles.radarDot}><title>{`${a.label}: ${a.value}%`}</title></circle>; })}
    </svg>
  </figure>;
}

/** Bible Gantt: each milestone as a bar from the one before it (the first from the earliest date shown) to its due date,
 * with today marked. Mint = done, rose = overdue, sky = still to come. */
export function MilestoneGantt({ items, title, today }: { items: readonly { id: string; title: string; due: string; done: boolean; overdue: boolean }[]; title: string; today: string }) {
  if (!items.length) return null;
  const sorted = [...items].sort((a, b) => a.due.localeCompare(b.due));
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  const start = Math.min(day(sorted[0].due) - 7, day(today)), end = Math.max(day(sorted.at(-1)!.due), day(today)) + 3;
  const pos = (d: number) => `${(100 * (d - start) / (end - start)).toFixed(2)}%`;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.gantt} aria-label={title}>
      {sorted.map((m, i) => { const from = i ? day(sorted[i - 1].due) : day(m.due) - 7, to = day(m.due);
        const state = m.done ? "done" : m.overdue ? "late" : "todo";
        return <li key={m.id}><span className={styles.ganttName}>{m.title}</span>
          <span className={styles.ganttTrack}><span className={styles.ganttBar} data-state={state} style={{ insetInlineStart: pos(from), inlineSize: `calc(${pos(to)} - ${pos(from)} + 4px)` }}
            title={`${m.title}: due ${dayMonth(m.due)} · ${m.done ? "done" : m.overdue ? "overdue" : "to come"}`} />
            <span className={styles.ganttToday} style={{ insetInlineStart: pos(day(today)) }} aria-hidden="true" /></span>
          <span className={styles.ganttDue}>{dayMonth(m.due)} · {m.done ? "Done" : m.overdue ? "Overdue" : "To come"}</span></li>; })}
    </ol>
  </figure>;
}

/** Bible p25 heatmap: reported disruptions by route and hour of day (college time), darker = more reports. */
export function DisruptionHeat({ items, title }: { items: readonly { route: string; hour: number; count: number }[]; title: string }) {
  if (!items.length) return null;
  const routes = [...new Set(items.map(i => i.route))].sort();
  const hours = [...new Set(items.map(i => Number(i.hour)))].sort((a, b) => a - b);
  const at = (r: string, h: number) => items.filter(i => i.route === r && Number(i.hour) === h).reduce((n, i) => n + i.count, 0);
  const max = Math.max(...routes.flatMap(r => hours.map(h => at(r, h))));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.heatScroll} role="region" aria-label={title} tabIndex={0}>
      <table className={styles.heat}>
        <thead><tr><th scope="col">Route</th>{hours.map(h => <th key={h} scope="col">{hourLabel(h)}</th>)}</tr></thead>
        <tbody>{routes.map(r => <tr key={r}><th scope="row">{r}</th>{hours.map(h => { const n = at(r, h);
          return <td key={h} data-level={n ? Math.ceil(4 * n / max) : 0} title={`${r} around ${hourLabel(h)}: ${n} ${n === 1 ? "report" : "reports"}`}>{n || <span aria-label="none">·</span>}</td>; })}</tr>)}</tbody>
      </table>
    </div>
  </figure>;
}

/** Bible Sankey: every request received flows to where it stands now (waiting, being worked on, resolved, declined);
 * ribbon width = number of requests. */
export function RequestFlow({ counts, title }: { counts: { submitted: number; in_progress: number; resolved: number; declined: number }; title: string }) {
  const parts = [["Waiting", counts.submitted, "apricot"], ["Being worked on", counts.in_progress, "sky"], ["Resolved", counts.resolved, "mint"], ["Declined", counts.declined, "rose"]] as const;
  const total = parts.reduce((n, p) => n + p[1], 0);
  if (!total) return null;
  const H = 160, gap = 6, usable = H - gap * (parts.filter(p => p[1]).length - 1);
  let yL = 0, yR = 0;
  const ribbons = parts.filter(p => p[1]).map(p => { const h = usable * p[1] / total, hl = H * p[1] / total;
    const r = { p, l0: yL, l1: yL + hl, r0: yR, r1: yR + h }; yL += hl; yR += h + gap; return r; });
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 350 ${H}`} className={styles.svg} role="img" aria-label={`${title}: ${total} received; ${parts.map(p => `${p[1]} ${p[0].toLowerCase()}`).join(", ")}`}>
      <rect x={0} y={0} width={10} height={H} rx={3} className={styles.flowSource} />
      {ribbons.map(r => <g key={r.p[0]} className={styles.flow} data-family={r.p[2]}>
        <path d={`M10 ${r.l0} C120 ${r.l0} 120 ${r.r0} 200 ${r.r0} L200 ${r.r1} C120 ${r.r1} 120 ${r.l1} 10 ${r.l1} Z`} />
        <rect x={200} y={r.r0} width={10} height={Math.max(2, r.r1 - r.r0)} rx={3} />
        <text x={216} y={(r.r0 + r.r1) / 2} dominantBaseline="middle" className={styles.axis}>{r.p[0]} {r.p[1]}</text>
      </g>)}
    </svg>
    <p className={styles.note}>{total} {total === 1 ? "request" : "requests"} received; the right side shows where each one stands now.</p>
  </figure>;
}

/** Bible month calendar: a Monday-first month grid with a coloured dot per kind of entry on each day (sky class,
 * apricot deadline, rose exam, lavender event, mint college date); each day jumps to its entries in the list below. */
export function MonthGrid({ month, today, days, label }: { month: string; today: string; days: Record<string, readonly string[]>; label: string }) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1)), count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;
  const cells = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)];
  return <div className={styles.month} role="group" aria-label={label}>
    <div className={styles.monthHead} aria-hidden="true">{WEEKDAYS.map(d => <span key={d}>{d}</span>)}<span>Sun</span></div>
    <div className={styles.monthDays}>{cells.map((d, i) => d === null ? <span key={`x${i}`} aria-hidden="true" /> :
      <span key={d} data-today={d === today || undefined}>
        {days[d]?.length ? <a href={`#day-${d}`} aria-label={`${d}: ${days[d].length} ${days[d].length === 1 ? "entry" : "entries"}`}>{Number(d.slice(8))}
          <i>{[...new Set(days[d])].slice(0, 4).map(k => <b key={k} data-kind={k} />)}</i></a> : <em aria-hidden="true">{Number(d.slice(8))}</em>}
      </span>)}</div>
  </div>;
}

/** Bible bullet bar: a value against its maximum, with an optional second segment (committed) and a target tick. */
export function Meter({ value, max, second, target, label, family = "sky", hue, decorative }: { value: number; max: number; second?: number; target?: number; label: string; family?: "sky" | "mint" | "apricot" | "lavender" | "rose"; /** A subject's own colour, in place of a family. */ hue?: Hue; decorative?: boolean }) {
  if (!(max > 0)) return null;
  const w = (v: number) => `${Math.min(100, Math.max(0, 100 * v / max))}%`;
  // Every use sits beside text that states the same numbers, so the bar is hidden from screen readers (and from label lookups).
  void decorative;
  return <span className={styles.meter} data-family={hue ? undefined : family} data-hue={hue} aria-hidden="true" title={label}>
    <span className={styles.meterFill} style={{ inlineSize: w(value) }} />
    {second !== undefined && second > 0 && <span className={styles.meterSecond} style={{ insetInlineStart: w(value), inlineSize: w(second) }} />}
    {target !== undefined && <span className={styles.meterTick} style={{ insetInlineStart: w(target) }} />}
  </span>;
}

/** Bible Kanban: items in columns by state, each card a link to its full record lower on the page. */
export function KanbanBoard({ columns, label }: { columns: readonly { key: string; title: string; family: "sky" | "mint" | "apricot" | "lavender" | "rose"; cards: readonly { id: string; title: string; meta?: string; progress?: number }[] }[]; label: string }) {
  if (!columns.some(c => c.cards.length)) return null;
  return <div className={styles.kanban} role="group" aria-label={label}>{columns.map(c => <div key={c.key} className={styles.kanbanCol} data-family={c.family}>
    <h3>{c.title} <span>{c.cards.length}</span></h3>
    {c.cards.length ? <ul>{c.cards.map(card => <li key={card.id}><a href={`#${card.id}`}>{card.title}</a>{card.meta && <small>{card.meta}</small>}
      {card.progress !== undefined && <Meter value={card.progress} max={100} family={c.family} label={`${card.progress}% done`} decorative />}</li>)}</ul>
      : <p>None</p>}
  </div>)}</div>;
}

/** Bible funnel: each stage as a centred bar narrowing to the next, with the count and the share of the first stage. */
export function Funnel({ stages, title }: { stages: readonly { label: string; value: number }[]; title: string }) {
  const top = stages[0]?.value ?? 0;
  if (!top) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.funnel} aria-label={`${title}: ${stages.map(s => `${s.label} ${s.value}`).join(", ")}`}>
      {stages.map((s, i) => <li key={s.label} data-cat={String(i % 4 + 1)}>
        <span className={styles.funnelBar} style={{ inlineSize: `${Math.max(4, 100 * s.value / top)}%` }} />
        <span className={styles.funnelText}><strong>{s.value}</strong> {s.label}{i > 0 && ` · ${Math.round(100 * s.value / top)}%`}</span></li>)}
    </ol>
  </figure>;
}

/** Bible donut: parts of one whole around a ring (mint ok, apricot warning, rose low), the total in the middle. */
export function Donut({ parts, title, unit }: { parts: readonly { label: string; count: number; tone: "ok" | "warn" | "low" }[]; title: string; unit: [string, string] }) {
  const total = parts.reduce((n, p) => n + p.count, 0);
  if (!total) return null;
  const R = 42, C = 2 * Math.PI * R;
  const shown = parts.filter(p => p.count);
  const starts = shown.map((_, i) => shown.slice(0, i).reduce((n, q) => n + C * q.count / total, 0));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.donutRow}>
      <svg viewBox="0 0 110 110" className={styles.donut} role="img" aria-label={`${title}: ${parts.map(p => `${p.count} ${p.label}`).join(", ")}; ${total} in all`}>
        <circle cx="55" cy="55" r={R} className={styles.donutTrack} />
        {shown.map((p, i) => { const len = C * p.count / total; return <circle key={p.label} cx="55" cy="55" r={R} data-tone={p.tone}
          className={styles.donutPart} strokeDasharray={`${Math.max(0, len - 2)} ${C}`} strokeDashoffset={-starts[i]} transform="rotate(-90 55 55)" />; })}
        <text x="55" y="53" textAnchor="middle" className={styles.donutTotal}>{total}</text>
        <text x="55" y="68" textAnchor="middle" className={styles.donutUnit}>{total === 1 ? unit[0] : unit[1]}</text>
      </svg>
      <ul className={styles.donutKey}>{parts.map(p => <li key={p.label} data-tone={p.tone}><b>{p.count}</b> {p.label} · {Math.round(100 * p.count / total)}%</li>)}</ul>
    </div>
  </figure>;
}

/** Bible p19 objective tree: each plan, its goals under it, and how many of each goal's actions are done
 * (bar = done ÷ actions; rose when any action is overdue). */
export function ObjectiveTree({ plans, title }: { plans: readonly { id: string; title: string; state: string; goals: readonly { id: string; position: number; goal: string; actions: number; done: number; overdue: number }[] }[]; title: string }) {
  if (!plans.length) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.tree}>{plans.map(p => <li key={p.id}><details open>
      <summary><strong>{p.title}</strong> <span className={styles.treeMeta}>{p.goals.length} {p.goals.length === 1 ? "goal" : "goals"} · {p.state === "approved" ? "approved" : p.state === "returned" ? "returned" : "awaiting decision"}</span></summary>
      <ul>{p.goals.map(g => <li key={g.id} className={styles.treeClass}>
        <span className={styles.treeName}>Goal {g.position}</span>
        <span className={styles.treeBar} data-late={g.overdue ? "" : undefined} aria-hidden="true"><span style={{ inlineSize: `${pct(g.done, g.actions)}%` }} /></span>
        <span className={styles.treeMeta}>{g.goal} · {g.actions ? `${g.done} of ${g.actions} ${g.actions === 1 ? "action" : "actions"} done` : "no actions yet"}{g.overdue ? ` · ${g.overdue} overdue` : ""}</span>
      </li>)}</ul>
    </details></li>)}</ul>
  </figure>;
}

/** Bible p19 waterfall: the allocated total, a drop for what each head has spent and committed, and what remains. */
export function Waterfall({ total, steps, title, money }: { total: number; steps: readonly { label: string; spent: number; committed: number }[]; title: string; money: (paise: number) => string }) {
  const used = steps.reduce((n, s) => n + s.spent + s.committed, 0), remaining = total - used, top = Math.max(total, used, 1);
  const drops = steps.filter(s => s.spent + s.committed > 0);
  const bars = drops.map((s, i) => { const from = total - drops.slice(0, i).reduce((n, d) => n + d.spent + d.committed, 0); return { ...s, from, to: from - s.spent - s.committed }; });
  const pos = (v: number) => `${(100 * Math.max(0, v) / top).toFixed(2)}%`;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.fall} aria-label={title}>
      <li><span className={styles.fallName}>Allocated</span><span className={styles.fallTrack}><span className={styles.fallBar} data-kind="total" style={{ insetInlineStart: 0, inlineSize: pos(total) }} /></span><span className={styles.fallValue}>{money(total)}</span></li>
      {bars.map(b => <li key={b.label}><span className={styles.fallName}>{b.label}</span>
        <span className={styles.fallTrack}><span className={styles.fallBar} data-kind="drop" style={{ insetInlineStart: pos(b.to), inlineSize: `calc(${pos(b.from)} - ${pos(b.to)})` }} title={`${b.label}: spent ${money(b.spent)}, committed ${money(b.committed)}`} /></span>
        <span className={styles.fallValue}>−{money(b.spent + b.committed)}</span></li>)}
      <li><span className={styles.fallName}>Remaining</span><span className={styles.fallTrack}><span className={styles.fallBar} data-kind={remaining < 0 ? "over" : "left"} style={{ insetInlineStart: 0, inlineSize: pos(Math.abs(remaining)) }} /></span><span className={styles.fallValue}>{money(remaining)}</span></li>
    </ol>
    <p className={styles.note}>{bars.length ? `Each drop is what one head has spent and committed so far.` : "Nothing spent or committed yet."}{remaining < 0 ? " Spending is over the allocation." : ""}</p>
  </figure>;
}

/** Bible p18 impact network: who waits on whom. A line from the office that sent requests to the office they wait on,
 * thicker for more records; the number on the right is how many are still waiting. */
const cut = (text: string, most: number) => text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;
export function WaitNetwork({ links, title }: { links: readonly { from: string; to: string; records: number; waiting: number; what: string }[]; title: string }) {
  if (!links.length) return null;
  const left = [...new Set(links.map(l => l.from))], right = [...new Set(links.map(l => l.to))];
  const H = Math.max(left.length, right.length, 2) * 44, y = (list: string[], name: string) => (list.indexOf(name) + .5) * H / list.length;
  const most = Math.max(1, ...links.map(l => l.records));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`-20 0 420 ${H}`} className={styles.svg} role="img" aria-label={`${title}: ${links.map(l => `${l.what}, ${l.from} waits on ${l.to}: ${l.records} ${l.records === 1 ? "record" : "records"}, ${l.waiting} still waiting`).join("; ")}`}>
      {links.map(l => { const a = y(left, l.from), b = y(right, l.to);
        return <path key={`${l.what}|${l.from}|${l.to}`} d={`M130 ${a} C190 ${a} 190 ${b} 250 ${b}`} className={styles.waitLink} data-waiting={l.waiting ? "" : undefined}
          style={{ strokeWidth: 2 + 8 * l.records / most }}><title>{`${l.what}: ${l.from} → ${l.to}, ${l.records} ${l.records === 1 ? "record" : "records"}, ${l.waiting} still waiting`}</title></path>; })}
      {left.map(n => <text key={n} x={124} y={y(left, n)} textAnchor="end" dominantBaseline="middle" className={styles.name}>{cut(n, 22)}</text>)}
      {right.map(n => { const waiting = links.filter(l => l.to === n).reduce((s, l) => s + l.waiting, 0);
        return <text key={n} x={256} y={y(right, n)} dominantBaseline="middle" className={styles.name}>{cut(n, waiting ? 11 : 22)}{waiting ? ` · ${waiting} waiting` : ""}</text>; })}
    </svg>
    <p className={styles.note}>Left: who sent the requests. Right: who they wait on. A thicker line means more records; amber lines still have requests waiting.</p>
  </figure>;
}

/** Bible p15 topic tree: subject, then course outcome, then concepts, with the student's own right answers where they have some. */
export function TopicTree({ courses, title }: { title: string;
  courses: readonly { id: string; name: string; outcomes: readonly { id: string; code: string; statement: string; concepts: readonly { id: string; name: string; answers: number; correct: number }[] }[] }[] }) {
  if (!courses.length) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.tree}>{courses.map(c => {
      const topics = c.outcomes.reduce((n, o) => n + o.concepts.length, 0);
      return <li key={c.id}><details>
        <summary><strong>{c.name}</strong> <span className={styles.treeMeta}>{c.outcomes.length} {c.outcomes.length === 1 ? "outcome" : "outcomes"} · {topics} {topics === 1 ? "topic" : "topics"}</span></summary>
        <ul>{c.outcomes.map(o => <li key={o.id} className={styles.treeLeaf}>
          <span><strong>{o.code}</strong> {o.statement}</span>
          {o.concepts.length > 0 ? <ul>{o.concepts.map(k => <li key={k.id} className={styles.treeClass}>
            <span className={styles.treeName}>{k.name}</span>
            <span className={styles.treeBar} aria-hidden="true"><span style={{ inlineSize: `${pct(k.correct, k.answers)}%` }} /></span>
            <span className={styles.treeMeta}>{k.answers ? `${k.correct} of ${k.answers} of your answers right` : "no practice answers yet"}</span>
          </li>)}</ul> : <span className={styles.treeMeta}> · no topics added yet</span>}
        </li>)}</ul>
      </details></li>;
    })}</ul>
  </figure>;
}
