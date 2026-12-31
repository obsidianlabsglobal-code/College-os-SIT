import Link from "next/link";
import { Chrome } from "../chrome";
import { DoneNotice } from "../done-notice";
import { ActionForm } from "../forms";
import { PageHeader } from "../page-header";
import { eligibilityAction } from "../actions/see-eligibility";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import { PrintButton } from "../mentoring/print-button";
import { condonationQueue, eligibilityCourses, eligibilityRules, menteeEligibility, marksToCome, needsList, ownEligibility, standing,
  type EligibilityCourse, type EligibilityRow, type QueueItem, type Rule } from "../../lib/see-eligibility";
import { viewerLocale } from "../../lib/locale-format";
import styles from "./eligibility.module.css";

// SA-016 / SA-007: who may sit each semester-end exam, condonation of an attendance shortage, and the department head's freeze.
const done = {
  rule: "Saved. The new values apply to every course of that scheme that is not frozen yet.",
  requested: "Condonation requested. The department head reviews it first, then the principal decides.",
  recommended: "Recommended. The principal decides next.",
  declined: "Declined. The student sees your reason.",
  approved: "Approved. The student now counts as eligible for that course.",
  frozen: "Frozen. Students not eligible are recorded on the course's published university sittings.",
};
const tag = (r: EligibilityRow, rule: Rule | null, frozen = false) => !frozen && marksToCome(r, rule) ? "tag tag-info" : statusTag(r.status);
const statusTag = (status: EligibilityRow["status"]) => status === "eligible" ? "tag" : status === "condonable" ? "tag tag-attention" : status ? "tag tag-danger" : "tag tag-info";
const stateWords = { requested: "Waiting for the department head", recommended: "Recommended by the department head; waiting for the principal",
  approved: "Approved by the principal", declined: "Declined" } as const;

export const metadata = { title: "Exam eligibility" };

