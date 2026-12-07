import { isBelow, standingAdvice, studentInsights } from "../../lib/attendance-insights";
import Link from "next/link";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { ProgressRing } from "../experience/progress-ring";
import { Flag, WeekTrend } from "./parts";
import styles from "./insights.module.css";

/** Student Today: overall attendance, weekly trend and each subject against its minimum, with what to do next. */
export async function StudentAttendance({ current }: { current: Scope }) {
  const data = await studentInsights(current);
  if (!data) return null;
  const present = data.subjects.reduce((n, s) => n + s.present, 0), recorded = data.subjects.reduce((n, s) => n + s.recorded, 0);
  const below = data.subjects.filter(s => isBelow(s.present, s.recorded, s.target));
  if (!data.subjects.length) return <div className={styles.stack}>
    <ProgressRing value={0} total={0} target={data.minimum} label="Recorded attendance" />
    <p className={styles.meta}>No attendance has been recorded for your classes yet. The college minimum is {data.minimum}%.</p>
  </div>;
  return <div className={styles.stack}>
    {below.length > 0 && <div className={styles.warning} role="note">
      <strong>{below.length === 1 ? "One subject needs attention" : `${below.length} subjects need attention`}</strong>
      <p>{below.map(s => s.course).join(", ")} {below.length === 1 ? "is" : "are"} below the minimum. Attending your next classes brings it back up, and your mentor can help.</p>
    </div>}
    <div className={styles.lede}>
      <ProgressRing value={present} total={recorded} target={data.minimum} label="Recorded attendance" size={104} />
      <WeekTrend weeks={data.trend} label="Your weekly attendance" />
    </div>
    <ul className={styles.subjects} aria-label="Attendance by subject">{data.subjects.map(s => <li key={s.offering} className={styles.subject}>
      <ProgressRing value={s.present} total={s.recorded} target={s.target} label={`${s.course} attendance`} size={76} />
      <div>
        <h3>{s.course}</h3>
        <Flag present={s.present} recorded={s.recorded} target={s.target} />
        <p>{standingAdvice(s.present, s.recorded, s.target)}</p>
        {!s.college_minimum && <p>This subject has its own {s.target}% target.</p>}
      </div>
    </li>)}</ul>
    <p><Link href={`/eligibility?${workspaceQuery(current)}`}>Can I sit the semester-end exams? See your exam eligibility</Link></p>
  </div>;
}
