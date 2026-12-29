import type { CSSProperties } from "react";
import { subjectHue } from "../../lib/areas";
import type { DayLine as Line } from "../../lib/home-day";
import type { HomeFigure } from "../../lib/home-view";
import styles from "./day-line.module.css";

/** The college day as a strip with its hours: each class stands at its time, as wide as it is long, in its subject's own colour (the colour it has in
 * the timetable). The present moment is a mark above the strip, never over a name; it moves on with the clock, in CSS, so the page needs no script
 * for it. A laptop writes the subject on it where there is room. A phone shows the strip only when there are two classes or more: one class is said above. */
export function DayLine({ line }: { line: Line }) {
  return <div className={styles.day} data-one={line.blocks.length < 2 || undefined}>
    <p className={styles.label} id="home-day">{line.label}</p>
    <div className={styles.strip}>
      {line.now && <span className={styles.now} aria-hidden="true" style={{ "--at": `${line.now.at}%`, "--left": `${line.now.left}s` } as CSSProperties} />}
      <ol className={styles.track} aria-labelledby="home-day">{line.blocks.map(b =>
        <li key={b.id} className={styles.class} data-hue={subjectHue(b.course)} data-state={b.state} aria-current={b.state === "now" ? "time" : undefined} style={{ left: `${b.from}%`, width: `${b.wide}%` }}>
          <span className={styles.name} data-words="laptop">{b.course}</span> <span className={styles.at} data-words="laptop">{b.at}{b.section && ` · ${b.section}`}</span></li>)}</ol>
    </div>
    <p className={styles.hours} aria-hidden="true">{line.hours.map((h, n) => <span key={h.at} data-edge={h.at === 0 ? "start" : h.at === 100 ? "end" : undefined} data-words={n && n < line.hours.length - 1 ? "laptop" : undefined} style={{ left: `${h.at}%` }}>{h.label}</span>)}</p>
  </div>;
}

/** The day in parts that add up to it, for those who look after many classes or buses, and for a driver's own trips: the same on a phone and a laptop. */
export function DayFigures({ figures, title }: { figures: readonly HomeFigure[]; title?: string }) {
  const shown = figures.filter(f => f.value > 0);
  return <div className={styles.figures}>
    {title && <p className={styles.label}>{title}</p>}
    <div className={styles.bar} aria-hidden="true">{shown.map(f => <span key={f.label} data-tone={f.tone} style={{ flexGrow: f.value }} />)}</div>
    <dl>{figures.map(f => <div key={f.label} data-tone={f.tone} data-none={f.value ? undefined : ""}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>
  </div>;
}
