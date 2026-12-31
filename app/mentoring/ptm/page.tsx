import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { DoneNotice } from "../../done-notice";
import { PageHeader } from "../../page-header";
import { studentCareAction } from "../../actions/student-care";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { meetingSections, outcomeLabels, parentMeetings, type MeetingStudent, type ParentMeeting } from "../../../lib/parent-teacher";
import { localeDateFormat } from "../../../lib/locale-format";
import type { Scope } from "../../../lib/scope";
import styles from "../care.module.css";

function OutcomeForm({ current, meeting, student }: { current: Scope; meeting: ParentMeeting; student: MeetingStudent }) {
  return <ActionForm action={studentCareAction} context={current} operation="ptm-outcome" label="Save" secondary>
    <input type="hidden" name="meeting" value={meeting.id} /><input type="hidden" name="student" value={student.id} />
    <label>Outcome for {student.name}<select name="status" required defaultValue={student.status ?? (meeting.upcoming ? "rescheduled" : "attended")}>
      {Object.entries(outcomeLabels).filter(([key]) => !meeting.upcoming || key === "rescheduled").map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>Note (optional)<input name="note" maxLength={500} defaultValue={student.note ?? ""} /></label>
  </ActionForm>;
}

const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" });
const localTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function ChangeMeeting({ current, meeting, today }: { current: Scope; meeting: ParentMeeting; today: string }) {
  return <details className="stack"><summary className="touch">Change or cancel</summary>
    <ActionForm action={studentCareAction} context={current} operation="ptm-edit" label="Save changes" secondary>
      <input type="hidden" name="meeting" value={meeting.id} />
      <label>Date<input type="date" name="date" required min={today} defaultValue={localDate.format(meeting.starts_at)} /></label>
      <label>Time<input type="time" name="time" required defaultValue={localTime.format(meeting.starts_at)} /></label>
      <label>Place<input name="place" required maxLength={160} defaultValue={meeting.place} /></label>
      <label>Agenda<textarea name="agenda" required maxLength={1000} defaultValue={meeting.agenda} /></label>
    </ActionForm>
    <ActionForm action={studentCareAction} context={current} operation="ptm-cancel" label="Cancel meeting" secondary>
      <input type="hidden" name="meeting" value={meeting.id} />
      <label>Reason for cancelling (students see this)<input name="reason" required maxLength={500} /></label>
    </ActionForm>
  </details>;
}

export const metadata = { title: "Parent and teacher meetings" };

export default async function ParentTeacherMeetings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["faculty", "hod", "student"].includes(current.role)) notFound();
  const [meetings, sections] = await Promise.all([parentMeetings(current), meetingSections(current)]);
  const query = workspaceQuery(current);
  const when = localeDateFormat({ weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());
  const student = current.role === "student";
  // The class mentor has the one-page record at hand while the parent sits there.
  const record = (s: MeetingStudent) => current.role === "faculty" && <Link className="table-action" href={`/mentoring/record/${s.id}?${query}`} aria-label={`Open the record of ${s.name}`}>Open the record</Link>;
  return <Chrome user={user} current={current} section="/mentoring">
    <PageHeader title="Parent–teacher meetings" parent={current.role === "hod" ? { href: `/?${query}`, label: "Today" } : { href: `/mentoring?${query}`, label: "Mentoring" }}
      context={student ? "Meetings your department has arranged with parents for your section. Please let your parents know the date, time and place."
        : "Schedule a meeting with parents for a section, then record who attended. Students in the section see upcoming meetings on Today."} />
    <DoneNotice done={params.done} messages={{ cancelled: "Meeting cancelled. Students in the section see it as cancelled with your reason." }} />
    {!student && sections.length > 0 && <section className="panel stack" aria-labelledby="ptm-schedule">
      <h2 id="ptm-schedule">Schedule a meeting</h2>
      <ActionForm action={studentCareAction} context={current} operation="ptm-schedule" label="Schedule meeting">
        <label>Section<select name="section" required defaultValue={sections.length === 1 ? sections[0].id : ""}>
          {sections.length > 1 && <option value="" disabled>Choose a section</option>}
          {sections.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Date<input type="date" name="date" required min={today} /></label>
        <label>Time<input type="time" name="time" required /></label>
        <label>Place<input name="place" required maxLength={160} placeholder="e.g. Seminar hall, EEE block" /></label>
        <label>Agenda<textarea name="agenda" required maxLength={1000} /></label>
      </ActionForm>
    </section>}
    {!student && !sections.length && <p className="panel">You can schedule meetings for a section you are class mentor of, or as HOD for sections your department teaches.
      None is set up for you yet. <Link href={`/mentoring/diary?${query}`}>Proctor diary</Link></p>}
    <section className="panel stack" aria-labelledby="ptm-list">
      <h2 id="ptm-list">{student ? "Upcoming meetings" : "Meetings"}</h2>
      {meetings.length ? <ul className="items">{meetings.map(m => <li key={m.id} className="stack" aria-label={`${m.section}, ${when.format(m.starts_at)}`}>
        <div className="row spread"><strong>{when.format(m.starts_at)}</strong><span className="tag">{m.section}</span></div>
        {m.cancelled ? <p><span className="tag">Cancelled</span> {m.cancel_reason}</p> : m.changed && <p><span className="tag">Time changed</span> These are the new details.</p>}
        <p>{m.place}</p>
        <p className={styles.wrap}>{m.agenda}</p>
        <p className="meta">Arranged by {m.scheduler}{!student && !m.upcoming && !m.cancelled ? " · held" : ""}</p>
        {!student && m.upcoming && !m.cancelled && <ChangeMeeting current={current} meeting={m} today={today} />}
        {!student && !m.cancelled && <details className="stack"><summary className="touch">{m.upcoming ? "Students and reschedules" : "Record attendance"} ({m.students.filter(s => s.status).length} of {m.students.length} recorded)</summary>
          {m.upcoming && <p className="meta">Attended and did not attend can be recorded once the meeting has started.</p>}
          {m.students.length ? <>
            <ul className="items only-phone">{m.students.map(s => <li key={s.id} className="stack">
              <div className="row spread"><strong>{s.name}</strong>{record(s)}<span className="tag">{s.status ? outcomeLabels[s.status] : "Not recorded"}</span></div>
              <OutcomeForm current={current} meeting={m} student={s} />
            </li>)}</ul>
            <div className="table-scroll only-laptop"><table>
              <thead><tr><th scope="col">Student</th><th scope="col">Outcome</th><th scope="col">Note</th><th scope="col">Record</th></tr></thead>
              <tbody>{m.students.map(s => <tr key={s.id}>
                <th scope="row">{s.name} {record(s)}</th><td>{s.status ? outcomeLabels[s.status] : "Not recorded"}</td><td className={styles.wrap}>{s.note ?? ""}</td>
                <td><OutcomeForm current={current} meeting={m} student={s} /></td>
              </tr>)}</tbody>
            </table></div>
          </> : <p className="empty-state">No students are on this section’s rolls.</p>}
        </details>}
      </li>)}</ul> : <p className="empty-state">{student ? "No parent–teacher meeting is scheduled for your section." : "No meetings scheduled in the last four months."}</p>}
    </section>
  </Chrome>;
}
