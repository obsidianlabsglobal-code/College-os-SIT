import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { scholarshipAction } from "../actions/scholarships";
import { recordOpened } from "../../lib/record-access";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { scholarshipApplications, scholarshipSchemes, type Application } from "../../lib/scholarships";
import { marksRule } from "../../lib/published-marks";

const stateLabel: Record<Application["state"], string> = { submitted: "With the office", routed: "With the principal", awarded: "Awarded",
  declined: "Declined", withdrawn: "Withdrawn" };
const semesters = (s: { min_semester: number; max_semester: number }) =>
  s.min_semester === s.max_semester ? `Semester ${s.min_semester}` : `Semesters ${s.min_semester} to ${s.max_semester}`;

function Checks({ a }: { a: Application }) {
  return <div className="stack">
    <span className={a.eligible ? "tag" : "tag tag-attention"}>{a.eligible ? "Meets every check" : "Does not meet every check"}</span>
    <ul className="items" aria-label={`Checks for ${a.student}`}>{a.checks.map(c => <li key={c.label} className="meta">{c.label}: {c.passed ? "yes" : "no"}</li>)}</ul>
  </div>;
}

export const metadata = { title: "Scholarships" };

/** AD-014: scholarship schemes, applications with a recorded eligibility check, office routing and the principal's decision. */
export default async function Scholarships({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["student", "admin", "principal"].includes(current.role)) notFound();
  const [schemes, applications] = await Promise.all([scholarshipSchemes(current), scholarshipApplications(current)]);
  await recordOpened(current, "application", applications.map(a => a.student_id));
  const applied = new Set(applications.filter(a => a.state !== "withdrawn").map(a => a.scheme_id));
  const waiting = applications.filter(a => a.state === (current.role === "admin" ? "submitted" : "routed"));
  const others = applications.filter(a => !waiting.includes(a));
  const parent = { href: `/?${workspaceQuery(current)}`, label: "Today" };
  return <Chrome user={user} current={current} section="/scholarships">
    <PageHeader title="Scholarships" parent={parent}
      context="NEXUS checks each application against the college record and keeps the history. The principal makes every award decision." />

    {current.role === "admin" && <section className="panel stack" aria-labelledby="post-title">
      <h2 id="post-title">Post a scheme</h2>
      <ActionForm action={scholarshipAction} context={current} operation="post" label="Post scheme">
        <label>Name<input name="name" required maxLength={160} /></label>
        <label>Offered by<input name="sponsor" required maxLength={160} /></label>
        <label>Summary<textarea name="summary" required maxLength={1200} rows={3} /></label>
        <label>Lowest semester<input name="min_semester" type="number" min={1} max={10} required /></label>
        <label>Highest semester<input name="max_semester" type="number" min={1} max={10} required /></label>
        <label>Closing date<input name="closes_on" type="date" required /></label>
        <label>Lowest marks, % (optional)<input name="min_marks_percent" type="number" min={1} max={100} inputMode="numeric" aria-describedby="marks-help" /></label>
        <p id="marks-help" className="meta">Leave empty for no marks rule. {marksRule} Income, category and residence cannot be checked here.</p>
      </ActionForm>
    </section>}

    {current.role !== "principal" && <section className="panel stack" aria-labelledby="schemes-title">
      <h2 id="schemes-title">{current.role === "student" ? "Open schemes" : "Schemes"}</h2>
      {schemes.length ? <ul className="items">{schemes.map(s => <li key={s.id}><article className="stack" aria-label={s.name}>
        <div className="row spread"><h3>{s.name}</h3><span className={s.open ? "tag" : "tag tag-attention"}>{s.open ? `Closes ${s.closes_on}` : "Closed"}</span></div>
        <p>{s.summary}</p>
        <p className="meta">{s.sponsor} · {semesters(s)}{s.min_marks_percent ? ` · Published marks of at least ${s.min_marks_percent}%` : ""}{current.role === "admin" ? ` · ${s.applications} application${s.applications === 1 ? "" : "s"}` : ""}</p>
        {current.role === "student" && (applied.has(s.id) ? <p className="meta">You have applied.</p>
          : <details><summary>Apply</summary>
            <ActionForm action={scholarshipAction} context={current} operation="apply" label="Send application">
              <input type="hidden" name="scheme" value={s.id} />
              <label>Why you are applying<textarea name="statement" required maxLength={2000} rows={4} /></label>
            </ActionForm></details>)}
        {current.role === "admin" && s.open && <ActionForm action={scholarshipAction} context={current} operation="withdraw" label="Close scheme" secondary>
          <input type="hidden" name="scheme" value={s.id} /></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No schemes are open right now.</p>}
      {schemes.some(s => s.min_marks_percent) && <p className="meta">How marks are checked: {marksRule} The check runs when you apply and again when the office sends the application to the principal.</p>}
    </section>}

    {current.role !== "student" && <section className="panel stack" aria-labelledby="waiting-title">
      <h2 id="waiting-title">{current.role === "admin" ? "Check and send to the principal" : "Awaiting your decision"}</h2>
      {waiting.length ? <ul className="items">{waiting.map(a => <li key={a.id} id={`item-${a.id}`}><article className="stack" aria-label={`${a.student}, ${a.scheme}`}>
        <div className="row spread"><h3>{a.student} · {a.scheme}</h3><span className="tag">{stateLabel[a.state]}</span></div>
        <p className="meta">{a.usn ?? "No university number on record"}</p>
        <p style={{ whiteSpace: "pre-wrap" }}>{a.statement}</p>
        <Checks a={a} />
        {a.route_note && <p className="meta">Office note from {a.routed_by}: {a.route_note}</p>}
        {current.role === "admin" ? <ActionForm action={scholarshipAction} context={current} operation="route" label="Send to the principal">
          <input type="hidden" name="application" value={a.id} />
          <label>Note for the principal<input name="note" required maxLength={500} /></label>
        </ActionForm> : <ActionForm action={scholarshipAction} context={current} operation="decide" label="Record decision">
          <input type="hidden" name="application" value={a.id} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="awarded">Award</option><option value="declined">Decline</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">Nothing is waiting.</p>}
    </section>}

    <section className="panel stack" aria-labelledby="history-title">
      <h2 id="history-title">{current.role === "student" ? "My applications" : "Other applications"}</h2>
      {(current.role === "student" ? applications : others).length === 0 ? <p className="empty-state">No applications yet.</p> : <>
        <ul className="items only-phone">{(current.role === "student" ? applications : others).map(a => <li key={a.id} className="stack">
          <strong>{a.scheme}{current.role === "student" ? "" : ` · ${a.student}`}</strong>
          <span className="tag">{stateLabel[a.state]}</span>
          {current.role === "student" && <Checks a={a} />}
          {a.decision_reason && <span className="meta">{a.decided_by}: {a.decision_reason}</span>}
          {current.role === "student" && ["submitted", "routed"].includes(a.state) && <ActionForm action={scholarshipAction} context={current} operation="withdraw" label="Withdraw application" secondary>
            <input type="hidden" name="application" value={a.id} /></ActionForm>}
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Applications">
          <thead><tr><th scope="col">Scheme</th>{current.role !== "student" && <th scope="col">Student</th>}<th scope="col">Checks</th><th scope="col">Status</th><th scope="col">Decision</th>
            {current.role === "student" && <th scope="col"><span className="sr-only">Action</span></th>}</tr></thead>
          <tbody>{(current.role === "student" ? applications : others).map(a => <tr key={a.id}><td>{a.scheme}</td>{current.role !== "student" && <td>{a.student}</td>}
            <td>{current.role === "student" ? <Checks a={a} /> : a.eligible ? "Meets every check" : "Does not meet every check"}</td><td>{stateLabel[a.state]}</td>
            <td>{a.decision_reason ? `${a.decided_by}: ${a.decision_reason}` : ""}</td>
            {current.role === "student" && <td>{["submitted", "routed"].includes(a.state) && <ActionForm action={scholarshipAction} context={current} operation="withdraw" label="Withdraw" secondary>
              <input type="hidden" name="application" value={a.id} /></ActionForm>}</td>}</tr>)}</tbody>
        </table></div>
      </>}
    </section>
  </Chrome>;
}
