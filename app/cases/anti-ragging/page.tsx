import Link from "next/link";
import { Chrome } from "../../chrome";
import { DoneNotice } from "../../done-notice";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import { studentCareAction } from "../../actions/student-care";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { committee, committeeCandidates, onRaggingCommittee, ownRaggingReports, raggingReports, undertakings } from "../../../lib/anti-ragging";
import { viewerLocale } from "../../../lib/locale-format";
import styles from "../../mentoring/care.module.css";

const stateLabels = { open: "Received", in_review: "Being looked into", closed: "Closed" } as const;

export const metadata = { title: "Anti-ragging" };

export default async function AntiRagging({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const office = current.role === "admin" || current.role === "principal";
  const [members, candidates, mine, reports, member, pledges] = await Promise.all([committee(current), committeeCandidates(current),
    ownRaggingReports(current), raggingReports(current), onRaggingCommittee(current), undertakings(current)]);
  const query = workspaceQuery(current);
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());
  const submitted = pledges.filter(p => p.submitted_on).length;
  return <Chrome user={user} current={current} section="/cases">
    <PageHeader title="Anti-ragging" parent={{ href: `/cases?${query}`, label: "Cases and requests" }}
      context="Ragging is never acceptable here. If something has happened to you or someone else, you can tell the anti-ragging committee. You will be taken seriously." />
    <DoneNotice done={params.done} messages={{ closed: "Report closed. The reporter can see the outcome.", revealed: "The reporter’s name is now shown to you on this report. The reveal and your reason are recorded." }} />

    <section className={`panel stack ${styles.calm}`} aria-labelledby="help-now">
      <h2 id="help-now">Help and safety</h2>
      <p>You do not have to handle this alone. If you are in danger right now, go to a safe place and tell a teacher or staff member you trust.
        The college’s counselling and safety services are listed under Support services.</p>
      <div className={styles.links}>
        <Link className="button secondary" href={`/support?${query}&category=safety`}>Safety services</Link>
        <Link className="button secondary" href={`/support?${query}&category=counselling`}>Counselling</Link>
      </div>
      <h3>Who is on the committee</h3>
      {members.length ? <ul className={styles.facts}>{members.map(m => <li key={m.id}>{m.name}</li>)}</ul>
        : <p className="meta">The college has not named the committee in NEXUS yet. Your report is kept safely and the principal can read it.</p>}
    </section>

    {current.role !== "principal" && <section className="panel stack" aria-labelledby="report-title">
      <h2 id="report-title">Tell the committee</h2>
      <ActionForm action={studentCareAction} context={current} operation="ragging-report" label="Send report">
        <label>What happened<textarea name="what_happened" required maxLength={4000} aria-describedby="report-hint" /></label>
        <p id="report-hint" className="meta">In your own words. Include anything that helps, such as who was involved, if you feel able to.</p>
        <label>Where and when (optional)<input name="where_when" maxLength={300} placeholder="e.g. Hostel block B, Friday evening" /></label>
        <fieldset className={styles.choice}><legend>Your name</legend>
          <label><input type="radio" name="anonymous" value="no" defaultChecked /><span>Share my name with the committee, so they can talk to me.</span></label>
          <label><input type="radio" name="anonymous" value="yes" /><span>Stay anonymous. The committee will not see your name. Only the principal can reveal it, with a recorded reason, for example to keep you safe.</span></label>
        </fieldset>
      </ActionForm>
    </section>}

    {mine.length > 0 && <section className="panel stack" aria-labelledby="mine-title">
      <h2 id="mine-title">Your reports</h2>
      <ul className="items">{mine.map(r => <li key={r.id} className="stack">
        <div className="row spread"><strong>Sent {day.format(r.created_at)}{r.anonymous ? " · anonymous" : ""}</strong><span className="tag">{stateLabels[r.state]}</span></div>
        {r.outcome && <p className={styles.wrap}><strong>Outcome:</strong> {r.outcome}</p>}
      </li>)}</ul>
    </section>}

    {current.role === "student" && pledges[0] && <section className="panel stack" aria-labelledby="pledge-title">
      <h2 id="pledge-title">Your anti-ragging undertaking</h2>
      <p>{pledges[0].submitted_on ? `Submitted on ${day.format(new Date(`${pledges[0].submitted_on}T00:00:00+05:30`))}.`
        : "Not yet recorded as submitted. The college office records it once you hand it in."}</p>
    </section>}

    {(member || current.role === "principal") && <section className="panel stack" aria-labelledby="reports-title">
      <h2 id="reports-title">Reports to the committee</h2>
      <p className="meta">{member ? "Anonymous reporters are not shown to anyone on the committee." : "You can read every report. You can reveal an anonymous reporter only with a reason, which is recorded."}</p>
      {reports.length ? <ul className="items">{reports.map(r => <li key={r.id} id={`item-${r.id}`} className="stack" aria-label={`Report from ${day.format(r.created_at)}`}>
        <div className="row spread"><strong>{day.format(r.created_at)} · {r.reporter ?? "Anonymous"}</strong><span className="tag">{stateLabels[r.state]}</span></div>
        {r.revealed && !r.reporter && <p className="meta">The principal has revealed this reporter.</p>}
        <p className={styles.wrap}>{r.what_happened}</p>
        {r.where_when && <p className="meta">{r.where_when}</p>}
        {r.notes.length > 0 && <ul className="items">{r.notes.map((n, k) => <li key={k}><p className={styles.wrap}>{n.body}</p><p className="meta">{n.author} · {day.format(new Date(n.created_at))}</p></li>)}</ul>}
        {r.outcome && <p className={styles.wrap}><strong>Outcome:</strong> {r.outcome}</p>}
        {member && r.state !== "closed" && <>
          <ActionForm action={studentCareAction} context={current} operation="ragging-note" label="Add note" secondary>
            <input type="hidden" name="report" value={r.id} /><label>Committee note<textarea name="body" required maxLength={2000} /></label></ActionForm>
          <details className="stack"><summary className="touch">Close with an outcome</summary>
            <ActionForm action={studentCareAction} context={current} operation="ragging-close" label="Close report">
              <input type="hidden" name="report" value={r.id} /><label>Outcome the reporter will see<textarea name="outcome" required maxLength={1000} /></label></ActionForm>
          </details>
        </>}
        {current.role === "principal" && r.anonymous && !r.reporter && <details className="stack"><summary className="touch">Reveal the reporter</summary>
          <ActionForm action={studentCareAction} context={current} operation="ragging-reveal" label="Reveal reporter"
            confirmation="The reporter chose to stay anonymous. Their name will be shown to you only, and the reveal and your reason are recorded." confirmationTitle="Reveal an anonymous reporter" confirmationLabel="Reveal">
            <input type="hidden" name="report" value={r.id} /><label>Reason<textarea name="reason" required minLength={10} maxLength={1000} /></label></ActionForm>
        </details>}
      </li>)}</ul> : <p className="empty-state">No reports yet.</p>}
    </section>}

    {office && <section className="panel stack" aria-labelledby="committee-title">
      <h2 id="committee-title">Committee members</h2>
      {members.length > 0 && <ul className="items">{members.map(m => <li key={m.id} className="row spread"><span>{m.name}</span>
        <ActionForm action={studentCareAction} context={current} operation="committee-remove" label={`Remove ${m.name}`} secondary>
          <input type="hidden" name="member" value={m.id} /></ActionForm></li>)}</ul>}
      {candidates.length ? <ActionForm action={studentCareAction} context={current} operation="committee-add" label="Add to committee">
        <label>Staff member<select name="account" required defaultValue=""><option value="" disabled>Choose a staff member</option>
          {candidates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </ActionForm> : <p className="meta">Every current staff member is already on the committee.</p>}
    </section>}

    {office && <section className="panel stack" aria-labelledby="undertakings-title">
      <h2 id="undertakings-title">Student undertakings</h2>
      <p className="meta">{submitted} of {pledges.length} current students recorded as submitted.{current.role === "admin" ? " Record each student’s status as the paper undertakings come in." : ""}</p>
      {pledges.length ? <>
        <ul className="items only-phone">{pledges.map(p => <li key={p.student_id} className="stack">
          <div className="row spread"><strong>{p.name}</strong><span className="tag">{p.submitted_on ? `Submitted ${p.submitted_on}` : "Not submitted"}</span></div>
          {current.role === "admin" && <UndertakingForm current={current} student={p.student_id} name={p.name} on={p.submitted_on} today={today} />}
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table>
          <thead><tr><th scope="col">Student</th><th scope="col">USN</th><th scope="col">Status</th>{current.role === "admin" && <th scope="col">Record</th>}</tr></thead>
          <tbody>{pledges.map(p => <tr key={p.student_id}><th scope="row">{p.name}</th><td>{p.usn ?? ""}</td>
            <td>{p.submitted_on ? `Submitted ${p.submitted_on}` : "Not submitted"}</td>
            {current.role === "admin" && <td><UndertakingForm current={current} student={p.student_id} name={p.name} on={p.submitted_on} today={today} /></td>}</tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No current students.</p>}
    </section>}
  </Chrome>;
}

function UndertakingForm({ current, student, name, on, today }: { current: Parameters<typeof workspaceQuery>[0]; student: string; name: string; on: string | null; today: string }) {
  return <ActionForm action={studentCareAction} context={current} operation="undertaking" label="Save" secondary>
    <input type="hidden" name="student" value={student} />
    <label>Status for {name}<select name="submitted" defaultValue={on ? "yes" : "no"}><option value="yes">Submitted</option><option value="no">Not submitted</option></select></label>
    <label>Date submitted<input type="date" name="submitted_on" max={today} defaultValue={on ?? today} /></label>
  </ActionForm>;
}
