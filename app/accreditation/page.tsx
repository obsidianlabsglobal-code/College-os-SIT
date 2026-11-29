import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { leadershipAction } from "../actions/leadership";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { accreditationEvidence, citableRecords, type Evidence } from "../../lib/accreditation";

const kindLabel: Record<string, string> = { course_outcome: "Approved course outcome", development_record: "Verified development record",
  research_project: "Approved research project", improvement_action: "Completed improvement action" };
const stateLabel: Record<string, string> = { submitted: "Awaiting the principal", approved: "Approved", returned: "Returned" };

/** DH-024 / LE-017: evidence for accreditation criteria, each item traced to one record re-read on every visit. */
export default async function Accreditation({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["hod", "admin", "principal"].includes(current.role)) notFound();
  const [items, citable] = await Promise.all([accreditationEvidence(current), citableRecords(current)]);
  const when = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const criteria = [...new Set(items.map(e => e.criterion))];
  const waiting = current.role === "principal" ? items.filter(e => e.state === "submitted" && !e.mine) : [];
  const source = (e: Evidence) => e.source ? `${kindLabel[e.kind]} · ${e.source}` : `${kindLabel[e.kind]} · record no longer available`;
  const provenance = (e: Evidence) => `${e.verifier ? `Verified by ${e.verifier}` : "Verifier not recorded"}${e.verified_at ? ` on ${when.format(e.verified_at)}` : ""}`;
  const status = (e: Evidence) => <span className={e.state === "returned" || !e.source_valid ? "tag tag-attention" : "tag"}>
    {stateLabel[e.state]}{e.source_valid ? "" : " · record no longer approved"}</span>;
  return <Chrome user={user} current={current} section="/accreditation">
    <PageHeader title="Accreditation evidence" parent={{ href: `/?${workspaceQuery(current)}`, label: "Workspace" }}
      context="Each item cites one approved record. The record is checked again every time this page opens, so a later change shows here." />
    {citable.length > 0 && <section className="panel stack" aria-labelledby="cite-title">
      <h2 id="cite-title">Cite a record</h2>
      <p className="meta">{current.role === "hod" ? "Records of your department that are already approved or verified." : "Approved or verified records from any department."} The principal approves or returns each item.</p>
      <ActionForm action={leadershipAction} context={current} operation="evidence-submit" label="Submit evidence">
        <label>Criterion<input name="criterion" required maxLength={160} list="criteria" /></label>
        <datalist id="criteria">{criteria.map(c => <option key={c} value={c} />)}</datalist>
        <label>What this record shows<textarea name="claim" required maxLength={1000} /></label>
        <label>Record<select name="source" required defaultValue=""><option value="" disabled>Choose</option>
          {citable.map(c => <option key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>{kindLabel[c.kind]} · {c.title}{c.department ? ` · ${c.department}` : ""}</option>)}</select></label>
      </ActionForm>
    </section>}
    {waiting.length > 0 && <section className="panel stack" aria-labelledby="waiting-title">
      <h2 id="waiting-title">Awaiting your decision</h2>
      <ul className="items">{waiting.map(e => <li key={e.id}><article className="stack" aria-label={`${e.criterion} · ${e.source ?? "record"}`}>
        <h3>{e.criterion}</h3><p>{e.claim}</p>
        <p className="meta">{source(e)} · {provenance(e)} · {e.department ?? "Institution"} · Submitted by {e.submitted_by}</p>{status(e)}
        <ActionForm action={leadershipAction} context={current} operation="evidence-decide" label="Record decision">
          <input type="hidden" name="evidence" value={e.id} />
          <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve</option><option value="return">Return</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>
      </article></li>)}</ul>
    </section>}
    {criteria.length ? criteria.map((c, n) => { const rows = items.filter(e => e.criterion === c); return <section key={c} className="panel stack" aria-labelledby={`criterion-${n}`}>
      <h2 id={`criterion-${n}`}>{c}</h2>
      <p className="meta">{rows.filter(e => e.state === "approved" && e.source_valid).length} of {rows.length} items approved with a record still approved.</p>
      <ul className="items only-phone">{rows.map(e => <li key={e.id} className="stack">
        <strong>{e.claim}</strong><span className="meta">{source(e)}</span><span className="meta">{provenance(e)} · {e.department ?? "Institution"}</span>
        <span className="meta">Submitted by {e.submitted_by}{e.decided_by ? ` · ${e.decided_by}: ${e.decision_reason}` : ""}</span>{status(e)}
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label={`Evidence for ${c}`}>
        <thead><tr><th scope="col">What it shows</th><th scope="col">Cited record</th><th scope="col">Provenance</th><th scope="col">Department</th><th scope="col">Decision</th></tr></thead>
        <tbody>{rows.map(e => <tr key={e.id}><td>{e.claim}</td><td>{source(e)}</td><td>{provenance(e)}</td><td>{e.department ?? "Institution"}</td>
          <td>{status(e)}{e.decided_by && <div className="meta">{e.decided_by}: {e.decision_reason}</div>}</td></tr>)}</tbody>
      </table></div>
    </section>; }) : <section className="panel"><p>No accreditation evidence yet.</p></section>}
  </Chrome>;
}
