import type { CSSProperties } from "react";
import { subjectHue } from "../../lib/areas";
import type { DayLine as Line } from "../../lib/home-day";
import type { HomeFigure } from "../../lib/home-view";
import { ShortName } from "../experience/short-name";
import styles from "./day-line.module.css";

/** Today's classes side by side, each with its name and its time, as wide as it is long, in its subject's own colour (the colour it has in the timetable): what
 * is over steps back, the class of this moment is filled. A phone has no room for all of them: it lists the next two that the card above does not say (`said`).
 * In the row, morning and afternoon are said where they begin. */
export function DayLine({ line: { label, blocks }, said }: { line: Line; said?: string }) {
  const ahead = blocks.filter(b => b.state !== "over"), phone = ahead.slice(ahead[0]?.course === said ? 1 : 0).slice(0, 2);
  if (blocks.length < 2 && blocks[0]?.course === said) return null;
  return <div className={styles.day} data-said={!phone.length || undefined}>
    <p className={styles.label} id="home-day">{label}</p>
    <ol className={styles.track} aria-labelledby="home-day" style={{ "--n": blocks.length } as CSSProperties}>{blocks.map((b, n) => { const words = phone.includes(b) ? undefined : "laptop", [clock, half] = b.at.split(" ");
      return <li key={b.id} className={styles.class} data-hue={subjectHue(b.course)} data-state={b.state} data-phone={!words || undefined} aria-current={b.state === "now" ? "time" : undefined} style={{ "--long": b.minutes } as CSSProperties}>
        <span className={styles.name} data-words={words}><ShortName short={b.short} full={b.course} /></span> <span className={styles.at} data-words={words}>{b.state === "now" ? "Now" : <>{clock}<span data-words={blocks[n - 1]?.at.endsWith(half) ? "phone" : undefined}> {half}</span></>}</span>
        {b.section && <> <span className={styles.section} data-words={words}>{b.section}</span></>}</li>; })}</ol>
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
