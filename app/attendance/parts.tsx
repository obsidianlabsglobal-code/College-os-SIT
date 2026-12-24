import { Sparkline } from "../experience/sparkline";
import { attendancePercentage } from "../../lib/attendance-math";
import { isBelow } from "../../lib/attendance-insights";
import styles from "./insights.module.css";

type Week = { week: string; present: number; recorded: number };
export const percent = (present: number, recorded: number) => recorded ? `${attendancePercentage(present, recorded)}%` : "—";
const weekLabel = (week: string) => new Date(`${week}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** Weekly attendance as a sparkline with the same figures as text and a week-by-week list. */
export function WeekTrend({ weeks, label }: { weeks: readonly Week[]; label: string }) {
  const counted = weeks.filter(w => w.recorded > 0);
  if (!counted.length) return <p className={styles.meta}>No weekly trend yet.</p>;
  const text = counted.map(w => `week of ${weekLabel(w.week)} ${percent(w.present, w.recorded)}`).join(", ");
  return <div className={styles.trend}>
    <Sparkline values={counted.map(w => w.present / w.recorded)} label={`${label}: ${text}`} />
    <p>{counted.length === 1 ? `Only one week recorded so far: ${percent(counted[0].present, counted[0].recorded)}.`
      : `This week ${percent(counted.at(-1)!.present, counted.at(-1)!.recorded)} · ${counted.length} weeks recorded`}</p>
    <details className={styles.weeks}><summary>Week by week</summary>
      <ul>{counted.map(w => <li key={w.week}>Week of {weekLabel(w.week)}: {w.present} of {w.recorded} · {percent(w.present, w.recorded)}</li>)}</ul>
    </details>
  </div>;
}

/** A text flag beside every figure: never colour alone. */
export function Flag({ present, recorded, target }: { present: number; recorded: number; target: number }) {
  const below = isBelow(present, recorded, target);
  return <span className={styles.flag} data-below={below || undefined}>{below ? `Below ${target}%` : `At or above ${target}%`}</span>;
}
