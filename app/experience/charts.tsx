import styles from "./charts.module.css";

// Charts for real records (10 Dec). Plain HTML drawn on the server, so they show on any phone with no script to load.
// Rules: one measure per chart, one ink colour for the data, the status colour only for "below the minimum" and always with
// the words beside it; every bar and column carries its exact figures in its tooltip and accessible name, and a summary
// line under the chart says the same in words. A chart with no records says so instead of drawing an empty frame.

const pct = (present: number, recorded: number) => recorded ? 100 * present / recorded : 0;
const fmt = (value: number) => `${value.toFixed(value === 100 || value === 0 ? 0 : 1)}%`;

export type BarRow = { key: string; label: string; present: number; recorded: number; target: number; href?: string; detail?: string };

/** Horizontal bars: attendance (present over recorded) per subject, class or department, with the minimum as a tick. */
export function AttendanceBars({ rows, title, empty, note }: { rows: readonly BarRow[]; title: string; empty: string; note?: string }) {
  const shown = rows.filter(r => r.recorded > 0);
  if (!shown.length) return <figure className={styles.figure}><figcaption className={styles.title}>{title}</figcaption><p className={styles.empty}>{empty}</p></figure>;
  const below = shown.filter(r => pct(r.present, r.recorded) < r.target).length;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.bars}>{shown.map(r => {
      const value = pct(r.present, r.recorded), low = value < r.target;
      const tip = `${r.label}: ${fmt(value)} (${r.present} of ${r.recorded} marks present), minimum ${r.target}%${low ? ", below the minimum" : ""}`;
      const label = r.href ? <a href={r.href}>{r.label}</a> : r.label;
      return <li key={r.key} className={styles.barRow} data-low={low || undefined} tabIndex={0} data-tip={tip} aria-label={tip}>
        <span className={styles.barLabel}>{label}{r.detail && <small>{r.detail}</small>}</span>
        <span className={styles.track} aria-hidden="true">
          <span className={styles.fill} style={{ width: `${Math.max(value, 1.5)}%` }} />
          <span className={styles.tick} style={{ left: `${r.target}%` }} />
        </span>
        <span className={styles.value}>{fmt(value)}{low && <em>Below {r.target}%</em>}</span>
      </li>;
    })}</ul>
    <p className={styles.legend}><span className={styles.keyTick} aria-hidden="true" /> {note ?? `Line = the ${shown[0].target}% minimum`}
      {" · "}{below ? `${below} of ${shown.length} below it` : `All ${shown.length} at or above it`}</p>
  </figure>;
}

export type Day = { day: string; present: number; recorded: number };

