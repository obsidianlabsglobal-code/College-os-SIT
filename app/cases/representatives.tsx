import Link from "next/link";
import { mentorOptions } from "../../lib/mentoring";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { representativeDepartments, representatives } from "../../lib/student-representatives";
import { studentLifeAction } from "../actions/student-life";
import { ActionForm } from "../forms";
import { viewerLocale } from "../../lib/locale-format";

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
