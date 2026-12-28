import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { ActionForm } from "../../forms";
import { credentialCheckAction } from "../../actions/credential-checks";
import { WorkflowError } from "../../../lib/assignments";
import { kindLabel } from "../../../lib/certificates";
import { checkCredential, credentialChecks, outcomeLabel, resultLabel, type Provenance } from "../../../lib/credential-verification";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { localeDateFormat } from "../../../lib/locale-format";

const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const hidden = (name: string, value: string | undefined) => value ? <input type="hidden" name={name} value={value} /> : null;
const fields = ["code", "holder", "issuer", "kind", "issued", "text", "requested"] as const;

export const metadata = { title: "Credential checks" };

// CR-025: the office checks a presented credential's issuer, issue record and evidence, then records an outcome.
export default async function CredentialVerification({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin") notFound();
  const query = workspaceQuery(current);
  const given = Object.fromEntries(fields.map(f => [f, (params[f] ?? "").slice(0, f === "text" ? 3000 : 200)])) as Record<(typeof fields)[number], string>;
  let result: Provenance | null = null, error: string | null = null;
  if (given.code) {
    try {
      result = await checkCredential(current, { code: given.code, holder: given.holder, issuer: given.issuer, kind: given.kind || undefined,
        issuedOn: given.issued || undefined, text: given.text || undefined, requestedBy: given.requested || undefined });
    } catch (e) {
      if (e instanceof WorkflowError) error = e.message;
      else if (e instanceof z.ZodError) error = e.issues[0]?.message?.startsWith("Enter") ? e.issues[0].message : "Fill in the code, the holder's name and the issuing college as printed on the copy.";
      else throw e;
    }
  }
  const recent = await credentialChecks(current);
  const context = { institution: current.institution, role: current.role };
  return <Chrome user={user} current={current} section="/certificates">
    <PageHeader title="Credential checks" parent={{ href: `/certificates?${query}`, label: "Certificates" }}
      context="Check a certificate someone presents against the issue record: who issued it, the record of issue, the evidence it was drafted from and whether its text has changed. You record the outcome; nothing is decided automatically." />
    <section className="panel stack" aria-labelledby="check-title">
      <h2 id="check-title">Check a presented certificate</h2>
      <form method="get" className="form" action="/certificates/verification">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>Verification code<input name="code" required maxLength={12} defaultValue={given.code} autoComplete="off" /></label>
        <label>Holder’s name as printed<input name="holder" required maxLength={120} defaultValue={given.holder} /></label>
        <label>Issuing college as printed<input name="issuer" required maxLength={160} defaultValue={given.issuer} /></label>
        <label>Certificate type (optional)<select name="kind" defaultValue={given.kind}><option value="">Not stated</option>
          {Object.entries(kindLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Issue date as printed (optional)<input name="issued" type="date" defaultValue={given.issued} /></label>
        <label>Text of the copy (optional)<textarea name="text" maxLength={3000} rows={5} defaultValue={given.text} /></label>
        <label>Who asked for the check (optional)<input name="requested" maxLength={200} defaultValue={given.requested} /></label>
        <div><button className="button">Run checks</button></div>
      </form>
    </section>
    {error && <section className="panel"><p className="error" role="alert">{error}</p></section>}
    {result && <section className="panel stack" id="result" aria-labelledby="result-title">
      <h2 id="result-title">{result.failed ? `${result.failed} check${result.failed === 1 ? "" : "s"} flagged` : "No check flagged"}</h2>
      <p className="meta">{result.found === "here" ? "Issued by this college." : result.found === "other" ? `Issued by ${result.issuer}.` : "Not found in NEXUS."}</p>
      <ul className="items">{result.checks.map(c => <li key={c.label} className="row spread">
        <span><strong>{c.label}</strong><br /><span className="meta">{c.detail}</span></span>
        <span className={c.result === "fail" ? "tag tag-attention" : "tag"}>{resultLabel[c.result]}</span>
      </li>)}</ul>
      <ActionForm action={credentialCheckAction} context={context} label="Record outcome">
        {fields.map(f => <span key={f}>{hidden(f, given[f] || undefined)}</span>)}
        <label>Outcome<select name="outcome" required defaultValue=""><option value="" disabled>Choose</option>
          {(Object.keys(outcomeLabel) as (keyof typeof outcomeLabel)[]).filter(o => o !== "authentic" || !result.failed).map(o => <option key={o} value={o}>{outcomeLabel[o]}</option>)}</select></label>
        <label>Note<textarea name="note" required maxLength={1000} rows={3} /></label>
      </ActionForm>
      {result.failed > 0 && <p className="meta">A credential with a flagged check cannot be recorded as authentic.</p>}
    </section>}
    <section className="panel stack" aria-labelledby="recent-title">
      <h2 id="recent-title">Recorded checks</h2>
      {recent.length ? <>
        <ul className="items only-phone">{recent.map(r => <li key={r.id} className="stack">
          <div className="row spread"><strong>{r.holder}</strong><span className={r.failed ? "tag tag-attention" : "tag"}>{outcomeLabel[r.outcome]}</span></div>
          <p className="meta">{r.issuer} · {when.format(r.checked_at)} · by {r.checked_by}{r.failed ? ` · ${r.failed} flagged` : ""}{r.requested_by && ` · asked by ${r.requested_by}`}</p>
          <p className="prose-text">{r.note}</p>
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Recorded credential checks">
          <thead><tr><th scope="col">Holder</th><th scope="col">Issuer</th><th scope="col">Outcome</th><th scope="col">Flagged</th><th scope="col">Checked</th><th scope="col">Note</th></tr></thead>
          <tbody>{recent.map(r => <tr key={r.id}><td>{r.holder}</td><td>{r.issuer}</td><td>{outcomeLabel[r.outcome]}</td><td>{r.failed}</td>
            <td>{when.format(r.checked_at)} by {r.checked_by}</td><td>{r.note}</td></tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No checks recorded yet.</p>}
      <p><Link href={`/certificates?${query}`}>Back to certificates</Link></p>
    </section>
  </Chrome>;
}
