import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { ActionForm } from "../../forms";
import { innovationAction } from "../../actions/innovation";
import { deciders, findExperiment, measurement, measurements, participation } from "../../../lib/innovation/runtime";
import type { AgentField, FieldOption } from "../../../lib/aura/catalog/types";
import type { Metric } from "../../../lib/innovation/types";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { DoneNotice } from "../../done-notice";
import { localeDateFormat } from "../../../lib/locale-format";
import { ComparePairs, Constellation, Funnel, Loop, River } from "../../experience/leadership-charts";

const time = (value: Date) => localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(value);
const show = (metric: Metric) => metric.value === null ? "Not measurable yet" : `${Number.isInteger(metric.value) ? metric.value : metric.value.toFixed(1)}${metric.unit ? ` ${metric.unit}` : ""}`;
const link = (href: string, query: string) => { const [path, hash] = href.split("#"); return `${path}${path.includes("?") ? "&" : "?"}${query}${hash ? `#${hash}` : ""}`; };
const decisions = { retain: "Keep the idea", revise: "Revise the idea", stop: "Stop the idea" } as const;

export async function generateMetadata({ params }: { params: Promise<{ experiment: string }> }) {
  return { title: findExperiment((await params).experiment)?.label ?? "Innovation lab" };
}

export default async function ExperimentPage({ params, searchParams }: { params: Promise<{ experiment: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ experiment: key }, search, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(search.institution, search.role);
  const experiment = findExperiment(key);
  const measures = experiment && (experiment.roles as readonly string[]).includes(current.role);
  const joins = experiment?.participation && (experiment.participation.roles as readonly string[]).includes(current.role);
  if (!experiment || (!measures && !joins)) notFound();
  const query = workspaceQuery(current);
  const context = { institution: current.institution, role: current.role };
  const [options, shown, history, joined] = await Promise.all([
    measures ? experiment.options?.(current) ?? {} : {}, measures && search.measurement ? measurement(current, search.measurement) : null,
    measures ? measurements(current, experiment.id, 8) : [], joins ? participation(current, experiment.id) : null]);
  const choices = (field: AgentField) => field.options ?? (field.optionsFrom ? (options as Record<string, FieldOption[]>)[field.optionsFrom] ?? [] : []);
  const result = shown?.result;
  return <Chrome user={user} current={current} section="/">
    <PageHeader title={experiment.label} parent={{ href: `/innovation?${query}`, label: "Innovation lab" }} context={experiment.hypothesis} />
    <section className="panel stack" aria-labelledby="design-title">
      <h2 id="design-title">How it is tested</h2>
      <ul className="items">
        <li><strong>Today:</strong> {experiment.baseline}</li>
        <li><strong>New way:</strong> {experiment.prototype}</li>
        <li><strong>Rejected if:</strong> {experiment.failureCondition}</li>
      </ul>
    </section>
    {joins && joined && <section className="panel stack" aria-labelledby="join-title">
      <h2 id="join-title">{joined.active ? "You are part of this pilot" : "Join this pilot"}</h2>
      <p>{experiment.participation!.explanation}</p>
      <ActionForm action={innovationAction} context={context} operation={joined.active ? "withdraw" : "join"} label={joined.active ? "Withdraw" : "Join the pilot"} secondary={joined.active}>
        <input type="hidden" name="experiment" value={experiment.key} />
      </ActionForm>
    </section>}
    {measures && <section className="panel stack" aria-labelledby="measure-title">
      <h2 id="measure-title">Measure now</h2>
      <ActionForm action={innovationAction} context={context} operation="measure" label="Measure">
        <input type="hidden" name="experiment" value={experiment.key} />
        {experiment.fields.map(field => <label key={field.name}>{field.label}
          {field.kind === "select" ? <select name={field.name} required={field.required}>{!field.required && <option value="">Any</option>}{choices(field).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            : <input name={field.name} required={field.required} type={field.kind === "number" ? "number" : field.kind === "date" ? "date" : "text"} maxLength={field.kind === "text" ? field.max ?? 200 : undefined} />}
          {field.help && <span className="meta">{field.help}</span>}
        </label>)}
      </ActionForm>
    </section>}
    {measures && search.measurement && !shown && <section className="panel" id="result"><p>This measurement is unavailable in this workspace.</p></section>}
    {shown && result && <section className="stack" id="result" aria-labelledby="result-title">
      <div className="panel stack">
        <h2 id="result-title">Result</h2>
        <p className="meta">Measured {time(shown.created_at)} · based on {shown.sample_size} records · {shown.tools.length} record lookups · No AI model used</p>
        <p className="work-count">{result.summary}</p>
      </div>
      {result.visual && <div className="panel stack" role="region" aria-label="Picture of this result">
        {result.visual.kind === "river" && <River title={result.visual.title} note={result.visual.note} flows={result.visual.flows} strongLabel={result.visual.strongLabel} />}
        {result.visual.kind === "funnel" && <Funnel title={result.visual.title} note={result.visual.note} stages={result.visual.stages} />}
        {result.visual.kind === "network" && <Constellation title={result.visual.title} note={result.visual.note} nodes={result.visual.nodes} links={result.visual.links} />}
        {result.visual.kind === "loop" && <Loop title={result.visual.title} note={result.visual.note} steps={result.visual.steps} />}
      </div>}
      {result.comparisons.length > 0 && <div className="panel stack">
        <h3>Today compared with the new way</h3>
        <ComparePairs title="Today and the new way side by side" pairs={result.comparisons.map(row => ({ measure: row.measure, better: row.better,
          today: row.baseline.value, next: row.prototype.value, unit: row.baseline.unit || row.prototype.unit }))} />
        <div className="table-scroll only-laptop"><table><thead><tr><th scope="col">Measure</th><th scope="col">Today</th><th scope="col">New way</th></tr></thead>
          <tbody>{result.comparisons.map((row, index) => <tr key={index}><th scope="row">{row.measure}</th><td>{show(row.baseline)}<div className="meta">{row.baseline.detail}</div></td><td>{show(row.prototype)}<div className="meta">{row.prototype.detail}</div></td></tr>)}</tbody></table></div>
        <ul className="record-cards experiment-cards">{result.comparisons.map((row, index) => <li key={index}><strong>{row.measure}</strong>
          <div>Today: {show(row.baseline)} <span className="meta">{row.baseline.detail}</span></div>
          <div>New way: {show(row.prototype)} <span className="meta">{row.prototype.detail}</span></div></li>)}</ul>
      </div>}
      {result.guardrails.length > 0 && <div className="panel stack"><h3>Safety checks</h3>
        <ul className="items">{result.guardrails.map((row, index) => <li key={index}><span className={row.ok === false ? "tag tag-attention" : "tag"}>{row.ok === null ? "Not checked" : row.ok ? "Holds" : "Fails"}</span> <strong>{row.label}</strong><div className="meta">{row.detail}</div></li>)}</ul></div>}
      {result.needsModel && <div className="panel"><p><span className="tag tag-attention">Needs an approved AI model</span></p><p>{result.needsModel}</p></div>}
      {result.sections.map((section, index) => <div key={index} className="panel stack"><h3>{section.heading}</h3>
        {section.items.length ? <ul className="items">{section.items.map((row, rowIndex) => <li key={rowIndex}><strong>{row.href ? <Link href={link(row.href, query)}>{row.title}</Link> : row.title}</strong><div>{row.detail}</div><div className="meta">Source: {row.source}</div></li>)}</ul>
          : <p className="meta">{section.empty ?? "Nothing to show."}</p>}</div>)}
      {result.limits.length > 0 && <div className="panel stack"><h3>What this cannot show</h3><ul className="items">{result.limits.map((line, index) => <li key={index}>{line}</li>)}</ul></div>}
      {shown.decision ? <div className="panel"><DoneNotice done={search.done} messages={{ decided: "Decision recorded." }} /><p><span className="tag">{decisions[shown.decision as keyof typeof decisions]}</span> {shown.reason}</p></div>
        : deciders.includes(current.role) && <div className="panel stack" aria-labelledby="decide-title"><h3 id="decide-title">Decide on this idea</h3>
          <ActionForm action={innovationAction} context={context} operation="decide" label="Record decision" confirmation="Record this decision for the measurement? It cannot be changed afterwards." confirmationTitle="Record decision" confirmationLabel="Record">
            <input type="hidden" name="experiment" value={experiment.key} /><input type="hidden" name="measurement" value={shown.id} />
            <label>Decision<select name="decision" required>{Object.entries(decisions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>Reason<textarea name="reason" required minLength={5} maxLength={1000} /></label>
          </ActionForm></div>}
    </section>}
    {history.length > 0 && <section className="panel stack" aria-labelledby="history-title"><h2 id="history-title">Earlier measurements</h2>
      <ul className="items">{history.map(row => <li key={row.id}><Link href={`/innovation/${experiment.key}?${query}&measurement=${row.id}#result`}>{time(row.created_at)}</Link> · {row.sample_size} records{row.decision ? ` · ${decisions[row.decision as keyof typeof decisions]}` : ""}</li>)}</ul>
    </section>}
  </Chrome>;
}
