import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { ActionForm } from "../../forms";
import { DoneNotice } from "../../done-notice";
import { agentSettingAction } from "../../actions/aura-platform";
import { agentStudio } from "../../../lib/aura/studio";
import { AiModelStatus } from "../ai-model-status";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { localeDateFormat } from "../../../lib/locale-format";
import { CountBars } from "../../experience/charts";

const date = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const yesNo = (value: boolean) => value ? "Yes" : "No";

export const metadata = { title: "Agent studio" };

// PL-016: how every AURA agent is configured and governed, for the office and the principal. The office can switch a
// catalog agent off or on for this college and lower its daily run limit; the principal reads the same settings.
export default async function AgentStudio({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const studio = await agentStudio(current);
  if (!studio) notFound();
  const query = workspaceQuery(current);
  const context = { institution: current.institution, role: current.role };
  const off = studio.agents.filter(a => !a.enabled);
  const limitText = (limit: number | null) => limit === null ? "Catalog default" : `${limit} run${limit === 1 ? "" : "s"} a day`;
  return <Chrome user={user} current={current} section="/aura/agents">
    <PageHeader title="Agent studio" parent={{ href: `/aura/agents?${query}`, label: "AURA agents" }}
      context="How each AURA agent is set up: who may use it, what it reads and under which permission, its limits, and whether it can save anything. The office can switch an agent off for this college or lower its daily limit; nothing here runs an agent or edits its prompts or readers." />
    <section className="panel stack" aria-labelledby="model-title">
      <h2 id="model-title">AI model</h2>
      <AiModelStatus status={studio.model} sent={studio.modelCalls} />
      {studio.model.state !== "live" && <p className="meta">Agents still read and show the college&apos;s records; only the written parts wait for a model.
        The server administrator switches one on with environment settings; nothing on this page can turn it on.</p>}
    </section>
    <section className="panel stack" aria-labelledby="rules-title">
      <h2 id="rules-title">Rules every agent follows</h2>
      <ul className="items">
        <li>Reads only through the same checks as the pages a person can already open.</li>
        <li>Saves a record only after its owner confirms the draft, through the same service a person would use.</li>
        <li>At most {studio.limits.perPersonPerHour} runs per person and {studio.limits.perCollegePerHour} per college each hour.</li>
        <li>{studio.modelApproved ? `At most ${studio.limits.modelCallsPerRun} AI model call per run, up to ${studio.limits.wordsPerAnswer} words.`
          : "No AI model is approved for agents here, so agents that need one show the records they would use instead of writing text."}</li>
        <li>Agents, their readers and limits are set in reviewed code. Prompts and tools cannot be edited here.</li>
        <li>A switched-off agent is refused for everyone in this college before it reads anything. Other colleges are not affected.</li>
      </ul>
    </section>

    <section className="panel stack" id="settings" aria-labelledby="settings-title">
      <h2 id="settings-title">Switch an agent on or off</h2>
      <DoneNotice done={params.done} messages={{ saved: "Agent setting saved.", off: "Agent switched off for this college." }} />
      <p>{off.length ? `${off.length} agent${off.length === 1 ? " is" : "s are"} switched off for this college: ${off.map(a => a.label).join(", ")}.` : "Every agent is on for this college."}</p>
      {studio.canChange ? <ActionForm action={agentSettingAction} context={context} label="Save agent setting">
        <label>Agent<select name="agent" required defaultValue="">
          <option value="" disabled>Choose an agent</option>
          {studio.agents.map(a => <option key={a.key} value={a.key}>{a.label}{a.enabled ? "" : " (switched off)"}</option>)}
        </select></label>
        <label>State<select name="state" required defaultValue="off"><option value="off">Off for this college</option><option value="on">On</option></select></label>
        <label>Daily run limit<input name="dailyLimit" type="number" min="1" max={studio.dailyCeiling} step="1" inputMode="numeric" />
          <span className="meta">Optional. Leave empty for the catalog default. It can only be lower, never above {studio.dailyCeiling} runs a day.</span></label>
        <label>Reason<textarea name="reason" required minLength={3} maxLength={300} rows={2} />
          <span className="meta">Shown to the office and the principal here.</span></label>
      </ActionForm> : <p className="meta">Only the office can change these settings.</p>}
      {studio.changes.length > 0 && <>
        <h3>Recent changes</h3>
        <ul className="items">{studio.changes.map((c, index) => <li key={index}>
          <strong>{c.label}</strong>: {c.enabled ? "on" : "switched off"} · {limitText(c.dailyLimit)}
          <div>{c.reason}</div><div className="meta">{date.format(c.changedAt)}</div>
        </li>)}</ul>
      </>}
    </section>

    {studio.agents.some(a => a.runs.total > 0) && <section className="panel stack" aria-labelledby="use-title">
      <h2 id="use-title">How much each area is used</h2>
      {/* Rows 315-321: agent runs recorded here in the last 30 days, grouped by the area each agent serves. */}
      <CountBars title={`Agent runs since ${date.format(studio.since)}, by area`} unit="runs"
        rows={[...studio.agents.reduce((areas, a) => areas.set(a.area, (areas.get(a.area) ?? 0) + a.runs.total), new Map<string, number>())]
          .sort((x, y) => y[1] - x[1]).map(([area, count]) => ({ key: area, label: area.charAt(0).toUpperCase() + area.slice(1), count }))} />
    </section>}

    <section className="panel stack only-laptop" aria-labelledby="table-title">
      <h2 id="table-title">All agents</h2>
      <div className="table-scroll"><table aria-label="AURA agents and their configuration">
        <thead><tr><th scope="col">Agent</th><th scope="col">State</th><th scope="col">For</th><th scope="col">Reads</th><th scope="col">Saves after confirmation</th>
          <th scope="col">Needs an AI model</th><th scope="col">Runs in 30 days</th></tr></thead>
        <tbody>{studio.agents.map(a => <tr key={a.key}><td><a href={`#agent-${a.key}`}>{a.label}</a></td>
          <td>{a.enabled ? "On" : "Off"}{a.dailyLimit !== null && ` · ${limitText(a.dailyLimit)}`}</td><td>{a.roles.join(", ")}</td>
          <td>{a.tools.length} reader{a.tools.length === 1 ? "" : "s"}</td><td>{yesNo(a.writes)}</td><td>{yesNo(a.needsModel)}</td>
          <td>{a.runs.total}{a.runs.saved > 0 && ` (${a.runs.saved} saved)`}</td></tr>)}</tbody>
      </table></div>
    </section>

    <section className="panel stack" aria-labelledby="detail-title">
      <h2 id="detail-title">Configuration of each agent</h2>
      <ul className="grid listing-grid">{studio.agents.map(a => <li key={a.key} id={`agent-${a.key}`} className="stack listing-card">
        <h3>{a.label}</h3>
        <p className="meta">{a.purpose}</p>
        <p>{a.enabled ? <span className="tag">On</span> : <span className="tag tag-attention">Switched off for this college</span>}
          {a.dailyLimit !== null && <> <span className="tag">{limitText(a.dailyLimit)}</span></>}</p>
        {a.setting && <p className="meta">Changed {date.format(a.setting.changedAt)}: {a.setting.reason}</p>}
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
