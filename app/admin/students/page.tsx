import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { correctRecordAction, nameCorrectionAction } from "../../actions/onboarding";
import { recordOpened } from "../../../lib/record-access";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { findStudents, pendingNameCorrections, studentRecord } from "../../../lib/student-records";
import { localeDateFormat } from "../../../lib/locale-format";

const fieldLabel: Record<string, string> = { usn: "USN", semester: "Semester", phone: "Phone" };
const nameState: Record<string, string> = { requested: "Waiting for a decision", approved: "Approved", rejected: "Rejected" };

export const metadata = { title: "Student records" };

export default async function StudentRecords({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin") notFound();
  const query = workspaceQuery(current);
  const q = (params.q ?? "").trim().slice(0, 80);
  const [found, chosen, waiting] = await Promise.all([q.length >= 2 ? findStudents(current, q) : [], params.student ? studentRecord(current, params.student) : null,
    pendingNameCorrections(current)]);
  await recordOpened(current, "details", [chosen?.account_id]);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  return <Chrome user={user} current={current} section="/admin">
    <PageHeader title="Student records" parent={{ href: `/admin?${query}`, label: "College setup" }}
      context="Find a student by name, email or USN. Corrections need a reason and keep the previous value." />
    <section className="panel stack" aria-labelledby="export-title">
      <h2 id="export-title">Download for other college systems</h2>
      <p className="meta">Spreadsheet files (CSV) of active students. Each download is recorded in the audit log. Keep the files on college systems only.</p>
      <div className="row"><a className="button secondary" href={`/records/export?${query}&kind=students`} download>Download student list</a>
        <a className="button secondary" href={`/records/export?${query}&kind=attendance`} download>Download attendance by student</a></div>
    </section>
    <section className="panel stack" aria-labelledby="find-title">
      <h2 id="find-title" className="sr-only">Find a student</h2>
      <form method="get" className="row"><input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>Name, email or USN<input type="search" name="q" minLength={2} maxLength={80} defaultValue={q} required /></label><button className="button">Find</button></form>
      {q.length >= 2 && (found.length ? <ul className="items">{found.map(s => <li key={s.account_id}>
        <Link href={`/admin/students?${query}&q=${encodeURIComponent(q)}&student=${s.account_id}`}>{s.name}</Link> · {s.usn ?? "no USN"} · {s.sections.join(", ") || "no current section"}{s.current ? "" : " · former student"}
      </li>)}</ul> : <p className="empty-state">No student matches.</p>)}
    </section>
    {waiting.length > 0 && <section className="panel stack" aria-labelledby="names-title">
      <h2 id="names-title">Name corrections waiting for a decision</h2>
      <p className="meta">A different office member from the one who asked, or the principal, approves or rejects each one.</p>
      <ul className="items">{waiting.map(n => <li key={n.id} id={`item-${n.id}`}><article aria-label={`Name correction for ${n.student}`} className="stack">
        <p><strong>{n.old_name}</strong> → <strong>{n.new_name}</strong></p>
        <p className="meta">{n.reason} · asked by {n.requested_by} · {when.format(n.requested_at)}</p>
        {n.mine ? <p className="meta">You asked for this, so someone else decides it.</p> :
          <ActionForm action={nameCorrectionAction} context={current} operation="name-decide" label="Record name decision">
            <input type="hidden" name="correction" value={n.id} />
            <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option><option value="approve">Approve</option><option value="reject">Reject</option></select></label>
            <label>Reason<input name="reason" required maxLength={300} /></label>
          </ActionForm>}
      </article></li>)}</ul>
    </section>}
    {chosen && <section className="panel stack" aria-labelledby="record-title">
      <h2 id="record-title">{chosen.name}</h2>
      {chosen.name !== chosen.account_name && <p className="meta">Sign-in name: {chosen.account_name}. The corrected name is used on this college’s records.</p>}
      <dl className="metrics">
        <div><dt>Email</dt><dd>{chosen.email}</dd></div><div><dt>USN</dt><dd>{chosen.usn ?? "—"}</dd></div>
        <div><dt>Semester</dt><dd>{chosen.semester ?? "—"}</dd></div><div><dt>Phone</dt><dd>{chosen.phone ?? "—"}</dd></div>
      </dl>
      <p className="meta">Sections: {chosen.sections.join(", ") || "none current"} · {chosen.current ? "Current student" : "Former student"} · Privacy notice {chosen.consented ? "accepted" : "not accepted"}</p>
      <details><summary>Correct a detail</summary>
        <ActionForm action={correctRecordAction} context={current} label="Save correction">
          <input type="hidden" name="account" value={chosen.account_id} />
          <label>Detail<select name="field" defaultValue="usn">{Object.entries(fieldLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Correct value<input name="value" required maxLength={30} /></label>
          <label>Reason<input name="reason" required maxLength={300} placeholder="e.g. USN typed wrongly at sign-up" /></label>
        </ActionForm></details>
      <details><summary>Correct the name on college records</summary>
        <p className="meta">The correction waits for a second office member or the principal. The person’s sign-in name, shared with other colleges, does not change.</p>
        <ActionForm action={nameCorrectionAction} context={current} operation="name-request" label="Request name correction">
          <input type="hidden" name="account" value={chosen.account_id} />
          <label>Correct name<input name="name" required minLength={2} maxLength={120} /></label>
          <label>Reason<input name="reason" required maxLength={300} placeholder="e.g. spelling on the admission letter" /></label>
        </ActionForm></details>
      {chosen.names.length > 0 && <><h3>Name corrections</h3>
        <ul className="items">{chosen.names.map(n => <li key={n.id}>{n.old_name} → {n.new_name} · {nameState[n.state]} · {n.reason} · asked by {n.requested_by}
          {n.decided_by ? ` · decided by ${n.decided_by}${n.decision_reason ? `: ${n.decision_reason}` : ""}` : ""} · {when.format(n.requested_at)}</li>)}</ul></>}
      <h3>History</h3>
      {chosen.history.length ? <ul className="items">{chosen.history.map((h, i) => <li key={i}>{fieldLabel[h.field]}: {h.old_value ?? "—"} → {h.new_value ?? "—"} · {h.reason} · {h.by} · {when.format(h.changed_at)}</li>)}</ul>
        : <p className="meta">No corrections yet.</p>}
    </section>}
  </Chrome>;
}
