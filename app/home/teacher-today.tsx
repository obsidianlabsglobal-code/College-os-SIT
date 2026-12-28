import { offerings } from "../../lib/assignments";
import type { Scope } from "../../lib/scope";
import { HeldClassForm } from "../attendance/held-class-form";
import styles from "./home.module.css";

/** One closed line on a teacher's home: the form for a class that was not on the timetable. The class going on now is the main card, and
 * earlier ones without attendance are one line under "What needs you" that opens the list of classes that wait. */
export async function TeacherToday({ current, timezone }: { current: Scope; timezone: string }) {
  const teaching = (await offerings(current)).filter(c => !c.retired && c.phase === "current");  // earlier subjects keep their records but take no new attendance
  return <section className={styles.block} id="attendance-workbench" tabIndex={-1} aria-label="Take attendance">
    {teaching.length > 0 ? <details className={styles.held}>
      <summary>Class not listed? Record attendance for a class you held</summary>
      <HeldClassForm current={current} timezone={timezone} now={new Date()} teaching={teaching} />
    </details> : <p className="empty-state">No subjects are assigned to you yet. Your department head or the college office adds you on Class subjects.</p>}
  </section>;
}
