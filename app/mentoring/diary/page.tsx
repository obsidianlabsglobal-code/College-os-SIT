import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import { studentCareAction } from "../../actions/student-care";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { parentContacts, proctorRecords } from "../../../lib/proctor-diary";
import { snapshotText } from "./snapshot";
import { recordOpened } from "../../../lib/record-access";
import { viewerLocale } from "../../../lib/locale-format";
import styles from "../care.module.css";

export const metadata = { title: "Proctor records" };

export default async function ProctorDiary({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "faculty" && current.role !== "hod") notFound();
  const records = await proctorRecords(current);
  // A mentor's own list is their own notes; a department head reads somebody else's.
  if (current.role === "hod") await recordOpened(current, "mentoring", records.filter(r => r.meetings.length || r.summaries.length).map(r => r.student_id));
  const query = workspaceQuery(current);
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const date = (iso: string) => day.format(new Date(`${iso}T00:00:00+05:30`));
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());
  const hod = current.role === "hod";
  return <Chrome user={user} current={current} section="/mentoring">
    <PageHeader title={hod ? "Proctor records" : "Proctor diary"} parent={hod ? { href: `/?${query}`, label: "Today" } : { href: `/mentoring?${query}`, label: "Mentoring" }}
      context={hod ? "Mentors’ meeting diaries and semester summaries for students in your department. Read-only."
        : "A dated record of each meeting with your mentees. Attendance and internal marks are saved as they stand when you save the entry. Students do not see this diary."} />
    <nav className={styles.links} aria-label="Related pages">
      <Link className="button secondary" href={`/mentoring/ptm?${query}`}>Parent–teacher meetings</Link>
      <Link className="button secondary" href={`/cases/anti-ragging?${query}`}>Anti-ragging</Link>
    </nav>
    {hod ? <section className="panel stack" aria-labelledby="dept-summaries">
      <h2 id="dept-summaries">Department proctor summaries</h2>
      {records.length ? <>
        <ul className="items only-phone">{records.map(r => <li key={r.id} className="stack">
          <div className="row spread"><strong>{r.student}</strong>{!r.current && <span className="tag">Earlier mentor</span>}</div>
          <p className="meta">Mentor {r.mentor} · {r.meetings.length} {r.meetings.length === 1 ? "meeting" : "meetings"}{r.meetings[0] ? ` · last ${date(r.meetings[0].met_on)}` : ""}</p>
          {r.summaries[0] ? <p className={styles.wrap}><strong>Semester {r.summaries[0].semester}:</strong> {r.summaries[0].summary}</p> : <p className="meta">No semester summary yet.</p>}
          <Link className="table-action" href={`/mentoring/diary/${r.id}?${query}`}>Open record for {r.student}</Link> <Link className="table-action" href={`/mentoring/record/${r.student_id}?${query}`}>One page about {r.student}</Link>
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table>
          <thead><tr><th scope="col">Student</th><th scope="col">Mentor</th><th scope="col">Meetings</th><th scope="col">Last meeting</th><th scope="col">Latest summary</th><th scope="col"><span className="sr-only">Record</span></th></tr></thead>
          <tbody>{records.map(r => <tr key={r.id}>
            <th scope="row"><Link className="table-action" href={`/mentoring/record/${r.student_id}?${query}`}>{r.student}</Link>{r.usn ? <span className="meta"> · {r.usn}</span> : null}</th>
            <td>{r.mentor}{!r.current && <span className="meta"> (earlier)</span>}</td>
            <td>{r.meetings.length}</td>
            <td>{r.meetings[0] ? date(r.meetings[0].met_on) : "None"}</td>
            <td className={styles.wrap}>{r.summaries[0] ? <><strong>Semester {r.summaries[0].semester}:</strong> {r.summaries[0].summary}</> : "None yet"}</td>
            <td><Link className="table-action" href={`/mentoring/diary/${r.id}?${query}`} aria-label={`Open record for ${r.student}`}>Open record</Link></td>
          </tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No proctor records for students in your department yet. They appear once mentors are assigned and record meetings.</p>}
    </section>
    : records.length ? records.map(r => <section key={r.id} className="panel stack" aria-labelledby={`mentee-${r.id}`}>
      <div className="row spread"><h2 id={`mentee-${r.id}`}>{r.student}</h2>
        <span className="row"><Link className="table-action" href={`/mentoring/record/${r.student_id}?${query}`}>One page</Link>
        <Link className="table-action" href={`/mentoring/diary/${r.id}?${query}`}>Printable record</Link></span></div>
      {r.usn && <p className="meta">USN {r.usn}{r.semester ? ` · Semester ${r.semester}` : ""}</p>}
      <details className="stack"><summary className="touch">Record a meeting</summary>
        <ActionForm action={studentCareAction} context={current} operation="diary-meeting" label="Save meeting">
          <input type="hidden" name="assignment" value={r.id} />
          <label>Date<input type="date" name="met_on" required max={today} defaultValue={today} /></label>
          <label>What you discussed<input name="topic" required maxLength={300} /></label>
          <label>Action you agreed<textarea name="agreed_action" required maxLength={1000} /></label>
          <label>Parent contacted<select name="parent_contact" defaultValue="none">
            {Object.entries(parentContacts).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <p className="meta">Only whether and how a parent was contacted is saved, never a phone number.</p>
        </ActionForm>
      </details>
      <h3>Meetings</h3>
      {r.meetings.length ? <ul className="items">{r.meetings.map(m => <li key={m.id} className="stack">
        <div className="row spread"><strong>{date(m.met_on)}</strong><span className="tag">{parentContacts[m.parent_contact]}</span></div>
        <p className={styles.wrap}>{m.topic}</p>
        <p className={styles.wrap}><strong>Agreed:</strong> {m.agreed_action}</p>
        <ul className={styles.facts} aria-label="Standing when recorded">{snapshotText(m).map(t => <li key={t}>{t}</li>)}</ul>
      </li>)}</ul> : <p className="empty-state">No meetings recorded yet.</p>}
      <h3>Semester summary</h3>
      {r.summaries.length > 0 && <ul className="items">{r.summaries.map(s => <li key={s.semester}><strong>Semester {s.semester}</strong><p className={styles.wrap}>{s.summary}</p></li>)}</ul>}
      <details className="stack"><summary className="touch">{r.summaries.length ? "Write or revise a semester summary" : "Write the semester summary"}</summary>
        <ActionForm action={studentCareAction} context={current} operation="diary-summary" label="Save summary">
          <input type="hidden" name="assignment" value={r.id} />
          <label>Semester<input type="number" name="semester" min={1} max={10} required defaultValue={r.semester ?? undefined} /></label>
          <label>Summary<textarea name="summary" required maxLength={2000} /></label>
          <p className="meta">Your HOD can read semester summaries for students in the department.</p>
        </ActionForm>
      </details>
    </section>)
    : <p className="panel empty-state">No students are assigned to you as mentees yet. The college office assigns them; they appear here once assigned.</p>}
  </Chrome>;
}