export default async function Eligibility({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const context = { student: "Whether you can sit each semester-end exam, from your published internal marks and your attendance, and what to do next.",
    faculty: "Who in your classes can sit the semester-end exam, and your mentees who may need condonation.",
    hod: "Review each course's list, recommend or decline condonation requests, then freeze the list. Freezing records the students who are not eligible.",
    principal: "Condonation requests the department heads recommended, for your decision.",
    admin: "The eligibility values for each scheme. Department heads review and freeze each course's list." }[current.role as string]
    ?? "Exam eligibility is shown to students, their teachers and mentors, department heads and the principal.";
  if (params.view === "short" && ["faculty", "hod"].includes(current.role)) return <Chrome user={user} current={current} section="/exams">
    <PageHeader title="Students who are short" parent={{ href: `/eligibility?${query}`, label: "Exam eligibility" }}
      context={current.role === "hod" ? "Every subject of your department this semester, on one list to print." : "Every subject you teach this semester, on one list to print."} />
    <NeedsList list={needsList(await eligibilityCourses(current))} />
  </Chrome>;
  return <Chrome user={user} current={current} section="/exams">
    <PageHeader title="Exam eligibility" parent={{ href: `/exams?${query}`, label: "Examinations" }} context={context} />
    <DoneNotice done={params.done} messages={done} />
    {["faculty", "hod"].includes(current.role) && <p className="row nx-page-links"><Link className="button secondary" href={`/eligibility?${query}&view=short`}>All students who are short, one list</Link></p>}
    {current.role === "student" && <StudentView current={current} courses={await ownEligibility(current)} />}
    {current.role === "faculty" && <>
      <ClassView current={current} query={query} courses={await eligibilityCourses(current)} offering={params.offering} />
      <MenteeView current={current} rows={await menteeEligibility(current)} />
    </>}
    {current.role === "hod" && <>
      <Queue current={current} items={await condonationQueue(current)} />
      <ClassView current={current} query={query} courses={await eligibilityCourses(current)} offering={params.offering} />
    </>}
    {current.role === "principal" && <Queue current={current} items={await condonationQueue(current)} />}
    {["admin", "hod", "principal"].includes(current.role) && <Rules current={current} />}
  </Chrome>;
}

function RuleNote({ rule }: { rule: Rule | null }) {
  if (!rule) return <p className="meta">The college has not set the eligibility values for this course&rsquo;s scheme yet.</p>;
  return <p className="meta">Needs internal marks of at least {rule.cie_min_percent}% (out of {rule.cie_max_marks}) and attendance of at least {rule.attendance_min_percent}%
    {rule.condonation_floor_percent < rule.attendance_min_percent ? `; ${rule.condonation_floor_percent}–${rule.attendance_min_percent}% can be condoned` : ""}.
    {rule.confirmed ? ` Source: ${rule.source}.` : rule.revision === 0 ? " These are the VTU 2022 regulation values (clauses 3.7 and 4.2), not yet confirmed by the college."
      : " These values are not yet confirmed by the college."}</p>;
}

const attendanceText = (r: EligibilityRow) => r.attendance_percent === null ? "None recorded"
  : `${r.attendance_percent}% (${r.present} of ${r.counted}${r.excused ? `, ${r.excused} excused` : ""})`;
const marksText = (r: EligibilityRow, rule: Rule | null) => r.cie_percent === null ? "None published" : rule ? `${r.cie_scaled} of ${rule.cie_max_marks} (${r.cie_percent}%)` : `${r.cie_percent}%`;

/** Before any internal marks: what is already known, the attendance, in one line. */
const waiting = (r: EligibilityRow, rule: Rule) => !r.counted ? "No marks and no attendance are recorded yet."
  : r.present * 100 >= rule.attendance_min_percent * r.counted ? "Your attendance is enough so far. Only the marks are missing."
  : `Your attendance is below ${rule.attendance_min_percent}%. The marks are missing too.`;

function StudentView({ current, courses }: { current: Scope; courses: EligibilityCourse[] }) {
  if (!courses.length) return <section className="panel"><p className="empty-state">You are not on any course right now, so there is nothing to check.</p></section>;
  return <section className="panel stack" aria-labelledby="mine-title">
    <h2 id="mine-title">Your courses</h2>
    <ul className={styles.courses}>{courses.map(c => { const r = c.rows[0]; if (!r) return null; return <li key={c.offering_id} className={styles.course}>
      <div className="row spread"><h3>{c.course}{c.phase === "earlier" && <span className="meta"> · {c.term}</span>}</h3><span className={tag(r, c.rule, !!c.frozen)}>{standing(r, c.rule, !!c.frozen)}</span></div>
      <p className={styles.headline}>{r.status === "eligible" ? `You can sit the exam in ${c.course}.` : !c.frozen && marksToCome(r, c.rule) ? waiting(r, c.rule!) : r.reason}</p>
      <dl className={styles.figures}>
        <div><dt>Internal marks</dt><dd>{marksText(r, c.rule)}</dd></div>
        <div><dt>Attendance</dt><dd>{attendanceText(r)}</dd></div>
      </dl>
      <p className={styles.next}><strong>What to do next:</strong> {r.next}</p>
      {r.condonation && <p className="meta">Condonation: {stateWords[r.condonation.state]}{r.condonation.decision_reason ? ` — ${r.condonation.decision_reason}` : r.condonation.hod_reason && r.condonation.state === "declined" ? ` — ${r.condonation.hod_reason}` : ""}</p>}
      {c.frozen && <p className="meta">The department head froze this list.</p>}
      <RuleNote rule={c.rule} />
      {r.status === "condonable" && !r.condonation && !c.frozen && <ActionForm action={eligibilityAction} context={current} operation="condonation-request" label="Ask for condonation">
        <input type="hidden" name="offering" value={c.offering_id} />
        <label>Why were you absent? (the department head and principal read this)<textarea name="reason" required maxLength={500} rows={3} /></label>
      </ActionForm>}
    </li>; })}</ul>
  </section>;
}

function ClassView({ current, query, courses, offering }: { current: Scope; query: string; courses: EligibilityCourse[]; offering?: string }) {
  if (!courses.length) return <section className="panel"><p className="empty-state">{current.role === "hod" ? "Your department has no courses this term." : "You are not teaching a course this term."}</p></section>;
  const chosen = courses.find(c => c.offering_id === offering) ?? courses[0];
  const label = `${chosen.course} · ${chosen.section}`;
  const count = (s: EligibilityRow["status"]) => chosen.rows.filter(r => r.status === s).length;
  const toCome = chosen.frozen ? 0 : chosen.rows.filter(r => marksToCome(r, chosen.rule)).length;
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  return <>
    {courses.length > 1 && <nav aria-label="Courses" className="panel"><ul className={styles.picker}>{courses.map(c =>
      <li key={c.offering_id}><Link href={`/eligibility?${query}&offering=${c.offering_id}`} aria-current={c.offering_id === chosen.offering_id ? "page" : undefined}>{c.course} · {c.section}{c.phase === "earlier" && ` · ${c.term}`}</Link></li>)}</ul></nav>}
    <section className="panel stack" aria-labelledby="class-title">
      <div className="row spread"><h2 id="class-title">{label}</h2>
        {chosen.rows.length > 0 && <a className="button secondary" href={`/eligibility/export?${query}&offering=${chosen.offering_id}`} download>Download list (CSV)</a>}</div>
      <RuleNote rule={chosen.rule} />
      {chosen.frozen ? <p><span className="tag">Frozen by {chosen.frozen.by} on {day.format(chosen.frozen.at)}</span></p> : <p className="meta">Live: this list changes as marks and attendance change until the department head freezes it.</p>}
      {chosen.rows.length > 0 && <ul className={styles.summary} aria-label="Summary">
        <li><strong>{count("eligible")}</strong> eligible</li><li><strong>{count("condonable")}</strong> condonation possible</li><li><strong>{count("not_eligible") - toCome}</strong> not eligible</li>
        {toCome > 0 && <li><strong>{toCome}</strong> waiting for marks</li>}</ul>}
      {chosen.rows.length ? <table className={styles.sheet} aria-label={`Exam eligibility for ${label}`}>
        <thead><tr><th scope="col">Student</th><th scope="col">USN</th><th scope="col">Internal marks</th><th scope="col">Attendance</th><th scope="col">Status</th><th scope="col">Reason</th></tr></thead>
        <tbody>{chosen.rows.map(r => <tr key={r.student_id}>
          <th scope="row">{r.name}</th>
          <td data-label="USN" className={styles.num}>{r.usn ?? "—"}</td>
          <td data-label="Internal marks" className={styles.num}>{marksText(r, chosen.rule)}</td>
          <td data-label="Attendance" className={styles.num}>{attendanceText(r)}</td>
          <td data-label="Status"><span className={tag(r, chosen.rule, !!chosen.frozen)}>{standing(r, chosen.rule, !!chosen.frozen)}</span></td>
          <td data-label="Reason">{r.reason}{r.condonation && !chosen.frozen ? ` · Condonation: ${stateWords[r.condonation.state].toLowerCase()}` : ""}</td>
        </tr>)}</tbody>
      </table> : <p className="empty-state">No students are on this course yet.</p>}
      {current.role === "hod" && !chosen.frozen && chosen.rule && <ActionForm action={eligibilityAction} context={current} operation="freeze" label="Freeze this list"
        confirmationTitle={`Freeze the list for ${label}?`} confirmationLabel="Freeze"
        confirmation={`${count("eligible")} eligible and ${count("not_eligible") + count("condonable")} not eligible (students still waiting on condonation count as not eligible). Students not eligible are recorded on this course's published university sittings with the reason. A frozen list cannot be changed here.`}>
        <input type="hidden" name="offering" value={chosen.offering_id} /><input type="hidden" name="confirm" value="yes" />
      </ActionForm>}
    </section>
  </>;
}

/** Everyone short of internal marks or attendance, by subject. For planning a makeup internal; it is not for a notice board. */
function NeedsList({ list }: { list: ReturnType<typeof needsList> }) {
  const students = new Set(list.courses.flatMap(c => c.rows.map(r => r.student_id))).size;
  if (!list.courses.length) return <section className="panel"><p className="empty-state">No student is short in a subject that can be checked. Students come here once internal marks or attendance fall below what the exam needs.</p></section>;
  return <section className={`panel stack ${styles.printed}`} aria-labelledby="short-title">
    <div className="row spread"><h2 id="short-title">{students} {students === 1 ? "student" : "students"} in {list.courses.length} {list.courses.length === 1 ? "subject" : "subjects"}</h2>
      <PrintButton className={styles.noPrint} label="Print list" /></div>
    <p className="meta">As it stands on {new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date())}. Whether a makeup internal is held is the college&rsquo;s decision. Students whose marks are not published yet are not on this list.</p>
    {list.unset > 0 && <p className="meta">{list.unset} {list.unset === 1 ? "subject has" : "subjects have"} no eligibility values yet and cannot be checked.</p>}
    {list.courses.map(c => <div key={c.offering_id} className="stack">
      <h3>{c.course} · {c.section} <span className="meta">{c.rows.filter(r => r.internal).length} short of internal marks, {c.rows.filter(r => r.attendance).length} short of attendance{c.frozen ? ", list frozen" : ""}</span></h3>
      <table className={`${styles.sheet} ${styles.short}`} aria-label={`Students who are short in ${c.course}, ${c.section}`}>
        <thead><tr><th scope="col">Student</th><th scope="col">USN</th><th scope="col">Short of</th><th scope="col">Internal marks</th><th scope="col">Attendance</th></tr></thead>
        <tbody>{c.rows.map(r => <tr key={r.student_id}><th scope="row">{r.name}</th><td data-label="USN" className={styles.num}>{r.usn ?? "—"}</td>
          <td data-label="Short of">{[r.internal && "Internal marks", r.attendance && `Attendance${r.condonable ? " (can be condoned)" : ""}`].filter(Boolean).join(" and ") || r.reason}</td>
          <td data-label="Internal marks" className={styles.num}>{r.cie_scaled === null ? "None published" : `${r.cie_scaled} of ${c.rule.cie_max_marks}`}</td>
          <td data-label="Attendance" className={styles.num}>{r.attendance_percent === null ? "None recorded" : `${r.attendance_percent}%`}</td></tr>)}</tbody>
      </table></div>)}
  </section>;
}

