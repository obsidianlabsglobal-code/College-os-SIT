import { offerings } from "../../lib/assignments";
import { ownClass, teacherWeek } from "../../lib/home-staff";
import { rollSheetHref } from "../../lib/roll-entry";
import type { Scope } from "../../lib/scope";
import { HeldClassForm } from "../attendance/held-class-form";
import { formatDate } from "../faculty/format";
import styles from "./home.module.css";
import { dateFormat } from "../../lib/time-format";

/** A teacher's attendance, on their home: every class of the last seven days still without it, and the form for a class that was not on the
 * timetable. /attendance and the menu's Take attendance button land here. */
export async function TeacherToday({ current, timezone }: { current: Scope; timezone: string }) {
  const day = dateFormat("sv-SE", { dateStyle: "short", timeZone: timezone }), now = new Date(), today = day.format(now);
  const [week, courses] = await Promise.all([teacherWeek(current, today), offerings(current)]);
  const waiting = week.filter(c => c.state === "published" && ownClass(current, c));
  const teaching = courses.filter(c => !c.retired && c.phase === "current");  // retired and earlier subjects keep their records but take no new attendance
  return <section className={styles.block} id="attendance-workbench" tabIndex={-1} aria-labelledby="attendance-work-title">
    <h2 id="attendance-work-title">Take attendance</h2>
    {waiting.length > 0 && <ul className={styles.rows}>{waiting.map(c => <li key={c.id}>
      <div><h3>{c.course} · {c.section}</h3><p className="meta">{formatDate(c.start, timezone)} · {c.room}</p></div>
      <a className="button secondary" href={rollSheetHref(current, c.id)}
        aria-label={`Open roll sheet for ${c.course}, ${c.section}, ${formatDate(c.start, timezone)}`}>Open roll sheet</a>
    </li>)}</ul>}
    {teaching.length > 0 ? <details className={styles.held}>
      <summary>Class not listed? Record attendance for a class you held</summary>
      <HeldClassForm current={current} timezone={timezone} now={now} teaching={teaching} />
    </details> : <p className="empty-state">No subjects are assigned to you yet. Your department head or the college office adds you on Class subjects.</p>}
  </section>;
}
