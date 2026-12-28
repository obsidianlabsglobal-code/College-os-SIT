import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { resourceUseAction } from "../actions/resource-use";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { resourceBuildings, resourceReport, resources, sourceKinds, WHOLE_CAMPUS, type ResourceEntry, type ResourceKey } from "../../lib/resource-use";
import { localeNumberFormat, viewerLocale, localeDateFormat } from "../../lib/locale-format";
import { resourceMonthlyTotals } from "../../lib/sustainability-trend";
import { BuildingBars, ChartGrid, MonthSeries } from "../experience/campus-ops-charts";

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

export const metadata = { title: "Resource use" };

/** OP-017: resource use per building and month, with the source of every figure. The office records; the principal reads. */
export default async function Sustainability({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [report, buildings, places, monthly] = await Promise.all([resourceReport(current, params.month), resourceBuildings(current), workspaces(user.id), resourceMonthlyTotals(current)]);
  if (!report) notFound();
  const timezone = places.find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const day = (d: string) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const query = workspaceQuery(current);
  const office = current.role === "admin";
  const trend = (Object.keys(resources) as ResourceKey[]).map(resource => ({ resource, months: monthly.filter(m => m.resource === resource) })).filter(t => t.months.length > 0);
  const compare = (Object.keys(resources) as ResourceKey[]).map(resource => ({ resource,
    rows: report.totals.filter(t => t.resource === resource && t.building !== WHOLE_CAMPUS).map(t => ({ building: t.building, total: t.total })) })).filter(c => c.rows.length > 1);
  const provenance = (v: ResourceEntry["versions"][number]) => `${sourceKinds[v.source_kind]} ${v.source_ref}, dated ${day(v.read_on)}`;
  return <Chrome user={user} current={current} section="/sustainability">
    <PageHeader title="Resource use" parent={{ href: `/?${query}`, label: "Today" }}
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

    {(trend.length > 0 || compare.length > 0) && <section className="panel stack" aria-labelledby="trend-title">
      <h2 id="trend-title">Month by month</h2>
      <p className="meta">Campus totals for the last {monthly.length ? new Set(monthly.map(m => m.month)).size : 0} recorded months, from the same figures as the report. A month with no figure for a resource is left out, not shown as zero.</p>
      <ChartGrid>{trend.map(t => <MonthSeries key={t.resource} label={resources[t.resource].label} unit={resources[t.resource].unit} months={t.months} current={report.month} />)}</ChartGrid>
      {compare.length > 0 && <>
        <h3>Buildings side by side{report.month ? ` · ${monthLabel(report.month)}` : ""}</h3>
        <ChartGrid>{compare.map(c => <BuildingBars key={c.resource} label={resources[c.resource].label} unit={resources[c.resource].unit} rows={c.rows} />)}</ChartGrid>
        {report.totals.some(t => t.building === WHOLE_CAMPUS) && <p className="meta">Whole-campus figures are not split by building, so they are left out of this comparison.</p>}
      </>}
      <details><summary className="touch">Monthly totals as a table</summary>
        <div className="table-scroll"><table className="standings"><thead><tr><th scope="col">Month</th>{trend.map(t => <th key={t.resource} scope="col">{resources[t.resource].label} ({resources[t.resource].unit})</th>)}</tr></thead>
          <tbody>{[...new Set(monthly.map(m => m.month))].reverse().map(m => <tr key={m}><th scope="row">{monthLabel(m)}</th>
            {trend.map(t => { const v = t.months.find(x => x.month === m); return <td key={t.resource}>{v ? number.format(v.total) : "—"}</td>; })}</tr>)}</tbody></table></div>
      </details>
    </section>}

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
