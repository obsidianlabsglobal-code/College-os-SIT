import { notFound } from "next/navigation";
import { Chrome } from "../../../chrome";
import { PageHeader } from "../../../page-header";
import { recordOpened } from "../../../../lib/record-access";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { parentContacts, proctorRecord } from "../../../../lib/proctor-diary";
import { viewerLocale } from "../../../../lib/locale-format";
import { PrintButton } from "../../print-button";
import { attendanceShare } from "../../../../lib/attendance-math";
import { snapshotText } from "../snapshot";
import styles from "../../care.module.css";
import { ActionPlan } from "../../../experience/teaching-charts";

export const metadata = { title: "Proctor record" };

/** The printable proctor record for one mentor–student pairing: the mentor's own mentee, or a student in the HOD's department. */
export default async function ProctorRecordPage({ params, searchParams }: { params: Promise<{ assignment: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ assignment }, query, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(query.institution, query.role);
  const record = await proctorRecord(current, assignment);
  await recordOpened(current, "mentoring", [record?.student_id]);
  if (!record) notFound();
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const date = (iso: string) => day.format(new Date(`${iso}T00:00:00+05:30`));
  return <Chrome user={user} current={current} section="/mentoring">
    <div className={`${styles.printPage} stack`}>
      <PageHeader title={`Proctor record: ${record.student}`} parent={{ href: `/mentoring/diary?${workspaceQuery(current)}`, label: current.role === "hod" ? "Proctor records" : "Proctor diary" }}
        context={`Mentor ${record.mentor} · since ${day.format(record.started_at)}${record.ended_at ? ` until ${day.format(record.ended_at)}` : ""}`} />
      <section className="panel stack" aria-labelledby="record-student">
        <h2 id="record-student">Student</h2>
        <ul className={styles.facts}>
          <li>{record.student}</li>{record.usn && <li>USN {record.usn}</li>}{record.semester && <li>Semester {record.semester}</li>}
        </ul>
        <div className={styles.noPrint}><PrintButton /></div>
        <p className={`meta ${styles.printOnly}`}>Printed {day.format(new Date())}. Attendance and marks are as they stood on each meeting date.</p>
      </section>
      <section className="panel stack" aria-labelledby="record-summaries">
        <h2 id="record-summaries">Semester summaries</h2>
        {record.summaries.length ? <ul className="items">{record.summaries.map(s => <li key={s.semester}>
          <strong>Semester {s.semester}</strong><p className={styles.wrap}>{s.summary}</p></li>)}</ul>
          : <p className="empty-state">No semester summary written yet.</p>}
      </section>
      {record.meetings.length > 0 && <section className="panel stack" aria-labelledby="record-plan">
        {/* Bible p17 action plan: the agreed actions in date order, with attendance as it stood at each meeting. */}
        <h2 id="record-plan">Action plan</h2>
        <p className="meta">What you and the student agreed at each meeting, oldest first. Follow up on the latest one at the next meeting.</p>
        <ActionPlan steps={[...record.meetings].reverse().map(m => ({ id: m.id, date: date(m.met_on), action: m.agreed_action,
          attendance: attendanceShare(m.attendance_present, m.attendance_recorded), below: m.attendance_below }))} />
      </section>}
      <section className="panel stack" aria-labelledby="record-meetings">
        <h2 id="record-meetings">Meetings ({record.meetings.length})</h2>
        {record.meetings.length ? <>
          <ul className="items only-phone">{record.meetings.map(m => <li key={m.id} className="stack">
            <div className="row spread"><strong>{date(m.met_on)}</strong><span className="tag">{parentContacts[m.parent_contact]}</span></div>
            <p className={styles.wrap}>{m.topic}</p><p className={styles.wrap}><strong>Agreed:</strong> {m.agreed_action}</p>
            <p className="meta">{snapshotText(m).join(" · ")}</p>
          </li>)}</ul>
          <div className="table-scroll only-laptop"><table>
            <thead><tr><th scope="col">Date</th><th scope="col">Discussed</th><th scope="col">Agreed action</th><th scope="col">Parent contact</th><th scope="col">Standing that day</th></tr></thead>
            <tbody>{record.meetings.map(m => <tr key={m.id}>
              <th scope="row">{date(m.met_on)}</th><td className={styles.wrap}>{m.topic}</td><td className={styles.wrap}>{m.agreed_action}</td>
              <td>{parentContacts[m.parent_contact]}</td><td>{snapshotText(m).join("; ")}</td>
            </tr>)}</tbody>
          </table></div>
        </> : <p className="empty-state">No meetings recorded yet.</p>}
      </section>
    </div>
  </Chrome>;
}