/** Columns: attendance per college day for the last two weeks (days with no marked class are left as a gap and say so). */
export function AttendanceDays({ days, target, title, timezone }: { days: readonly Day[]; target: number; title: string; timezone: string }) {
  const today = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone }).format(new Date());
  const span: string[] = [];
  const end = new Date(`${today}T00:00:00Z`);
  for (let i = 13; i >= 0; i--) span.push(new Date(end.getTime() - i * 86_400_000).toISOString().slice(0, 10));
  const byDay = new Map(days.map(d => [d.day, d]));
  const counted = span.map(d => byDay.get(d)).filter((d): d is Day => !!d && d.recorded > 0);
  if (!counted.length) return <figure className={styles.figure}><figcaption className={styles.title}>{title}</figcaption>
    <p className={styles.empty}>No class has been marked in the last two weeks.</p></figure>;
  const label = (iso: string, style: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { ...style, timeZone: "UTC" });
  const present = counted.reduce((n, d) => n + d.present, 0), recorded = counted.reduce((n, d) => n + d.recorded, 0);
  const last = counted.at(-1)!;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.columns}>
      <span className={styles.target} style={{ bottom: `${target}%` }} aria-hidden="true"><b>{target}%</b></span>
      {span.map(iso => {
        const d = byDay.get(iso);
        const name = label(iso, { weekday: "short", day: "numeric", month: "short" });
        if (!d || !d.recorded) return <span key={iso} className={styles.column} data-none role="img" tabIndex={0} data-tip={`${name}: no class marked`} aria-label={`${name}: no class marked`}>
          <span className={styles.day} aria-hidden="true">{label(iso, { day: "numeric" })}</span></span>;
        const value = pct(d.present, d.recorded), low = value < target;
        const tip = `${name}: ${fmt(value)} present (${d.present} of ${d.recorded} marks)${low ? `, below ${target}%` : ""}`;
        return <span key={iso} className={styles.column} data-low={low || undefined} role="img" tabIndex={0} data-tip={tip} aria-label={tip}>
          <span className={styles.bar} style={{ height: `${Math.max(value, 2)}%` }} />
          <span className={styles.day} aria-hidden="true">{label(iso, { day: "numeric" })}</span>
        </span>;
      })}
    </div>
    <p className={styles.legend}>{label(span[0], { day: "numeric", month: "short" })} to {label(span.at(-1)!, { day: "numeric", month: "short" })}
      {" · "}{fmt(pct(present, recorded))} present over {counted.length} {counted.length === 1 ? "day" : "days"} with marked classes
      {" · "}latest {label(last.day, { day: "numeric", month: "short" })}: {fmt(pct(last.present, last.recorded))}</p>
  </figure>;
}

export type Band = { label: string; count: number; tone: "ok" | "warn" | "low" };

/** One bar split into bands (students by attendance): counts in words beside the colours. */
export function BandBar({ bands, title, unit }: { bands: readonly Band[]; title: string; unit: string }) {
  const total = bands.reduce((n, b) => n + b.count, 0);
  if (!total) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.band} role="img" aria-label={`${title}: ${bands.map(b => `${b.count} ${b.label}`).join(", ")}, ${total} ${unit} in all`}>
      {bands.filter(b => b.count > 0).map(b => <span key={b.label} data-tone={b.tone} style={{ width: `${100 * b.count / total}%` }}
        title={`${b.label}: ${b.count} of ${total} ${unit}`} />)}
    </div>
    <p className={styles.bandKey}>{bands.map(b => <span key={b.label} data-tone={b.tone}><b>{b.count}</b> {b.label}</span>)}</p>
  </figure>;
}

/** Simple count bars (how many students in each class, how many files per subject). */
export function CountBars({ rows, title, unit }: { rows: readonly { key: string; label: string; count: number }[]; title: string; unit: string }) {
  const shown = rows.filter(r => r.count > 0);
  if (!shown.length) return null;
  const max = Math.max(...shown.map(r => r.count));
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.bars}>{shown.map(r => {
      const tip = `${r.label}: ${r.count} ${r.count === 1 ? unit.replace(/s$/, "") : unit}`;
      return <li key={r.key} className={styles.barRow} tabIndex={0} data-tip={tip} aria-label={tip}>
        <span className={styles.barLabel}>{r.label}</span>
        <span className={styles.track} aria-hidden="true"><span className={styles.fill} style={{ width: `${Math.max(100 * r.count / max, 1.5)}%` }} /></span>
        <span className={styles.value}>{r.count}</span>
      </li>;
    })}</ul>
  </figure>;
}

/** Bands from per-student totals: at or above the minimum, within ten points below it (can still be condoned), further below. */
export function attendanceBands(students: readonly { present: number; recorded: number }[], target: number): Band[] {
  const floor = Math.max(0, target - 10);
  const counted = students.filter(s => s.recorded > 0).map(s => pct(s.present, s.recorded));
  return [
    { label: `at ${target}% or above`, count: counted.filter(v => v >= target).length, tone: "ok" },
    { label: `between ${floor}% and ${target}%`, count: counted.filter(v => v < target && v >= floor).length, tone: "warn" },
    { label: `below ${floor}%`, count: counted.filter(v => v < floor).length, tone: "low" },
  ];
}
