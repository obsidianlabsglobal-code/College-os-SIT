import Link from "next/link";
import { mentorOptions } from "../../lib/mentoring";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { representativeDepartments, representatives } from "../../lib/student-representatives";
import { studentLifeAction } from "../actions/student-life";
import { ActionForm } from "../forms";
import { viewerLocale } from "../../lib/locale-format";
import { myRepresentativeTerms } from "../../lib/representative-desk";
import { CountBars } from "../experience/charts";

// SL-016: who represents students, and on what basis. The office records and ends terms with a reason.
export async function Representatives({ current }: { current: Scope }) {
  const [rows, departments, people] = await Promise.all([representatives(current), representativeDepartments(current), mentorOptions(current)]);
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const admin = current.role === "admin";
  const end = (id: string, name: string) => <details><summary>End this term</summary>
    <ActionForm action={studentLifeAction} context={current} operation="representative-end" label={`End term for ${name}`} secondary>
      <input type="hidden" name="representative" value={id} /><label>Reason<input name="reason" required maxLength={500} /></label>
    </ActionForm></details>;
  return <section className="panel stack" aria-labelledby="representatives-title">
    <h2 id="representatives-title">Student representatives</h2>
    <p className="meta">Students the office has recorded as representatives, and on what basis. Raise an issue with them below, or talk it over in the <Link href={`/discussions?${workspaceQuery(current)}`}>campus discussions</Link>.</p>
    {rows.length ? <>
      <ul className="items only-phone">{rows.map(r => <li key={r.id}><article aria-label={`${r.position}: ${r.student}`} className="stack">
        <div className="row spread"><strong>{r.student}</strong><span className="tag">{r.ended_at ? "Term ended" : r.basis === "elected" ? "Elected" : "Appointed"}</span></div>
        <p>{r.position} · {r.department ?? "Whole college"}</p>
        <p className="meta">Since {when.format(r.started_at)} · {r.reason}{r.ended_at && ` · ended ${when.format(r.ended_at)}: ${r.end_reason}`}</p>
        {admin && !r.ended_at && end(r.id, r.student)}
      </article></li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Student representatives">
        <thead><tr><th scope="col">Student</th><th scope="col">Position</th><th scope="col">For</th><th scope="col">Basis</th><th scope="col">Since</th>{admin && <th scope="col">Term</th>}</tr></thead>
        <tbody>{rows.map(r => <tr key={r.id}><td>{r.student}</td><td>{r.position}</td><td>{r.department ?? "Whole college"}</td>
          <td>{r.basis === "elected" ? "Elected" : "Appointed"} · {r.reason}</td><td>{when.format(r.started_at)}</td>
          {admin && <td>{r.ended_at ? `Ended ${when.format(r.ended_at)}: ${r.end_reason}` : end(r.id, r.student)}</td>}</tr>)}</tbody>
      </table></div>
    </> : <p className="empty-state">No student representatives are recorded yet.</p>}
    {admin && people && <details><summary>Record a representative</summary>
      <ActionForm action={studentLifeAction} context={current} operation="representative-record" label="Record representative">
        <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose a student</option>
          {people.students.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Position<input name="position" required maxLength={120} placeholder="e.g. Class representative" /></label>
        <label>Represents<select name="department" defaultValue=""><option value="">Whole college</option>
          {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Basis<select name="basis" required defaultValue="elected"><option value="elected">Elected</option><option value="appointed">Appointed by the office</option></select></label>
        <label>Reason<input name="reason" required maxLength={500} placeholder="e.g. Elected in the class vote on 12 November" /></label>
      </ActionForm>
    </details>}
  </section>;
}

type Issue = { id: string; title: string; state: "open" | "in_progress" | "resolved" | "declined"; supporters: number; created_at: Date };

/** Design Bible row 73: a desk for a student who holds a current representative term. It shows the term's scope and the
 *  representation issues every current student can already read (these carry no department or class, so they are not narrowed). */
export async function RepresentativeDesk({ current, issues }: { current: Scope; issues: readonly Issue[] }) {
  const terms = await myRepresentativeTerms(current);
  if (!terms.length) return null;
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const waiting = issues.filter(issue => issue.state === "open" || issue.state === "in_progress").sort((a, b) => b.supporters - a.supporters).slice(0, 5);
  return <section className="panel stack" aria-labelledby="rep-desk-title">
    <h2 id="rep-desk-title">Your representative desk</h2>
    <ul className="items">{terms.map(term => <li key={term.id}><strong>{term.position}</strong> · for {term.department ?? "the whole college"} · {term.basis === "elected" ? "elected" : "appointed by the office"} · since {when.format(term.started_at)}</li>)}</ul>
    <p className="meta">Issues below are the student representation issues every current student can read. They are raised for students generally, so they are not split by department or class.</p>
    <CountBars title="Student issues by where they stand" unit="issues" rows={[
      { key: "open", label: "Waiting for the office", count: issues.filter(issue => issue.state === "open").length },
      { key: "in_progress", label: "Being worked on", count: issues.filter(issue => issue.state === "in_progress").length },
      { key: "resolved", label: "Resolved", count: issues.filter(issue => issue.state === "resolved").length },
      { key: "declined", label: "Declined", count: issues.filter(issue => issue.state === "declined").length }]} />
    {waiting.length ? <><h3>Most supported open issues</h3>
      <ol className="items">{waiting.map(issue => <li key={issue.id}><a href={`#case-${issue.id}`}>{issue.title}</a> · {issue.supporters} {issue.supporters === 1 ? "student supports" : "students support"} · raised {when.format(new Date(issue.created_at))}</li>)}</ol></>
      : <p className="empty-state">No open student issues right now.</p>}
  </section>;
}
