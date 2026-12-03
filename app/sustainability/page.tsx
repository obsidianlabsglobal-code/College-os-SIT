import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { resourceUseAction } from "../actions/resource-use";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { resourceBuildings, resourceReport, resources, sourceKinds, type ResourceEntry } from "../../lib/resource-use";
import { localeNumberFormat, viewerLocale } from "../../lib/locale-format";

const monthLabel = (m: string) => new Intl.DateTimeFormat(viewerLocale(), { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const number = localeNumberFormat({ maximumFractionDigits: 2 });

function SourceFields({ prior }: { prior?: ResourceEntry["versions"][number] }) {
  return <>
    <label>Figure<input name="quantity" type="number" min={0} step={0.01} inputMode="decimal" required defaultValue={prior?.quantity} /></label>
    <label>Source<select name="source_kind" required defaultValue={prior?.source_kind ?? "meter"}>{Object.entries(sourceKinds).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
    <label>Meter number or bill reference<input name="source_ref" required maxLength={120} defaultValue={prior?.source_ref} /></label>
    <label>Reading or bill date<input name="read_on" type="date" required defaultValue={prior?.read_on} /></label>
  </>;
}

/** OP-017: resource use per building and month, with the source of every figure. The office records; the principal reads. */
export default async function Sustainability({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [report, buildings, places] = await Promise.all([resourceReport(current, params.month), resourceBuildings(current), workspaces(user.id)]);
  if (!report) notFound();
  const timezone = places.find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const day = (d: string) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const query = workspaceQuery(current);
  const office = current.role === "admin";
  const provenance = (v: ResourceEntry["versions"][number]) => `${sourceKinds[v.source_kind]} ${v.source_ref}, dated ${day(v.read_on)}`;
  return <Chrome user={user} current={current} section="/sustainability">
    <PageHeader title="Resource use" parent={{ href: `/?${query}`, label: "Workspace" }}
      context="Electricity, water, fuel and waste per building and month. Every figure names its source, its date and who recorded it; a correction is a new version with a reason, and earlier versions stay visible." />

    {office && <section className="panel stack" aria-labelledby="record-title">
      <h2 id="record-title">Record a figure</h2>
      <ActionForm action={resourceUseAction} context={current} operation="resource-record" label="Record figure">
        <label>Building<select name="building" required defaultValue={buildings[0]}>{buildings.map(b => <option key={b} value={b}>{b}</option>)}</select></label>
        <label>Month<input name="month" type="month" required /></label>
        <label>Resource<select name="resource" required defaultValue="electricity">{Object.entries(resources).map(([v, r]) => <option key={v} value={v}>{r.label} ({r.unit})</option>)}</select></label>
        <SourceFields />
      </ActionForm>
    </section>}

    <section className="panel stack" aria-labelledby="report-title">
      <h2 id="report-title">{report.month ? `Report for ${monthLabel(report.month)}` : "Report"}</h2>
      {report.months.length > 1 && <nav aria-label="Month" className="row">{report.months.map(m =>
        <Link key={m} href={`/sustainability?${query}&month=${m}`} aria-current={m === report.month ? "page" : undefined}>{monthLabel(m)}</Link>)}</nav>}
      {report.campus.length ? <dl className="metrics" aria-label="Campus totals">{report.campus.map(c => <div key={c.resource}>
        <dt>{resources[c.resource].label}</dt><dd>{number.format(c.total)} {resources[c.resource].unit}</dd></div>)}</dl>
        : <p className="empty-state">No figures recorded{report.month ? " for this month" : " yet"}.</p>}
      <p className="meta">Each total is the sum of the latest version of the entries listed under it.</p>
    </section>

    {report.totals.map(t => <section key={`${t.building}|${t.resource}`} className="panel stack" aria-label={`${t.building} ${resources[t.resource].label}`}>
      <div className="row spread"><h2>{t.building} · {resources[t.resource].label}</h2>
        <span className="tag">{number.format(t.total)} {resources[t.resource].unit} from {t.entries.length} entr{t.entries.length === 1 ? "y" : "ies"}</span></div>
      <ul className="items">{t.entries.map(e => { const [latest, ...earlier] = e.versions;
        return <li key={e.id}><article className="stack" aria-label={`Entry ${latest.source_ref}`}>
          <strong>{number.format(latest.quantity)} {resources[e.resource].unit} · {provenance(latest)}</strong>
          <span className="meta">Recorded by {latest.recorded_by} on {when.format(latest.recorded_at)} · version {latest.version}{latest.reason ? ` · corrected: ${latest.reason}` : ""}</span>
          {earlier.length > 0 && <details><summary className="touch">Earlier versions ({earlier.length})</summary>
            <ul>{earlier.map(v => <li key={v.version}>Version {v.version}: {number.format(v.quantity)} {resources[e.resource].unit} · {provenance(v)} · recorded by {v.recorded_by} on {when.format(v.recorded_at)}{v.reason ? ` · ${v.reason}` : ""}</li>)}</ul>
          </details>}
          {office && <details><summary className="touch">Correct this figure</summary>
            <ActionForm action={resourceUseAction} context={current} operation="resource-correct" label="Record correction">
              <input type="hidden" name="entry" value={e.id} /><input type="hidden" name="version" value={latest.version} />
              <SourceFields prior={latest} />
              <label>Reason for the correction<input name="reason" required maxLength={500} /></label>
            </ActionForm></details>}
        </article></li>; })}</ul>
    </section>)}
  </Chrome>;
}
