import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { TemplatePreview } from "../experience/services-charts";
import { certificateStudents, certificates, kindLabel } from "../../lib/certificates";
import { myCredentialStatus, outcomeLabel } from "../../lib/credential-verification";
import { viewerLocale } from "../../lib/locale-format";

export const metadata = { title: "Certificates" };

export default async function Certificates({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin" && current.role !== "student") notFound();
  const [rows, students, status] = await Promise.all([certificates(current), certificateStudents(current), myCredentialStatus(current)]);
  const query = workspaceQuery(current);
  const college = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.name ?? "";
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  return <Chrome user={user} current={current} section="/certificates">
    <PageHeader title="Certificates" parent={{ href: `/?${query}`, label: "Today" }}
      context={current.role === "admin" ? "Drafts are prepared from current records and list their sources. Issuing creates a verification code anyone can check at /verify."
        : "Certificates the office has issued to you. Share the verification code with whoever needs to confirm it."} />
    {current.role === "admin" && <p><Link className="button secondary" href={`/certificates/verification?${query}`}>Check a presented certificate</Link></p>}
    {current.role === "admin" && <section className="panel stack" aria-labelledby="draft-title">
      <h2 id="draft-title">Prepare a certificate</h2>
      <ActionForm action={planningAction} context={current} operation="certificate-draft" label="Prepare draft">
        <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose</option>{students.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Type<select name="kind" defaultValue="bonafide">{Object.entries(kindLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </ActionForm>
    </section>}
    <section className="panel stack" aria-labelledby="list-title">
      <h2 id="list-title">{current.role === "admin" ? "All certificates" : "Issued to you"}</h2>
      {rows.length ? <ul className="items">{rows.map(c => <li key={c.id} id={`certificate-${c.id}`}><article aria-label={`${kindLabel[c.kind]} for ${c.student}`} className="stack">
        <div className="row spread"><h3>{kindLabel[c.kind]} · {c.student}</h3><span className={c.state === "draft" ? "tag tag-attention" : "tag"}>
          {c.state === "draft" ? "Draft" : c.state === "issued" ? `Issued ${c.issued_at ? when.format(c.issued_at) : ""}` : "Revoked"}</span></div>
        {/* Row 155: the stored text shown the way the issued certificate reads. */}
        <TemplatePreview college={college} heading={`${kindLabel[c.kind]} certificate`} body={c.body}
          stamp={c.state === "draft" ? "Draft · not issued" : c.state === "issued" ? "Issued" : "Revoked"} tone={c.state === "draft" ? "draft" : c.state === "issued" ? "final" : "void"}
          footer={c.state === "draft" ? "Not issued yet, so it has no verification code." : c.state === "issued" ? "Anyone can check it at /verify with the code below." : "A check at /verify shows it as revoked."} />
        {c.verification_code && <p className="meta">Verification code <strong>{c.verification_code}</strong></p>}
        {current.role === "admin" && c.request_id && <p className="meta">Prepared from the student&apos;s request.{c.state === "draft" ? " Issuing it marks that request resolved and tells the student." : ""}</p>}
        {c.state !== "draft" && <p><Link className="button secondary" href={`/certificates/${c.id}?${query}`}>Open printable copy</Link></p>}
        {c.revoke_reason && <p className="meta">Revoked: {c.revoke_reason}</p>}
        {status.get(c.id) && (s => <p className="meta">{s.integrity === "changed" ? "Its stored text has changed since it was issued. Ask the office to look into it." : s.integrity === "unchanged" ? "Text unchanged since issue." : "No fingerprint was recorded at issue."}
          {s.checks ? ` Checked by the office ${s.checks} time${s.checks === 1 ? "" : "s"}; latest ${when.format(s.latest!.checked_at)}: ${outcomeLabel[s.latest!.outcome].toLowerCase()}.` : " Not checked by the office yet."}</p>)(status.get(c.id)!)}
        {current.role === "admin" && <details><summary>Sources ({c.sources.length})</summary><p className="meta">{c.sources.join(" · ") || "None"}</p></details>}
        {current.role === "admin" && c.state === "draft" && (!c.request_id || c.request_open) && <ActionForm action={planningAction} context={current} operation="certificate-issue" label="Issue certificate"
          confirmationTitle="Issue certificate" confirmationLabel="Issue" confirmation={`This becomes an official, verifiable certificate. Check the text and sources first.${c.request_id ? " The student's request is marked resolved and they are told in the app." : ""}`}>
          <input type="hidden" name="certificate" value={c.id} /></ActionForm>}
        {current.role === "admin" && c.state === "issued" && <details><summary>Revoke</summary>
          <ActionForm action={planningAction} context={current} operation="certificate-revoke" label="Revoke certificate" secondary>
            <input type="hidden" name="certificate" value={c.id} /><label>Reason<input name="reason" required maxLength={500} /></label></ActionForm></details>}
      </article></li>)}</ul> : <p className="empty-state">No certificates yet.</p>}
    </section>
  </Chrome>;
}
