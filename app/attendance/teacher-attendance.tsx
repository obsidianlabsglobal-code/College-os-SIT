import { teacherInsights } from "../../lib/attendance-insights";
import type { Scope } from "../../lib/scope";
import { viewerLocale } from "../../lib/locale-format";
import { Flag, percent } from "./parts";
import styles from "./insights.module.css";

const symbol = { present: ["✓", "Present"], absent: ["✗", "Absent"], none: ["–", "No mark"] } as const;

/** Teacher Today: each class's last ten recorded classes as a students-by-dates table, and who is below the minimum. */
export async function TeacherAttendance({ current, timezone }: { current: Scope; timezone: string }) {
  const classes = await teacherInsights(current);
  const date = new Intl.DateTimeFormat(viewerLocale(), { day: "numeric", month: "short", timeZone: timezone });
  return <section className="panel" aria-labelledby="class-attendance-title" id="class-attendance">
    <h2 id="class-attendance-title">Class attendance</h2>
    <p className="meta">From recorded classes in the courses you teach. Each class is measured against the college minimum unless it has its own target.</p>
    {classes.length ? classes.map((c, n) => <details key={c.offering} open={n === 0} className={styles.weeks}>
      <summary><strong>{c.label}</strong> · {c.atRisk.length ? `${c.atRisk.length} below ${c.target}%` : `no one below ${c.target}%`}</summary>
      <div className={styles.stack}>
        <h3>Below {c.target}%</h3>
        {c.atRisk.length ? <ul className={styles.people} aria-label={`Students below ${c.target}% in ${c.label}`}>
          {c.atRisk.map(s => <li key={s.student}><strong>{s.name}</strong>
            <span className={styles.meta}>{s.present} of {s.recorded} · {percent(s.present, s.recorded)} · {s.needed === null ? `${c.target}% can no longer be reached` : `needs the next ${s.needed} class${s.needed === 1 ? "" : "es"}`}</span></li>)}
        </ul> : <p className={styles.meta}>No student in this class is below {c.target}%.</p>}
        <h3>Last {c.sessions.length} recorded {c.sessions.length === 1 ? "class" : "classes"}</h3>
        <div className={styles.heat} role="region" aria-label={`Attendance marks for ${c.label}`} tabIndex={0}>
          <table>
            <caption className="sr-only">Students by class date. ✓ present, ✗ absent, – no mark.</caption>
            <thead><tr><th scope="col">Student</th>{c.sessions.map(s => <th key={s.id} scope="col">{date.format(s.held_at)}</th>)}<th scope="col">Overall</th></tr></thead>
            <tbody>{c.students.map(s => <tr key={s.student}><th scope="row">{s.name}</th>
              {c.sessions.map(session => { const mark = (c.marks[s.student]?.[session.id] ?? "none") as keyof typeof symbol;
                return <td key={session.id}><span className={styles.cell} data-mark={mark} aria-hidden="true">{symbol[mark][0]}</span><span className="sr-only">{symbol[mark][1]}</span></td>; })}
              <td>{percent(s.present, s.recorded)} <Flag present={s.present} recorded={s.recorded} target={s.target} /></td></tr>)}</tbody>
          </table>
        </div>
      </div>
    </details>) : <p className="empty-state">No attendance has been recorded in the classes you teach yet.</p>}
  </section>;
}