function MenteeView({ current, rows }: { current: Scope; rows: Awaited<ReturnType<typeof menteeEligibility>> }) {
  if (!rows.length) return null;
  return <section className="panel stack" aria-labelledby="mentees-title">
    <h2 id="mentees-title">Your mentees</h2>
    <p className="meta">Courses where a mentee is not yet eligible. You can ask for condonation on their behalf when their attendance is in the condonation band.</p>
    <ul className={styles.courses}>{rows.map(r => <li key={`${r.offering_id}-${r.student_id}`} className={styles.course}>
      <div className="row spread"><h3>{r.name}</h3><span className={tag(r, r.rule, r.frozen)}>{standing(r, r.rule, r.frozen)}</span></div>
      <p>{r.course} · {r.section}</p>
      <p className="meta">{r.reason}</p>
      {r.condonation && <p className="meta">Condonation: {stateWords[r.condonation.state]}</p>}
      {r.status === "condonable" && !r.condonation && !r.frozen && <ActionForm action={eligibilityAction} context={current} operation="condonation-request" label="Ask for condonation">
        <input type="hidden" name="offering" value={r.offering_id} /><input type="hidden" name="student" value={r.student_id} />
        <label>Reason (the department head and principal read this)<textarea name="reason" required maxLength={500} rows={3} /></label>
      </ActionForm>}
    </li>)}</ul>
  </section>;
}

