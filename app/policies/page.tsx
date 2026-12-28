import Link from "next/link";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { policyVersions, publishedPolicies, type SchemeRule } from "../../lib/policies";
import { institutionCatalog } from "../../lib/institution";
import { officeChannels, officeDirectory } from "../../lib/office-directory";
import { studentLifeAction } from "../actions/student-life";
import { viewerLocale } from "../../lib/locale-format";

const schemeText = (rules: SchemeRule[]) => rules.map(r => ` · ${r.scheme} ${r.threshold}%`).join("");
const channelLabel: Record<(typeof officeChannels)[number], string> = { counter: "At the counter", phone: "By phone", email: "By email", request: "Through a NEXUS request" };
const kindLabel = { general: "General", attendance: "Attendance", service: "Office service", integrity: "Academic integrity" };

export const metadata = { title: "Policies and services" };

export default async function Policies({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [published, versions, catalog, offices] = await Promise.all([publishedPolicies(current), policyVersions(current),
    current.role === "admin" ? institutionCatalog(current) : null, officeDirectory(current)]);
  const query = workspaceQuery(current);
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const drafts = versions.filter(v => v.state === "draft");
  return <Chrome user={user} current={current} section="/policies">
    <PageHeader title="Policies and services" parent={{ href: `/?${query}`, label: "Today" }}
      context="Approved institutional policies and office services. Each shows the version in force and when it was approved." />
    {["principal", "hod", "faculty", "admin"].includes(current.role) && <p><Link href={`/approvals/delegated?${query}`}>Delegated approvals</Link></p>}
    {current.role === "principal" && drafts.length > 0 && <section className="panel stack" aria-labelledby="decide-title">
      <h2 id="decide-title">Awaiting your approval</h2>
      {drafts.map(d => <article key={`${d.policy_id}:${d.version}`} aria-label={`${d.title} version ${d.version}`} className="stack">
        <h3>{d.title} · version {d.version}</h3>
        <p className="meta">{kindLabel[d.kind]} · drafted by {d.drafted_by}{d.attendance_threshold !== null && ` · minimum attendance ${d.attendance_threshold}%`}{schemeText(d.scheme_rules)}</p>
        <p style={{ whiteSpace: "pre-wrap" }}>{d.body}</p>
        <ActionForm action={planningAction} context={current} operation="policy-decide" label="Record policy decision">
          <input type="hidden" name="policy" value={d.policy_id} /><input type="hidden" name="version" value={d.version} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="approve">Approve and publish</option><option value="reject">Reject</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>
      </article>)}
    </section>}
    {current.role === "admin" && <section className="panel stack" aria-labelledby="draft-title">
      <h2 id="draft-title">Draft a policy or a new version</h2>
      <p className="meta">The principal approves each version before it is published.</p>
      <ActionForm action={planningAction} context={current} operation="policy-draft" label="Save draft for approval">
        <label>Existing policy (leave empty for a new one)<select name="policy" defaultValue=""><option value="">New policy</option>
          {published.map(p => <option key={p.id} value={p.id}>{p.title} (v{p.version})</option>)}</select></label>
        <label>Title (new policy)<input name="title" maxLength={160} /></label>
        <label>Type (new policy)<select name="kind" defaultValue="general">{Object.entries(kindLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Audience (new policy)<select name="audience" defaultValue="everyone"><option value="everyone">Everyone</option><option value="staff">Staff</option><option value="students">Students</option></select></label>
        <label>Minimum attendance % (attendance policies)<input name="threshold" type="number" min={1} max={100} /></label>
        {catalog && catalog.schemes.length > 0 && <fieldset className="stack"><legend>Scheme minimums (optional, attendance policies)</legend>
          <p className="meta">Leave empty to use the general minimum for that scheme.</p>
          {catalog.schemes.map(sc => <label key={sc.id}>{sc.name} minimum %<input name={`scheme-threshold:${sc.id}`} type="number" min={1} max={100} /></label>)}
        </fieldset>}
        <label>Text<textarea name="body" required maxLength={20000} rows={6} /></label>
      </ActionForm>
      {versions.length > 0 && <ul className="items">{versions.map(v => <li key={`${v.policy_id}:${v.version}`} className="meta">
        {v.title} v{v.version} · {{ draft: "Awaiting principal", approved: "Approved", rejected: "Rejected" }[v.state]}{v.decision_reason && ` · ${v.decision_reason}`}</li>)}</ul>}
    </section>}
    <section className="panel stack" aria-labelledby="offices-title">
      <h2 id="offices-title">Offices and how to reach them</h2>
      <p className="meta">Where each office is, when it is open, what to bring and the way it takes requests.</p>
      {offices.length ? <>
        <ul className="items only-phone">{offices.map(o => <li key={o.id}><article aria-label={o.name} className="stack">
          <div className="row spread"><h3>{o.name}</h3><span className="tag">{channelLabel[o.channel]}</span></div>
          <p className="meta">{o.location} · {o.hours}</p>
          <p>What to bring: {o.requirements}</p>
          <p>{o.channel === "request" ? <Link href={`/requests?${query}`}>{o.contact}</Link> : o.contact}</p>
          {current.role === "admin" && <ActionForm action={studentLifeAction} context={current} operation="office-withdraw" label={`Remove ${o.name}`} secondary>
            <input type="hidden" name="entry" value={o.id} /></ActionForm>}
        </article></li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="College offices">
          <thead><tr><th scope="col">Office</th><th scope="col">Where and when</th><th scope="col">What to bring</th><th scope="col">How to reach it</th>{current.role === "admin" && <th scope="col">Change</th>}</tr></thead>
          <tbody>{offices.map(o => <tr key={o.id}><td>{o.name}</td><td>{o.location} · {o.hours}</td><td>{o.requirements}</td>
            <td>{channelLabel[o.channel]}: {o.channel === "request" ? <Link href={`/requests?${query}`}>{o.contact}</Link> : o.contact}</td>
            {current.role === "admin" && <td><ActionForm action={studentLifeAction} context={current} operation="office-withdraw" label={`Remove ${o.name}`} secondary>
              <input type="hidden" name="entry" value={o.id} /></ActionForm></td>}</tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No offices are listed yet.</p>}
      {current.role === "admin" && <details><summary>Add an office</summary>
        <ActionForm action={studentLifeAction} context={current} operation="office-publish" label="Add office">
          <label>Office name<input name="name" required maxLength={120} /></label>
          <label>Where it is<input name="location" required maxLength={200} placeholder="e.g. Ground floor, Admin block" /></label>
          <label>Hours<input name="hours" required maxLength={120} placeholder="e.g. Mon–Sat, 9:30–16:30" /></label>
          <label>What to bring<textarea name="requirements" required maxLength={1000} /></label>
          <label>How it takes requests<select name="channel" required defaultValue="counter">{officeChannels.map(c => <option key={c} value={c}>{channelLabel[c]}</option>)}</select></label>
          <label>Contact details<input name="contact" required maxLength={200} placeholder="e.g. Counter 2, or 0821-000-0000" /></label>
        </ActionForm>
      </details>}
    </section>
    <section className="panel stack" aria-labelledby="published-title">
      <h2 id="published-title">In force</h2>
      {published.length ? published.map(p => <article key={p.id} aria-label={p.title} className="stack">
        <div className="row spread"><h3>{p.title}</h3><span className="tag">{kindLabel[p.kind]} · v{p.version}</span></div>
        <p className="meta">Approved {when.format(p.approved_at)}{p.attendance_threshold !== null && ` · minimum attendance ${p.attendance_threshold}%`}{schemeText(p.scheme_rules)}</p>
        <p style={{ whiteSpace: "pre-wrap" }}>{p.body}</p>
      </article>) : <p className="empty-state">No policies are published yet.</p>}
    </section>
  </Chrome>;
}
