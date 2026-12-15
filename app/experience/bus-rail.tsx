import { Fragment, type ReactNode } from "react";
import { railPosition, railSummary, twelveHour, twelveHourAt, type RailStop } from "../../lib/transport/bus-list-sheet";
import { lateness, minutesLate, pickupLine, todayLabel, updatedLine } from "../../lib/transport/bus-view";
import { RefreshButton, ShareButton } from "./bus-rail-client";
import styles from "./bus-rail.module.css";

const directions = (stop: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${stop}, Mysuru`)}`;

/**
 * The bus journey, train-timetable style: header with the bus and today's date, a column bar, then one vertical line of
 * stops with planned times on the left and live expected times on the right (green on time, amber late, red very late),
 * the bus on the line where it is, the rider's own stop highlighted with directions, and a status bar with refresh.
 * Plain props, so riders, parents and the office share it.
 */
export function BusRail({ stops, mine = null, live = false, counts = false, label, title, plate, updatedAt = null, mapHref = null,
  editHref = null, share = false, owner = "Your", mineExtra = null, evening = false }: {
  stops: RailStop[]; mine?: string | null; live?: boolean; counts?: boolean; label: string; title?: string; plate?: string | null;
  updatedAt?: string | null; mapHref?: string | null; editHref?: string | null; share?: boolean; owner?: string;
  /** Shown under the rider's own stop, such as "save its place" while the stop has none on the map. */
  mineExtra?: ReactNode;
  /** The trip back from college: the rider's line speaks of their drop, with estimated times. */
  evening?: boolean;
}) {
  if (!stops.length) return <p className="empty-state">No pickup points are listed for this bus yet.</p>;
  const at = live ? railPosition(stops) : -1;
  const pickup = pickupLine(stops, mine, live, owner, evening);
  const status = live ? railSummary(stops, true) : `Not started from ${stops[0].label}`;
  const updated = updatedLine(live, updatedAt);
  return <div className={styles.wrap}>
    {title && <div className={styles.head}>
      <p className={styles.title}><strong>{title}</strong>{plate && <span className={styles.plate}>{plate}</span>}</p>
      <div className={styles.chips}>
        <span className={styles.chip}>Today</span>
        <a className={styles.chip} href="#bus-alerts">Alarm</a>
        {share && <ShareButton title={title} className={styles.chip} />}
      </div>
    </div>}
    {pickup && <p className={styles.pickup} data-live={live && !!stops.find(s => s.id === mine)?.expected}>{pickup}</p>}
    <div className={styles.bar}><span>Planned</span><span className={styles.barDay}>{todayLabel()}</span><span>Live</span></div>
    <ol className={styles.rail} aria-label={label}>
      {stops.map((s, i) => {
        const own = s.id === mine, late = minutesLate(s.planned, s.expected);
        const filled = live && i <= at;
        return <Fragment key={s.id}><li className={[styles.stop, s.passed ? styles.passed : "", own ? styles.mine : "", filled ? styles.filled : ""].join(" ")}>
          <span className={styles.planned}>{s.planned === null ? "—" : twelveHour(s.planned)}</span>
          <span className={styles.track} aria-hidden="true"><span className={styles.dot} /></span>
          <div className={styles.body}>
            <p className={styles.name}><strong>{s.label}</strong>
              {editHref && <a className={styles.edit} href={editHref} aria-label={`Edit ${s.label}`}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4"/></svg>
              </a>}
            </p>
            {own && <p className={styles.mineRow}><span className={styles.badge}>{owner === "Your" ? "Your stop" : "Pickup stop"}</span>
              <a className={styles.directions} href={directions(s.label)} target="_blank" rel="noreferrer">Open in Google Maps</a></p>}
            {own && mineExtra}
            {counts && s.riders != null && <p className={styles.count}>{s.riders} {s.riders === 1 ? "rider" : "riders"}</p>}
            {s.passed && <p className={styles.count}>Passed</p>}
          </div>
          <span className={styles.live} data-late={lateness(late)}>{s.expected && !s.passed ? twelveHourAt(s.expected) : ""}</span>
        </li>
        {live && at === i && i < stops.length - 1 && <li className={styles.busRow} aria-label="The bus is here">
          <span /><span className={styles.track} aria-hidden="true"><span className={styles.busMark}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 17V7a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v10H5zm0-5h14M8 17v3m8-3v3" /></svg></span></span><span /><span />
        </li>}</Fragment>;
      })}
    </ol>
    {mapHref && <a className={styles.mapButton} href={mapHref}>View your journey on the map</a>}
    <div className={styles.status}>
      <div className={styles.statusText}><strong>{status}</strong><span>{updated}</span></div>
      <RefreshButton className={styles.refresh} />
    </div>
  </div>;
}