function Queue({ current, items }: { current: Scope; items: QueueItem[] }) {
  const hod = current.role === "hod";
  const open = items.filter(i => i.state === (hod ? "requested" : "recommended")), recent = items.filter(i => !open.includes(i));
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  return <section className="panel stack" aria-labelledby="queue-title">
    <h2 id="queue-title">Condonation requests</h2>
    {open.length ? <ul className={styles.courses}>{open.map(i => <li key={i.id} id={`item-${i.id}`} className={styles.course}>
      <div className="row spread"><h3>{i.student}</h3><span className="tag tag-attention">Attendance {i.attendance_percent}%</span></div>
      <p>{i.course} · {i.section}{i.usn ? ` · ${i.usn}` : ""}</p>
      <p><strong>Reason:</strong> {i.reason}</p>
      <p className="meta">Asked by {i.requester_role === "mentor" ? `their mentor, ${i.requested_by}` : "the student"} on {day.format(i.created_at)}</p>
      {i.hod_reason && <p className="meta">Department head: {i.hod_reason}</p>}
      <ActionForm action={eligibilityAction} context={current} operation={hod ? "condonation-review" : "condonation-decide"} label="Save decision">
        <input type="hidden" name="condonation" value={i.id} /><input type="hidden" name="offering" value={i.offering_id} />
        <label>Decision<select name="decision" required defaultValue="">
          <option value="" disabled>Choose</option>
          {hod ? <><option value="recommend">Recommend to the principal</option><option value="decline">Decline</option></>
            : <><option value="approve">Approve condonation</option><option value="decline">Decline</option></>}
        </select></label>
        <label>Reason (the student sees it)<textarea name="reason" required maxLength={500} rows={2} /></label>
      </ActionForm>
    </li>)}</ul> : <p className="empty-state">{hod ? "No condonation request is waiting for you." : "No recommended condonation request is waiting for your decision."}</p>}
    {recent.length > 0 && <details><summary>Decided in the last 30 days ({recent.length})</summary>
      <ul className="items">{recent.map(i => <li key={i.id}><strong>{i.student}</strong> · {i.course} · {i.section} · {stateWords[i.state]}{i.decision_reason ? ` — ${i.decision_reason}` : i.hod_reason ? ` — ${i.hod_reason}` : ""}</li>)}</ul>
    </details>}
  </section>;
}

