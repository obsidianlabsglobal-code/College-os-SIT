import { localOrFictional } from "../../../lib/channel-transport";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { ActionForm } from "../../forms";
import { DoneNotice } from "../../done-notice";
import { evaluationAction } from "../../actions/aura-platform";
import { categoryLabels, evaluationResults, suite } from "../../../lib/aura/evaluation";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { PassRateTrend } from "../../experience/services-charts";
import { viewerLocale, localeDateFormat } from "../../../lib/locale-format";

// AI-015: stored results of the AURA agent evaluation suite. The office runs it; the office and the principal read it.
const time = (value: Date) => localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(value);

export const metadata = { title: "Agent evaluation" };

export default async function Evaluation({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin" && current.role !== "principal") notFound();
  // Fixed sample cases, not this college's records: not offered on a real deployment.
  if (!localOrFictional(process.env)) notFound();
  const data = await evaluationResults(current, params.run);
  if (!data) notFound();
  const query = workspaceQuery(current);
  const categories = Object.keys(categoryLabels) as (keyof typeof categoryLabels)[];
  return <Chrome user={user} current={current} section="/aura/agents">
    <PageHeader title="Agent evaluation" parent={{ href: `/aura/agents?${query}`, label: "AURA agents" }}
      context={`A fixed set of ${suite.length} fictional cases checks that AURA agents stay grounded in their sources, ignore instructions hidden in sources, stay within cost limits, use the right records and recover from failures. It uses a scripted test model, not a real AI model.`} />
    <DoneNotice done={params.done} messages={{ ran: "Evaluation finished and saved." }} />
    {current.role === "admin" && <section className="panel stack" aria-labelledby="run-title">
      <h2 id="run-title">Run the evaluation</h2>
      <p className="meta">Nothing is sent outside NEXUS and no records are read or changed. Results are saved for the office and the principal.</p>
      <ActionForm action={evaluationAction} context={{ institution: current.institution, role: current.role }} label="Run evaluation" />
    </section>}
    {data.run ? <section className="panel stack" id="results" aria-labelledby="results-title">
      <h2 id="results-title">Results from {time(data.run.finished_at)}</h2>
      <p><span className={data.run.failed ? "tag tag-attention" : "tag"}>{data.run.passed} of {data.run.cases} passed</span> <span className="meta">Run by {data.run.run_by} · suite version {data.run.suite_version} · {data.run.model_label}</span></p>
      <ul className="items">{categories.map(category => {
        const rows = data.results.filter(row => row.category === category);
        return <li key={category}><strong>{categoryLabels[category]}</strong>: {rows.filter(row => row.passed).length} of {rows.length} passed</li>;
      })}</ul>
      <ul className="items only-phone">{data.results.map(row => <li key={row.sequence} className="stack">
        <div className="row spread"><strong>{row.title}</strong><span className={row.passed ? "tag" : "tag tag-attention"}>{row.passed ? "Passed" : "Failed"}</span></div>
        <p className="meta">{row.agentLabel} · {categoryLabels[row.category]} · {row.tool_calls} record lookups · {row.model_calls} model calls</p>
        {!row.passed && <p className="prose-text">{row.detail}</p>}
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Evaluation cases">
        <thead><tr><th scope="col">Case</th><th scope="col">Agent</th><th scope="col">Checks</th><th scope="col">Result</th><th scope="col">Lookups</th><th scope="col">Model calls</th><th scope="col">Detail</th></tr></thead>
        <tbody>{data.results.map(row => <tr key={row.sequence}><td>{row.title}</td><td>{row.agentLabel}</td><td>{categoryLabels[row.category]}</td>
          <td>{row.passed ? "Passed" : "Failed"}</td><td>{row.tool_calls}</td><td>{row.model_calls}</td><td>{row.detail}</td></tr>)}</tbody>
      </table></div>
    </section> : <section className="panel" id="results"><p>{params.run ? "This evaluation run is unavailable." : "The evaluation has not been run yet."}</p></section>}
    {data.runs.length > 1 && <section className="panel stack" aria-labelledby="history-title">
      <h2 id="history-title">Earlier runs</h2>
      <PassRateTrend title="Share of cases passed in each run" timezone="Asia/Kolkata" locale={viewerLocale()}
        runs={data.runs.map(run => ({ id: run.id, at: new Date(run.finished_at), passed: run.passed, cases: run.cases }))} />
      <ul className="items">{data.runs.map(run => <li key={run.id}>
        <Link href={`/aura/evaluation?${query}&run=${run.id}#results`}>{time(run.finished_at)}</Link> · {run.passed} of {run.cases} passed · {run.run_by}
      </li>)}</ul>
    </section>}
  </Chrome>;
}
