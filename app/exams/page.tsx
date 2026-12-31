import { subjectHue } from "../../lib/areas";
import Link from "next/link";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { activeFaculty, examIssues, examOptions, examRegistrations, exams, registrationLabels } from "../../lib/exams";
import { attendanceEligibility } from "../../lib/policies";
import { cieCourses, cieKinds } from "../../lib/cie";
import { CieSection } from "./cie";
import { ExamTicket } from "./ticket";
import { SeatNote } from "./seating/seat-note";
import { mySeats } from "../../lib/exam-seating";
import { seeExaminations } from "../../lib/exam-room";
import { localeDateFormat } from "../../lib/locale-format";
import { ExamCalendar } from "../experience/teaching-charts";

const stateLabel = { draft: "Draft", published: "Published", cancelled: "Cancelled" };

export const metadata = { title: "Examinations" };

export default async function Exams({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const [rows, options, active, eligibility, cie] = await Promise.all([exams(current), examOptions(current), activeFaculty(current), attendanceEligibility(current), cieCourses(current)]);
  // SA-015: approved CIE components held in each sitting, shown beside it.
  const counted = new Map<string, { name: string; kind: keyof typeof cieKinds; max_marks: number; weight: number }[]>();
  for (const c of cie) for (const k of c.approved?.components ?? []) if (k.sitting_id) counted.set(k.sitting_id, [...counted.get(k.sitting_id) ?? [], k]);
  const registrations = new Map(await Promise.all(rows.filter(e => e.kind === "external" && e.state === "published")
    .map(async e => [e.id, await examRegistrations(current, e.id)] as const)));
  const issues = current.role === "admin" || current.role === "principal" ? examIssues(rows, active) : [];
  const query = workspaceQuery(current);
  const seats = new Map((await mySeats(current)).map(s => [s.sitting_id, s]));
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const time = localeDateFormat({ timeStyle: "short", timeZone: timezone });
  const now = new Date(), next = current.role === "student" ? rows.filter(e => e.state === "published" && e.finish > now).sort((a, b) => a.start.getTime() - b.start.getTime())[0] : undefined, seat = next && seats.get(next.id);
  return <Chrome user={user} current={current} section="/exams">
    <PageHeader title="Examinations" parent={{ href: `/?${query}`, label: "Today" }}
      context={current.role === "admin" ? `Set the date, the room and who looks after it, then publish. Times are in ${timezone}.`
        : current.role === "student" ? "Your exam dates, times and rooms. They show here once the college publishes them."
        : current.role === "faculty" ? "Exam dates of your subjects, and the rooms you look after." : "Exam dates, times and rooms the college has published."} />
    {next && <ExamTicket exam={next} timezone={timezone} now={now} place={seat?.room ?? (next.room === seeExaminations ? null : next.room)} seat={seat?.ready && !seat.lost ? `row ${seat.row}, seat ${seat.seat}` : null} />}
    {["faculty", "student", "hod", "principal"].includes(current.role) && <p className="row nx-page-links">
      {current.role !== "principal" && <Link className="button secondary" href={`/marks?${query}`}>Internal marks</Link>}
      <Link className="button secondary" href={`/eligibility?${query}`}>{current.role === "principal" ? "Condonation requests" : "Exam eligibility"}</Link>
      {["faculty", "hod"].includes(current.role) && <Link className="button secondary" href={`/eligibility?${query}&view=short`}>Students who are short</Link>}
      {current.role !== "student" && <Link className="button secondary" href={`/exams/seating?${query}`}>{current.role !== "faculty" ? "Seating plans" : "Rooms you look after"}</Link>}</p>}
    {options && !["faculty", "hod", "principal"].includes(current.role) && <p className="row nx-page-links">
      <Link className="button secondary" href={`/exams/seating?${query}`}>Seating plans</Link></p>}
    {(current.role === "admin" || current.role === "principal") && <section className="panel" aria-labelledby="issues-title">
      <h2 id="issues-title">Unresolved operational issues</h2>
      {issues.length ? <ul className="items">{issues.map(({ exam, issue }) => <li key={exam.id + issue}><strong>{exam.course} · {exam.title}</strong> · {when.format(exam.start)} — {issue}</li>)}</ul>
        : <p className="empty-state">No unresolved issues on upcoming published sittings.</p>}
    </section>}
    {options && <section className="panel stack" aria-labelledby="draft-title">
      <h2 id="draft-title">Draft a sitting</h2>
      <ActionForm action={planningAction} context={current} operation="exam-draft" label="Save draft sitting">
        <label>Course and section<select name="offering" required defaultValue=""><option value="" disabled>Choose</option>
          {options.offerings.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <label>Type<select name="kind" defaultValue="internal"><option value="internal">Internal (CIE)</option><option value="external">External (SEE)</option></select></label>
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Starts<input name="start" type="datetime-local" required /></label>
        <label>Ends<input name="end" type="datetime-local" required /></label>
        <label>Room<select name="room" required defaultValue=""><option value="" disabled>Choose</option>{options.rooms.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select></label>
        <label>Invigilator<select name="invigilator" required defaultValue=""><option value="" disabled>Choose</option>{options.faculty.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
        <label>Official source (required for external)<input name="source" maxLength={300} /></label>
      </ActionForm>
    </section>}
    {rows.some(e => e.state !== "cancelled") && <section className="panel stack" aria-labelledby="exam-calendar-title">
      <h2 id="exam-calendar-title">Exam calendar</h2>
      <ExamCalendar sittings={rows} timezone={timezone} />
    </section>}
    <section className="panel stack" aria-labelledby="sittings-title">
      <h2 id="sittings-title">{current.role === "student" ? "Your exams" : "Exams"}</h2>
      {rows.length ? <ul className="items nx-timeline">{rows.map(e => <li key={e.id} id={`exam-${e.id}`} tabIndex={-1}><article aria-label={`${e.course} ${e.title}`} className="stack">
        <div className="row spread"><h3 className="nx-subject" data-hue={subjectHue(e.course)}>{e.course} · {e.title}</h3><span className={e.state === "draft" ? "tag tag-attention" : "tag"}>{e.kind === "external" ? "External" : "Internal"} · {stateLabel[e.state]}</span></div>
        <p className="meta">{when.format(e.start)} – {time.format(e.finish)}{e.room !== seeExaminations && ` · ${seats.get(e.id)?.room ?? e.room}`} · {e.section} · Invigilator {e.invigilator}
          {e.invigilator_id === current.account && " (your duty)"}</p>
        {e.state === "published" && <SeatNote seat={seats.get(e.id)} />}
        {e.kind === "internal" && e.state === "published" && eligibility && (() => {
          // SA-015: attendance standing for this course under the approved policy; the college makes the final decision.
          const row = eligibility.rows.find(r => r.offering_id === e.offering_id);
          return <p className={row && !row.eligible ? "tag tag-attention" : "meta"}>{!row ? "No attendance recorded for this course yet."
            : `Attendance ${row.percent ?? "—"}%${row.excused ? ` (${row.excused} excused)` : ""}: ${row.eligible ? "meets" : "below"} the ${row.threshold}% minimum${row.scheme_rule ? ` for the ${row.scheme}` : ""} in ${eligibility.policy.title}. The college confirms final eligibility.`}</p>;
        })()}
        {counted.get(e.id)?.map(k => <p key={k.name} className="meta">Counts as {k.name} ({cieKinds[k.kind]}): out of {k.max_marks} marks, {k.weight}% of internal marks.</p>)}
        {e.source && <p className="meta">Source: {e.source}</p>}
        {current.role === "student" && registrations.get(e.id)?.[0] && (() => { const mine = registrations.get(e.id)![0];
          return <p className={mine.status === "not_eligible" ? "tag tag-attention" : "meta"}>Registration: {mine.status ? registrationLabels[mine.status] : "Not recorded yet"}{mine.note ? ` · ${mine.note}` : ""}</p>; })()}
        {options && (registrations.get(e.id)?.length ?? 0) > 0 && <details><summary>Registration for {registrations.get(e.id)!.length} student{registrations.get(e.id)!.length === 1 ? "" : "s"}</summary>
          <ActionForm action={planningAction} context={current} operation="exam-registration" label="Record registration">
            <input type="hidden" name="exam" value={e.id} />
            <fieldset className="stack"><legend>Students</legend>{registrations.get(e.id)!.map(r => <label key={r.student_id} className="row">
              <input type="checkbox" name="students" value={r.student_id} /> {r.name} <span className="meta">· {r.status ? registrationLabels[r.status] : "Not recorded"}</span></label>)}</fieldset>
            <label>Status<select name="status" required defaultValue="registered">{Object.entries(registrationLabels).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label>Note (required when not eligible)<input name="note" maxLength={300} /></label>
          </ActionForm></details>}
        {e.change_reason && <p className="meta">Cancelled: {e.change_reason}</p>}
        {options && e.state === "draft" && <ActionForm action={planningAction} context={current} operation="exam-publish" label="Publish sitting">
          <input type="hidden" name="exam" value={e.id} /><input type="hidden" name="revision" value={e.revision} /></ActionForm>}
        {options && e.state !== "cancelled" && <details><summary>Cancel this sitting</summary>
          <ActionForm action={planningAction} context={current} operation="exam-cancel" label="Cancel sitting" secondary>
            <input type="hidden" name="exam" value={e.id} /><label>Reason<input name="reason" required maxLength={500} /></label></ActionForm></details>}
      </article></li>)}</ul> : <p className="empty-state">{current.role === "student" ? "No exam dates yet." : "No exams yet."}</p>}
    </section>
    <CieSection current={current} courses={cie} timezone={timezone}
      sittings={rows.filter(e => e.kind === "internal" && e.state === "published").map(e => ({ id: e.id, offering_id: e.offering_id, title: `${e.title} · ${when.format(e.start)}` }))} />
  </Chrome>;
}