async function Rules({ current }: { current: Scope }) {
  const data = await eligibilityRules(current);
  if (!data) return null;
  return <section className="panel stack" aria-labelledby="rules-title">
    <h2 id="rules-title">Eligibility values by scheme</h2>
    <p className="meta">These values are the college&rsquo;s decision. Until someone records the source (for example the university circular), they are shown as not confirmed.</p>
    {data.schemes.length ? <div className={styles.rules}>{data.schemes.map(s => <article key={s.id} className={styles.course} aria-label={s.name}>
      <div className="row spread"><h3>{s.name}</h3><span className={s.rule?.confirmed ? "tag" : "tag tag-attention"}>{!s.rule ? "Not set" : s.rule.confirmed ? "Confirmed" : s.rule.revision === 0 ? "VTU 2022 values, not confirmed" : "Not confirmed"}</span></div>
      {s.rule && <RuleNote rule={s.rule} />}
      {data.editable && <ActionForm action={eligibilityAction} context={current} operation="rule-save" label="Save values">
        <input type="hidden" name="scheme" value={s.id} /><input type="hidden" name="revision" value={s.rule?.revision ?? 0} />
        <label>Internal marks are out of<input name="cie_max_marks" type="number" inputMode="numeric" min={1} max={200} required defaultValue={s.rule?.cie_max_marks ?? 50} /></label>
        <label>Minimum internal marks, %<input name="cie_min_percent" type="number" inputMode="numeric" min={0} max={100} required defaultValue={s.rule?.cie_min_percent ?? 40} /></label>
        <label>Minimum attendance, %<input name="attendance_min_percent" type="number" inputMode="numeric" min={1} max={100} required defaultValue={s.rule?.attendance_min_percent ?? 85} /></label>
        <label>Condonation possible from attendance, %<input name="condonation_floor_percent" type="number" inputMode="numeric" min={0} max={100} required defaultValue={s.rule?.condonation_floor_percent ?? 75} /></label>
        <label>Source, if confirmed (for example the circular number)<input name="source" maxLength={300} defaultValue={s.rule && s.rule.revision > 0 ? s.rule.source ?? "" : ""} /></label>
        <label className="row"><input type="checkbox" name="confirmed" value="yes" defaultChecked={s.rule?.confirmed} /> These values are confirmed by the college</label>
      </ActionForm>}
    </article>)}</div> : <p className="empty-state">No academic scheme is set up yet.</p>}
  </section>;
}
