import { Fragment } from "react";
import { railPosition, railSummary, twelveHour, twelveHourAt, type RailStop } from "../../lib/transport/bus-list-sheet";
import styles from "./bus-rail.module.css";

/**
 * Train-style stop rail ("Where is my Train"): one vertical line of stops in order, each with its planned time and, when a
 * live trip feeds it, the expected time. Passed stops are dimmed, the rider's own stop is highlighted, and the bus sits
 * between the last passed stop and the next. Plain props, so the rider, parent and office views share it.
 */
export function BusRail({ stops, mine = null, live = false, counts = false, label }: {
  stops: RailStop[]; mine?: string | null; live?: boolean; counts?: boolean; label: string;
}) {
  if (!stops.length) return <p className="empty-state">No pickup points are listed for this bus yet.</p>;
  const at = live ? railPosition(stops) : null;
  const bus = <li className={styles.bus}><span className={styles.track} aria-hidden="true"><span className={styles.busMark}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 17V7a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v10H5zm0-5h14M8 17v3m8-3v3" /></svg></span></span>
    <span className={styles.busText}>Bus is here</span></li>;
  return <div className={styles.wrap}>
    <p className={styles.summary}>{railSummary(stops, live)}</p>
    <ol className={styles.rail} aria-label={label}>
      {at === -1 && bus}
      {stops.map((s, i) => {
        const own = s.id === mine;
        return <Fragment key={s.id}><li className={[styles.stop, s.passed ? styles.passed : "", own ? styles.mine : ""].join(" ")}>
          <span className={styles.track} aria-hidden="true"><span className={styles.dot} /></span>
          <div className={styles.body}>
            <p className={styles.name}><strong>{s.label}</strong>{own && <span className={styles.badge}>You board here</span>}</p>
            <p className={styles.times}>
              {s.planned === null ? "No time listed" : <>Planned {twelveHour(s.planned)}</>}
              {s.expected && !s.passed && <> · <span className={styles.expected}>Expected {twelveHourAt(s.expected)}</span></>}
              {s.passed && " · Passed"}
            </p>
            {counts && s.riders != null && <p className={styles.count}>{s.riders} {s.riders === 1 ? "rider" : "riders"}</p>}
          </div>
        </li>{at === i && i < stops.length - 1 && bus}</Fragment>;
      })}
    </ol>
  </div>;
}
