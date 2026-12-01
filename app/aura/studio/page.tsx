import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { agentStudio } from "../../../lib/aura/studio";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { localeDateFormat } from "../../../lib/locale-format";

const date = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const yesNo = (value: boolean) => value ? "Yes" : "No";

// PL-016: read-only view of how every AURA agent is configured and governed, for the office and the principal.
export default async function AgentStudio({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const studio = await agentStudio(current);
  if (!studio) notFound();
  const query = workspaceQuery(current);
  return <Chrome user={user} current={current} section="/aura/agents">
    <PageHeader title="Agent studio" parent={{ href: `/aura/agents?${query}`, label: "AURA agents" }}
      context="How each AURA agent is set up: who may use it, what it reads and under which permission, its limits, and whether it can save anything. This page changes nothing and runs nothing." />
    <section className="panel stack" aria-labelledby="model-title">
      <h2 id="model-title">AI model</h2>
      <p><span className={`tag${studio.model.state === "live" ? "" : " tag-attention"}`}>{studio.model.state === "live" ? "Switched on"
        : studio.model.state === "test" ? "Test model" : "Not configured"}</span> {studio.model.detail}</p>
      {studio.model.state !== "live" && <p className="meta">Agents still read and show the college&apos;s records; only the written parts wait for a model.
        The deployment switches one on with environment settings (see docs/AI_AND_MESSAGING_PROVIDERS.md); nothing here can turn it on.</p>}
    </section>
    <section className="panel stack" aria-labelledby="rules-title">
      <h2 id="rules-title">Rules every agent follows</h2>
      <ul className="items">
        <li>Reads only through the same checks as the pages a person can already open.</li>
        <li>Saves a record only after its owner confirms the draft, through the same service a person would use.</li>
        <li>At most {studio.limits.perPersonPerHour} runs per person and {studio.limits.perCollegePerHour} per college each hour.</li>
        <li>{studio.modelApproved ? `At most ${studio.limits.modelCallsPerRun} AI model call per run, up to ${studio.limits.wordsPerAnswer} words.`
          : "No AI model is approved for agents here, so agents that need one show the records they would use instead of writing text."}</li>
        <li>Agents, their readers and limits are set in reviewed code. Prompts and tools cannot be edited here, and switching an agent off for one college is not available yet.</li>
      </ul>
    </section>

    <section className="panel stack only-laptop" aria-labelledby="table-title">
      <h2 id="table-title">All agents</h2>
      <div className="table-scroll"><table aria-label="AURA agents and their configuration">
        <thead><tr><th scope="col">Agent</th><th scope="col">For</th><th scope="col">Reads</th><th scope="col">Saves after confirmation</th>
          <th scope="col">Needs an AI model</th><th scope="col">Runs in 30 days</th></tr></thead>
        <tbody>{studio.agents.map(a => <tr key={a.key}><td><a href={`#agent-${a.key}`}>{a.label}</a></td><td>{a.roles.join(", ")}</td>
          <td>{a.tools.length} reader{a.tools.length === 1 ? "" : "s"}</td><td>{yesNo(a.writes)}</td><td>{yesNo(a.needsModel)}</td>
          <td>{a.runs.total}{a.runs.saved > 0 && ` (${a.runs.saved} saved)`}</td></tr>)}</tbody>
      </table></div>
    </section>

    <section className="panel stack" aria-labelledby="detail-title">
      <h2 id="detail-title">Configuration of each agent</h2>
      <ul className="grid listing-grid">{studio.agents.map(a => <li key={a.key} id={`agent-${a.key}`} className="stack listing-card">
        <h3>{a.label}</h3>
        <p className="meta">{a.purpose}</p>
        <p><span className="tag">{a.area}</span> <span className="tag">{a.writes ? "Saves after confirmation" : "Read only"}</span>
          {a.needsModel && <> <span className="tag tag-attention">Needs an AI model for writing</span></>}</p>
        <p className="meta">For {a.roles.join(", ")} · version {a.version} · up to {a.maxToolCalls} lookups per run</p>
        {a.inputs.length > 0 && <p className="meta">Asks for: {a.inputs.join(", ")}</p>}
        <details><summary>Readers and permissions ({a.tools.length})</summary>
          <ul className="stack">{a.tools.map((t, index) => <li key={index}><strong>{t.name}</strong><br /><span className="meta">{t.permission}</span></li>)}</ul>
        </details>
        <p className="meta">{a.runs.total ? `Ran ${a.runs.total} time${a.runs.total === 1 ? "" : "s"} here since ${date.format(studio.since)}${a.runs.lastAt ? `, last on ${date.format(a.runs.lastAt)}` : ""}.` : "Not run here in the last 30 days."}</p>
      </li>)}</ul>
      <p><Link href={`/aura/agents?${query}`}>Back to AURA agents</Link></p>
    </section>
  </Chrome>;
}
