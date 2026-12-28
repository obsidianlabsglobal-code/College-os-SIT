import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { leadershipAction } from "../actions/leadership";
import { oversightAction } from "../actions/oversight";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { accreditationCriteria, accreditationEvidence, citableCriteria, citableRecords, type Criterion, type Evidence } from "../../lib/accreditation";
import { viewerLocale } from "../../lib/locale-format";
import { EvidenceMatrix } from "../experience/leadership-charts";

const kindLabel: Record<string, string> = { course_outcome: "Approved course outcome", development_record: "Verified development record",
  research_project: "Approved research project", improvement_action: "Completed improvement action" };
const stateLabel: Record<string, string> = { submitted: "Awaiting the principal", approved: "Approved", returned: "Returned" };
const criterionState: Record<Criterion["state"], string> = { proposed: "Awaiting the principal", approved: "Approved", returned: "Returned", retired: "Retired" };
const applies: Record<Criterion["applicability"], string> = { institution: "Whole institution", department: "Each department" };
const label = (c: Pick<Criterion, "framework" | "code" | "title">) => `${c.framework} ${c.code} · ${c.title}`;

export const metadata = { title: "Accreditation evidence" };

/** DH-024 / LE-017: evidence for approved accreditation criteria, each item traced to one record re-read on every visit. */
export default async function Accreditation({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["hod", "admin", "principal"].includes(current.role)) notFound();
  const [items, citable, catalogue, criteria] = await Promise.all([accreditationEvidence(current), citableRecords(current), accreditationCriteria(current), citableCriteria(current)]);
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const principal = current.role === "principal", office = current.role === "admin";
  const listed = catalogue.filter(c => c.state === "approved" || (c.state === "retired" && items.some(e => e.criterion_id === c.id)));
  const loose = [...new Set(items.filter(e => !e.criterion_id).map(e => e.criterion))];
  const waiting = principal ? items.filter(e => e.state === "submitted" && !e.mine) : [];
  const proposals = principal ? catalogue.filter(c => c.state === "proposed" && !c.mine) : [];
  const filing = office ? catalogue.filter(c => c.state === "approved") : [];
  // Row 133: criteria by department, counted from the evidence already read for this page (same scope as the lists below).
  const filed = items.filter(e => e.criterion_id && listed.some(c => c.id === e.criterion_id));
  const columns = [...new Set(filed.map(e => e.department ?? "Institution"))].sort((a, b) => a === "Institution" ? 1 : b === "Institution" ? -1 : a.localeCompare(b));
  const coverage = (criterion: string, column: string) => { const rows = filed.filter(e => e.criterion_id === criterion && (e.department ?? "Institution") === column);
    return { approved: rows.filter(e => e.state === "approved" && e.source_valid).length, total: rows.length }; };
  const source = (e: Evidence) => e.source ? `${kindLabel[e.kind]} · ${e.source}` : `${kindLabel[e.kind]} · record no longer available`;
  const provenance = (e: Evidence) => `${e.verifier ? `Verified by ${e.verifier}` : "Verifier not recorded"}${e.verified_at ? ` on ${when.format(e.verified_at)}` : ""}`;
  const status = (e: Evidence) => <span className={e.state === "returned" || !e.source_valid ? "tag tag-attention" : "tag"}>
    {stateLabel[e.state]}{e.source_valid ? "" : " · record no longer approved"}</span>;
  const evidenceList = (heading: string, rows: Evidence[]) => <>
    <ul className="items only-phone">{rows.map(e => <li key={e.id} className="stack">
      <strong>{e.claim}</strong><span className="meta">{source(e)}</span><span className="meta">{provenance(e)} · {e.department ?? "Institution"}</span>
      <span className="meta">Submitted by {e.submitted_by}{e.decided_by ? ` · ${e.decided_by}: ${e.decision_reason}` : ""}</span>{status(e)}
    </li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={`Evidence for ${heading}`}>
      <thead><tr><th scope="col">What it shows</th><th scope="col">Cited record</th><th scope="col">Provenance</th><th scope="col">Department</th><th scope="col">Decision</th></tr></thead>
      <tbody>{rows.map(e => <tr key={e.id}><td>{e.claim}</td><td>{source(e)}</td><td>{provenance(e)}</td><td>{e.department ?? "Institution"}</td>
        <td>{status(e)}{e.decided_by && <div className="meta">{e.decided_by}: {e.decision_reason}</div>}</td></tr>)}</tbody>
    </table></div></>;
  return <Chrome user={user} current={current} section="/accreditation">
    <PageHeader title="Accreditation evidence" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context="Evidence is filed under criteria the principal has approved. Each item cites one approved record, checked again every time this page opens." />
    {office && <section className="panel stack" aria-labelledby="propose-title">
      <h2 id="propose-title">Propose a criterion</h2>
      <ActionForm action={oversightAction} context={current} operation="criterion-propose" label="Send to the principal">
        <label>Framework<input name="framework" required maxLength={80} /></label>
        <label>Code<input name="code" required maxLength={20} /></label>
        <label>Criterion title<input name="title" required maxLength={160} /></label>
        <label>What it asks for<textarea name="description" required maxLength={1000} /></label>
        <label>Applies to<select name="applicability" defaultValue="department"><option value="department">Each department</option><option value="institution">Whole institution</option></select></label>
      </ActionForm>
    </section>}
    {proposals.length > 0 && <section className="panel stack" aria-labelledby="proposals-title">
      <h2 id="proposals-title">Criteria awaiting your decision</h2>
      <ul className="items">{proposals.map(c => <li key={c.id} id={`item-${c.id}`}><article className="stack" aria-label={`Decide ${label(c)}`}>
        <h3>{label(c)}</h3><p>{c.description}</p><p className="meta">{applies[c.applicability]} · Proposed by {c.proposed_by}</p>
        <ActionForm action={oversightAction} context={current} operation="criterion-decide" label="Record decision">
          <input type="hidden" name="criterion" value={c.id} />
          <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve</option><option value="return">Return</option></select></label>
          <label>Reason (needed to return)<input name="reason" maxLength={500} /></label>
        </ActionForm>
      </article></li>)}</ul>
    </section>}
    <section className="panel stack" aria-labelledby="catalogue-title">
      <h2 id="catalogue-title">Criteria catalogue</h2>
      {catalogue.length ? <>
        <ul className="items only-phone">{catalogue.map(c => <li key={c.id} className="stack"><strong>{label(c)}</strong>
          <span className="meta">{applies[c.applicability]} · {criterionState[c.state]}{c.retire_reason ? ` · ${c.retire_reason}` : c.decision_reason ? ` · ${c.decision_reason}` : ""}</span></li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Criteria catalogue">
          <thead><tr><th scope="col">Framework</th><th scope="col">Code</th><th scope="col">Criterion</th><th scope="col">Applies to</th><th scope="col">Status</th></tr></thead>
          <tbody>{catalogue.map(c => <tr key={c.id}><td>{c.framework}</td><td>{c.code}</td><td>{c.title}</td><td>{applies[c.applicability]}</td>
            <td><span className={c.state === "approved" ? "tag" : "tag tag-attention"}>{criterionState[c.state]}</span>
              {(c.retire_reason || c.decision_reason) && <div className="meta">{c.retired_by ?? c.decided_by}: {c.retire_reason ?? c.decision_reason}</div>}</td></tr>)}</tbody>
        </table></div></> : <p className="empty-state">No criteria in the catalogue yet.</p>}
    </section>
    {criteria.length > 0 && citable.length > 0 && <section className="panel stack" aria-labelledby="cite-title">
      <h2 id="cite-title">Cite a record</h2>
      <p className="meta">{current.role === "hod" ? "Records of your department that are already approved or verified, against a department-level criterion." : "Approved or verified records from any department."} The principal approves or returns each item.</p>
      <ActionForm action={leadershipAction} context={current} operation="evidence-submit" label="Submit evidence">
        <label>Criterion<select name="criterion" required defaultValue=""><option value="" disabled>Choose</option>
          {criteria.map(c => <option key={c.id} value={c.id}>{label(c)}</option>)}</select></label>
        <label>What this record shows<textarea name="claim" required maxLength={1000} /></label>
        <label>Record<select name="source" required defaultValue=""><option value="" disabled>Choose</option>
          {citable.map(c => <option key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>{kindLabel[c.kind]} · {c.title}{c.department ? ` · ${c.department}` : ""}</option>)}</select></label>
      </ActionForm>
    </section>}
    {waiting.length > 0 && <section className="panel stack" aria-labelledby="waiting-title">
      <h2 id="waiting-title">Awaiting your decision</h2>
      <ul className="items">{waiting.map(e => <li key={e.id} id={`item-${e.id}`}><article className="stack" aria-label={`${e.criterion} · ${e.source ?? "record"}`}>
        <h3>{e.criterion}</h3><p>{e.claim}</p>
        <p className="meta">{source(e)} · {provenance(e)} · {e.department ?? "Institution"} · Submitted by {e.submitted_by}</p>{status(e)}
        {!e.criterion_id && <p className="meta">Not yet filed under an approved criterion.</p>}
        <ActionForm action={leadershipAction} context={current} operation="evidence-decide" label="Record decision">
          <input type="hidden" name="evidence" value={e.id} />
          <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve</option><option value="return">Return</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>
      </article></li>)}</ul>
    </section>}
    {filed.length > 0 && <section className="panel stack" aria-labelledby="coverage-title">
      <h2 id="coverage-title">Evidence coverage</h2>
      <EvidenceMatrix title="Evidence matrix: criteria by department" columns={columns} cell={coverage}
        criteria={listed.map(c => ({ key: c.id, label: `${c.framework} ${c.code}${c.state === "retired" ? " (retired)" : ""}` }))} />
    </section>}
    {listed.map((c, n) => { const rows = items.filter(e => e.criterion_id === c.id); const ok = rows.filter(e => e.state === "approved" && e.source_valid).length;
      return <section key={c.id} className="panel stack" aria-labelledby={`criterion-${n}`}>
        <h2 id={`criterion-${n}`}>{label(c)}</h2>
        <p>{c.description}</p>
        <p className="meta">{applies[c.applicability]}{c.state === "retired" ? " · Retired" : ""} · {rows.length ? `${ok} of ${rows.length} items approved with a record still approved.` : "No evidence yet."}</p>
        {ok === 0 && c.state === "approved" && <p><span className="tag tag-attention">No approved evidence yet</span></p>}
        {rows.length > 0 && evidenceList(label(c), rows)}
      </section>; })}
    {loose.length > 0 && <section className="panel stack" aria-labelledby="loose-title">
      <h2 id="loose-title">Not yet catalogued</h2>
      <p className="meta">Evidence recorded before the criteria catalogue, under its original wording. {office ? "File each item under an approved criterion." : "The office files these under approved criteria."}</p>
      {loose.map(text => { const rows = items.filter(e => !e.criterion_id && e.criterion === text); return <section key={text} className="stack" aria-label={text}>
        <h3>{text}</h3>{evidenceList(text, rows)}
        {filing.length > 0 && rows.map(e => <details key={e.id}><summary className="touch">File “{e.claim.slice(0, 60)}” under a criterion</summary>
          <ActionForm action={oversightAction} context={current} operation="evidence-file" label="File evidence">
            <input type="hidden" name="evidence" value={e.id} />
            <label>Approved criterion<select name="criterion" required defaultValue=""><option value="" disabled>Choose</option>
              {filing.map(c => <option key={c.id} value={c.id}>{label(c)}</option>)}</select></label>
          </ActionForm></details>)}
      </section>; })}
    </section>}
    {!listed.length && !loose.length && <section className="panel"><p>No accreditation evidence yet.</p></section>}
    {principal && listed.some(c => c.state === "approved") && <section className="panel stack" aria-labelledby="retire-title">
      <h2 id="retire-title">Retire a criterion</h2>
      <p className="meta">A retired criterion takes no new evidence; evidence already filed under it stays visible.</p>
      <ActionForm action={oversightAction} context={current} operation="criterion-decide" label="Retire criterion">
        <input type="hidden" name="decision" value="retire" />
        <label>Criterion<select name="criterion" required defaultValue=""><option value="" disabled>Choose</option>
          {listed.filter(c => c.state === "approved").map(c => <option key={c.id} value={c.id}>{label(c)}</option>)}</select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
      </ActionForm>
    </section>}
  </Chrome>;
}
