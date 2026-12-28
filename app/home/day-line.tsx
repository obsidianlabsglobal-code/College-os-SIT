import type { CSSProperties } from "react";
import type { DayLine as Line } from "../../lib/home-day";
import type { HomeFigure } from "../../lib/home-view";
import { familyFor } from "../experience/marks-kit";
import styles from "./day-line.module.css";

/** Where the day stands: it moves on by itself with the clock, in CSS, so the page needs no script for it. Still for reduced motion. */
const Marker = ({ gone, left }: { gone: number; left: number }) =>
  <span className={styles.now} aria-hidden="true" data-moves={left > 0 || undefined} style={{ "--gone": `${gone * 100}%`, "--left": `${left}s` } as CSSProperties} />;

/** The day's classes side by side, each as wide as it is long and in its subject's own colour (the colour it has on the marks page), with the
 * present moment on it. A phone shows the bare line; a laptop writes the subject and its time on it. */
export function DayLine({ line }: { line: Line }) {
  return <div className={styles.day}>
    <p className={styles.label} id="home-day" data-words="laptop">{line.label}</p>
    <ol className={styles.parts} aria-labelledby="home-day">{line.parts.map((p, i) => p.id
      ? <li key={p.id} className={styles.class} data-family={familyFor(p.course)} data-state={p.state} aria-current={p.state === "now" ? "time" : undefined} style={{ flexGrow: p.minutes }}>
        <span className={styles.name} data-words="laptop">{p.course}</span> <span className={styles.at} data-words="laptop">{p.at}{p.section && ` · ${p.section}`}</span>{p.now && <Marker {...p.now} />}</li>
      : <li key={i} className={styles.free} aria-hidden="true" style={{ flexGrow: p.minutes }}>{p.now && <Marker {...p.now} />}</li>)}</ol>
  </div>;
}

/** The day in parts that add up to it, for those who look after many classes or buses. Shown on laptops; a phone has the sentence. */
export function DayFigures({ figures }: { figures: readonly HomeFigure[] }) {
  const shown = figures.filter(f => f.value > 0);
  if (!shown.length) return null;
  return <div className={styles.figures}>
    <div className={styles.bar} aria-hidden="true">{shown.map(f => <span key={f.label} data-tone={f.tone} style={{ flexGrow: f.value }} />)}</div>
    <dl>{shown.map(f => <div key={f.label} data-tone={f.tone} style={{ flexGrow: f.value }}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>
  </div>;
}
