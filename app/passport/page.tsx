import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { DoneNotice } from "../done-notice";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { passportAction } from "../actions/passport";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { myPassports, passportCandidates, passportLimits, statusLabel } from "../../lib/passport";
import { EvidenceMosaic } from "../experience/learning-charts";
import { Dossier } from "../experience/campus-extra-charts";
import { PrintButton } from "../mentoring/print-button";
import { collegeName } from "../../lib/campus-extra";

const stateLabel = { active: "Active", expired: "Expired", revoked: "Revoked" } as const;
const validity = { 7: "1 week", 30: "30 days", 90: "90 days", 365: "1 year" } as const;

export const metadata = { title: "My achievement passport" };

// INV-012: the student builds a passport from their own verified records, shares the link and can revoke it.
export default async function PassportPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "student") notFound();
  const [candidates, passports, college] = await Promise.all([passportCandidates(current), myPassports(current), collegeName(current)]);
  const printed = new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeZone: "Asia/Kolkata" }).format(new Date());
  const query = workspaceQuery(current);
  return <Chrome user={user} current={current} section="/profile">
    <PageHeader title="Achievement passport" parent={{ href: `/profile?${query}`, label: "My profile" }}
      context="Share records the college has already verified through one link. Anyone with the link can check it without signing in until it expires or you revoke it." />
    <DoneNotice done={params.done} messages={{ revoked: "Passport revoked. The link now shows no records." }} />
    {/* Row 261: a one-page placement dossier of the same verified, still-valid records; printing shows only this sheet. */}
    {candidates.length > 0 && <Dossier name={user.name} college={college} printed={printed} action={<PrintButton />}
      records={candidates.map(c => ({ key: c.value, kind: c.source, title: c.title, detail: c.detail, issuer: c.issuer, when: c.issued_on }))} />}
    <section className="panel stack" aria-labelledby="build-title">
      <h2 id="build-title">Build a passport</h2>
      <EvidenceMosaic title="Your verified records, by type" items={candidates.map(c => ({ key: c.value, kind: c.source, title: c.title, detail: c.detail, issuer: c.issuer, when: c.issued_on }))} />
      {candidates.length ? <ActionForm action={passportAction} context={current} operation="issue" label="Issue passport"
        confirmationTitle="Issue this passport?" confirmationLabel="Issue" confirmation="Anyone with the link will see the records you chose, who issued them and whether each is still valid. You can revoke the link at any time.">
        <input type="hidden" name="request" value={randomUUID()} />
        <label>What is it for?<input name="purpose" required maxLength={120} placeholder="For example, internship application" /></label>
        <fieldset aria-describedby="records-help">
          <legend>Records to include</legend>
          <p className="meta" id="records-help">Choose up to {passportLimits.items}. Only issued certificates, accepted project milestones, published results and played fixtures appear here.</p>
          {candidates.map(c => <label key={c.value} style={{ minHeight: 44 }}>
            <input type="checkbox" name="item" value={c.value} />
            <span>{c.title} <span className="meta">· {c.detail} · {c.issuer} · {c.issued_on}</span></span>
          </label>)}
        </fieldset>
        <label>Link stays valid for<select name="days" defaultValue="30">
          {Object.entries(validity).map(([days, label]) => <option key={days} value={days}>{label}</option>)}</select></label>
        <label style={{ minHeight: 44 }}><input type="checkbox" name="showName" value="yes" /> Show my full name (otherwise initials only)</label>
      </ActionForm> : <p className="empty-state">No verified records yet. Issued certificates, accepted project milestones and published results appear here.</p>}
    </section>
    <section className="panel stack" aria-labelledby="passports-title">
      <h2 id="passports-title">Your passports</h2>
      {passports.length ? <ul className="items">{passports.map(p => <li key={p.id}><article aria-label={`Passport: ${p.purpose}`} className="stack">
        <div className="row spread"><h3>{p.purpose}</h3><span className={p.state === "active" ? "tag" : "tag tag-attention"}>{stateLabel[p.state]}</span></div>
        <p className="meta">Issued {p.created_on} · {p.state === "expired" ? "Expired" : "Valid until"} {p.expires_on} · Checked {p.checks} time{p.checks === 1 ? "" : "s"} · {p.show_name ? "Full name shown" : "Initials shown"}</p>
        <ul className="items">{p.items.map((item, index) => <li key={index}>
          <strong>{item.title}</strong> <span className="meta">· {item.detail} · {item.issuer} · {item.issued_on}</span>{" "}
          <span className={item.status === "valid" ? "tag" : "tag tag-attention"}>{statusLabel[item.status]}</span>
        </li>)}</ul>
        {p.state === "active" && <ActionForm action={passportAction} context={current} operation="revoke" label="Revoke passport" secondary
          confirmationTitle="Revoke this passport?" confirmationLabel="Revoke" confirmation="The link will stop showing your records straight away. This cannot be undone; issue a new passport if you need one later.">
          <input type="hidden" name="passport" value={p.id} /></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No passports yet.</p>}
      <p className="meta">The link is shown once when you issue it. Lost it? Revoke the passport and issue a new one. Issuers keep control: if the office revokes a certificate or a record changes, the passport shows it as revoked or no longer valid.</p>
      <p className="meta"><Link href={`/profile?${query}`}>Back to my profile</Link></p>
    </section>
  </Chrome>;
}
