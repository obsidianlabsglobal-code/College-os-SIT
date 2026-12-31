import Link from "next/link";
import { cache } from "react";
import { hodInsights } from "../../lib/attendance-insights";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { localeDateFormat } from "../../lib/locale-format";
import { percent } from "./parts";
import styles from "./insights.module.css";

type Group = { key: string; label: string; students: number; present: number; recorded: number; shortage: number };

/** The same rows as cards on phones and a table on laptops. */
export function GroupTable({ rows, heading, first }: { rows: Group[]; heading: string; first: string }) {
  return <>
    <ul className={styles.cards} aria-label={heading}>{rows.map(r => <li key={r.key}><strong>{r.label}</strong>
      <dl><div><dt>Students</dt><dd>{r.students}</dd></div><div><dt>Average</dt><dd>{percent(r.present, r.recorded)}</dd></div>
        <div><dt>Below minimum</dt><dd>{r.shortage}</dd></div></dl></li>)}</ul>
    <div className={styles.table} role="region" aria-label={heading} tabIndex={0}><table>
      <thead><tr><th scope="col">{first}</th><th scope="col">Students</th><th scope="col">Average attendance</th><th scope="col">Classes recorded</th><th scope="col">Below minimum</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.key}><th scope="row">{r.label}</th><td>{r.students}</td><td>{percent(r.present, r.recorded)}</td><td>{r.recorded}</td><td>{r.shortage}</td></tr>)}</tbody>
    </table></div>
  </>;
}

/** One query per request: Today's "Needs you" strip and the attendance panel share it. */
export const departmentInsights = cache(hodInsights);

/** HOD: attendance in their departments by class and by subject, the named shortage list, and classes held today without marks. */
export async function HodAttendance({ current, timezone }: { current: Scope; timezone: string }) {
  const data = await departmentInsights(current);
  if (!data) return null;
  const query = workspaceQuery(current);
  const time = localeDateFormat({ timeStyle: "short", timeZone: timezone });
  const students = new Set(data.shortage.map(r => r.student)).size;
  const pending = data.unmarked.reduce((n, t) => n + t.classes.length, 0);
  return <section className="panel stack" aria-labelledby="hod-attendance-title" id="department-attendance">
    <h2 id="hod-attendance-title">Department attendance</h2>
    <p className="meta">From recorded classes in your departments. Each subject is measured against the college minimum unless it has its own target.</p>
    <dl className="metrics" aria-label="Attendance summary">
      <div><dt>Students below the minimum in a subject</dt><dd>{students}</dd></div>
      <div><dt>Subject shortages</dt><dd>{data.shortage.length}</dd></div>
      <div><dt>Classes not marked today</dt><dd>{pending}</dd></div>
    </dl>
    <h3>Classes not marked today</h3>
    {data.unmarked.length ? <ul className={styles.people} aria-label="Classes not marked today">{data.unmarked.map(t => <li key={t.teacher}>
      <strong>{t.teacher}</strong>
      <span className={styles.meta}>{t.classes.map(c => `${c.course} · ${c.section} at ${time.format(c.start)}`).join("; ")}</span></li>)}</ul>
      : <p className={styles.meta}>No class held so far today is missing attendance.</p>}
    {data.byClass.length ? <>
      <h3>By class</h3><GroupTable rows={data.byClass} heading="Attendance by class" first="Class" />
      <h3>By subject</h3><GroupTable rows={data.bySubject} heading="Attendance by subject" first="Subject" />
    </> : <p className="empty-state">No attendance has been recorded in your departments yet.</p>}
    <h3>Shortage list</h3>
    {data.shortage.length ? <>
      <ul className={styles.cards} aria-label="Students below the minimum">{data.shortage.map(r => <li key={`${r.student}-${r.offering}`}>
        <strong><Link className="table-action" href={`/mentoring/record/${r.student}?${query}`}>{r.name}</Link></strong><span className={styles.meta}>{r.course} · {r.section} · {r.present} of {r.recorded} · {percent(r.present, r.recorded)} · target {r.target}% · {r.needed === null ? "cannot reach it" : `needs ${r.needed} more`}</span></li>)}</ul>
      <div className={styles.table} role="region" aria-label="Students below the minimum" tabIndex={0}><table>
        <thead><tr><th scope="col">Student</th><th scope="col">Subject</th><th scope="col">Attendance</th><th scope="col">Target</th><th scope="col">Classes needed in a row</th></tr></thead>
        <tbody>{data.shortage.map(r => <tr key={`${r.student}-${r.offering}`}><th scope="row"><Link className="table-action" href={`/mentoring/record/${r.student}?${query}`}>{r.name}</Link></th><td>{r.course} · {r.section}</td>
          <td>{percent(r.present, r.recorded)} ({r.present} of {r.recorded})</td><td>{r.target}%</td><td>{r.needed === null ? "Cannot reach" : r.needed}</td></tr>)}</tbody>
      </table></div>
    </> : <p className={styles.meta}>No student in your departments is below the minimum.</p>}
  </section>;
}
