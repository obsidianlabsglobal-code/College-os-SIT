import Link from "next/link";
import { isBelow, mentorInsights } from "../../lib/attendance-insights";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { Sparkline } from "../experience/sparkline";
import { Flag, percent, WeekTrend } from "./parts";
import styles from "./insights.module.css";

/** Class mentor: each mentee's attendance per subject with a small weekly trend, shortages first. Hidden for non-mentors. */
export async function MentorAttendance({ current }: { current: Scope }) {
  const mentees = await mentorInsights(current);
  if (!mentees.length) return null;
  const query = workspaceQuery(current);
  const short = mentees.filter(m => m.below > 0).length;
  return <section className="panel stack" aria-labelledby="mentee-attendance-title" id="mentee-attendance">
    <h2 id="mentee-attendance-title">Mentee attendance</h2>
    <p className="meta">Students in the sections you mentor, from recorded classes. {short ? `${short} of ${mentees.length} ${short === 1 ? "is" : "are"} below the minimum in at least one subject.` : `None of your ${mentees.length} mentees is below the minimum.`}</p>
    <ul className={styles.people} aria-label="Mentees">{mentees.map(m => <li key={m.student}>
      <div className={styles.row}><h3><Link className="table-action" href={`/mentoring/record/${m.student}?${query}`} aria-label={`${m.name}, open the record`}>{m.name}</Link></h3><span className={styles.flag} data-below={m.below > 0 || undefined}>{m.below ? `${m.below} below minimum` : "No shortage"}</span></div>
      <p className={styles.meta}>{m.section}</p>
      <WeekTrend weeks={m.trend} label={`${m.name} weekly attendance`} />
      <ul className={styles.chips} aria-label={`${m.name} by subject`}>{m.subjects.map(s => {
        const points = s.trend.filter(w => w.recorded > 0);
        return <li key={s.offering}><span>{s.course}</span>
          {points.length > 1 ? <Sparkline values={points.map(w => w.present / w.recorded)} label={`${s.course} weekly: ${points.map(w => percent(w.present, w.recorded)).join(", ")}`} /> : <span aria-hidden="true" />}
          <span>{percent(s.present, s.recorded)} {isBelow(s.present, s.recorded, s.target) ? <Flag present={s.present} recorded={s.recorded} target={s.target} /> : null}</span></li>;
      })}</ul>
    </li>)}</ul>
  </section>;
}
