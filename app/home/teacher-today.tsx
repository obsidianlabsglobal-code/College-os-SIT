import { offerings } from "../../lib/assignments";
import { teacherWeek } from "../../lib/home-staff";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { recordHeldClassAction } from "../actions/onboarding";
import { formatDate, href } from "../faculty/format";
import { ActionForm } from "../forms";
import styles from "./home.module.css";

/** A teacher's attendance, on their home: every class of the last seven days still without it, and the form for a class that was not on the
 * timetable. /attendance and the menu's Take attendance button land here. */
export async function TeacherToday({ current, timezone }: { current: Scope; timezone: string }) {
  const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone }), now = new Date(), today = day.format(now), query = workspaceQuery(current);
  const [week, courses] = await Promise.all([teacherWeek(current, today), offerings(current)]);
  const waiting = week.filter(c => c.state === "published"), teaching = courses.filter(c => !c.retired);  // retired subjects keep their records but take no new attendance
  // Default times for a class just held: the hour ending at the last five minute mark, in the college's time zone.
  const mark = now.getTime() - now.getTime() % 300_000;
  const clock = (minutes: number) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(new Date(mark + minutes * 60_000));
  return <section className={styles.block} id="attendance-workbench" tabIndex={-1} aria-labelledby="attendance-work-title">
    <h2 id="attendance-work-title">Take attendance</h2>
    {waiting.length > 0 && <ul className={styles.rows}>{waiting.map(c => <li key={c.id}>
      <div><h3>{c.course} · {c.section}</h3><p className="meta">{formatDate(c.start, timezone)} · {c.room}</p></div>
      <a className="button secondary" href={`${href("/timetable", query, { day: day.format(c.start), view: "day", session: c.id })}#class-details`}
        aria-label={`Open roll sheet for ${c.course}, ${c.section}, ${formatDate(c.start, timezone)}`}>Open roll sheet</a>
    </li>)}</ul>}
    {teaching.length > 0 ? <details className={styles.held}>
      <summary>Class not listed? Record attendance for a class you held</summary>
      <ActionForm action={recordHeldClassAction} context={current} label="Open roll sheet">
        <label>Subject<select name="offering" required defaultValue={teaching.length === 1 ? teaching[0].id : ""}>
          <option value="" disabled>Choose the subject you taught</option>{teaching.map(c => <option key={c.id} value={c.id}>{c.course} · {c.section}</option>)}</select></label>
        <label>Date<input type="date" name="date" required defaultValue={today} max={today} /></label>
        <label>Started at<input type="time" name="start" required defaultValue={clock(-60)} /></label>
        <label>Ended at<input type="time" name="end" required defaultValue={clock(0)} /></label>
      </ActionForm>
    </details> : <p className="empty-state">No subjects are assigned to you yet. Your department head or the college office adds you on Class subjects.</p>}
  </section>;
}
