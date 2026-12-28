import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../../chrome";
import { PageHeader } from "../../../page-header";
import { ActionForm } from "../../../forms";
import { decideAgentAction, runAgentAction } from "../../../actions/aura-agents";
import { agentRun, agentRuns, findAgent } from "../../../../lib/aura/catalog/runtime";
import { switchedOffAgents } from "../../../../lib/aura/catalog/switches";
import type { AgentField, FieldOption } from "../../../../lib/aura/catalog/types";
import { account, scope, workspaceQuery, workspaces } from "../../../../lib/scope";
import { agentRunCalls, approvalDiff } from "../../../../lib/aura/receipts";
import { ApprovalDiff, MomentTimeline, SourceDrawer, type Moment } from "../../../experience/services-charts";
import { DoneNotice } from "../../../done-notice";
import { viewerLocale, localeDateFormat } from "../../../../lib/locale-format";
import { agentVisuals } from "../../../../lib/aura/agent-visuals";
import { AgentCharts } from "../../../experience/agent-charts";
import { AgentRunCapsule } from "../../capsule";

const states: Record<string, string> = { answered: "Answered", awaiting_confirmation: "Waiting for your confirmation", confirming: "Saving",
  confirmed: "Saved", cancelled: "Discarded", failed: "Stopped, nothing saved" };
const time = (value: Date) => localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(value);
const link = (href: string, query: string) => {
  const [path, hash] = href.split("#");
  return `${path}${path.includes("?") ? "&" : "?"}${query}${hash ? `#${hash}` : ""}`;
};

function Field({ field, options, value }: { field: AgentField; options: FieldOption[]; value?: string }) {
  const common = { name: field.name, required: field.required, defaultValue: value };
  return <label>{field.label}
    {field.kind === "select" ? <select {...common}>{!field.required && <option value="">Any</option>}{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
      : field.kind === "textarea" ? <textarea {...common} maxLength={field.max ?? 1000} />
      : <input {...common} type={field.kind === "number" ? "number" : field.kind === "date" ? "date" : field.kind === "datetime" ? "datetime-local" : "text"} maxLength={field.kind === "text" ? field.max ?? 200 : undefined} />}
    {field.help && <span className="meta">{field.help}</span>}
  </label>;
}

export const metadata = { title: "AURA agent" };

export default async function AgentPage({ params, searchParams }: { params: Promise<{ agent: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ agent: key }, search, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(search.institution, search.role);
  const agent = findAgent(key, current.role);
  if (!agent) notFound();
  const query = workspaceQuery(current);
  // A switched-off agent loads none of its form choices either; its past runs stay visible to their owner.
  const off = (await switchedOffAgents(current.institution)).has(agent.id);
  const [options, run, history] = await Promise.all([off ? {} : agent.options?.(current) ?? {}, search.run ? agentRun(current, search.run) : null, agentRuns(current, agent.id, 5)]);
  const context = { institution: current.institution, role: current.role };
  const input = (run?.input ?? {}) as Record<string, unknown>;
  const choices = (field: AgentField) => field.options ?? (field.optionsFrom ? (options as Record<string, FieldOption[]>)[field.optionsFrom] ?? [] : []);
  const empty = agent.fields.filter(field => field.kind === "select" && field.required && !choices(field).length);
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "Asia/Kolkata";
  // Rows 58, 282 and 284: the run's tool log, the sources behind its preview, and what a confirmed edit would change.
  const [calls, diff] = await Promise.all([agentRunCalls(current, [...(run ? [run.id] : []), ...history.map(item => item.id)]),
    run?.draft && run.state === "awaiting_confirmation" ? approvalDiff(current, agent.key, run.draft, timezone) : null]);
  const reader = new Map(agent.tools.map(tool => [tool.name, tool.permission]));
  const receipt = (item: NonNullable<typeof run>): Moment[] => [
    { at: item.created_at, text: "Run started", detail: item.model_calls ? `${item.model_calls} request to the approved model` : "Records only, no model" },
    ...(calls.get(item.id) ?? []).map(call => ({ at: call.occurred_at, text: `Read: ${reader.get(call.tool) ?? call.tool.replaceAll("_", " ")}`,
      detail: `${call.records} ${call.records === 1 ? "record" : "records"} · ${call.duration_ms} ms`, tone: "done" as const })),
    ...(item.decided_at ? [{ at: item.decided_at, text: item.state === "confirmed" ? "You confirmed; record saved" : "You discarded the draft",
      tone: item.state === "confirmed" ? "done" as const : "stop" as const }] : []),
    ...(item.state === "awaiting_confirmation" && !item.expired ? [{ at: item.expires_at, text: "Draft closes if not decided", tone: "wait" as const }] : []),
  ];
  // Rows 315-321: the run's own figures drawn as a chart; the cited list below stays the full answer.
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short" }).format(new Date());
  const visuals = run?.preview ? agentVisuals(agent.id, run.preview.sections, today) : [];
  const sources = run?.preview ? [...run.preview.sections.flatMap(section => section.items.map(item => item.source))
    .reduce((counts, name) => counts.set(name, (counts.get(name) ?? 0) + 1), new Map<string, number>())]
    .map(([name, lines]) => ({ name, lines })) : [];
  return <Chrome user={user} current={current} section={current.role === "student" || current.role === "faculty" ? "/aura" : "/aura/agents"}>
    <PageHeader title={agent.label} parent={{ href: `/aura/agents?${query}`, label: "AURA agents" }} context={agent.purpose} />
    <section className="panel stack" aria-labelledby="agent-form">
      <h2 id="agent-form">{agent.fields.length ? "What should it look at" : "Run this agent"}</h2>
      {off && <p role="note"><span className="tag tag-attention">Switched off for your college</span> The office has switched this agent off for your college, so it cannot run. Ask the office if you need it.</p>}
      {empty.length > 0 && <p className="meta" role="note">Nothing to choose yet for {empty.map(field => field.label.toLowerCase()).join(" and ")}. This agent can run once there is one.</p>}
      <ActionForm action={runAgentAction} context={context} label={agent.commit ? "Prepare" : "Check now"} submissionDisabled={off || empty.length > 0}>
        <input type="hidden" name="agent" value={agent.key} />
        {agent.fields.map(field => <Field key={field.name} field={field} value={input[field.name] === undefined ? undefined : String(input[field.name])}
          options={choices(field)} />)}
      </ActionForm>
      <p className="meta">Reads: {agent.tools.map(tool => tool.permission).join(" · ")}</p>
    </section>
    {search.run && !run && <section className="panel" id="result"><p>This result is unavailable in this workspace.</p></section>}
    {run && <section className="stack" id="result" aria-labelledby="result-title">
      <div className="panel stack">
        <h2 id="result-title">Result</h2>
        <AgentRunCapsule state={run.state} />
        <p><span className="tag">{states[run.state] ?? run.state}</span> <span className="meta">Checked {time(run.created_at)} · {run.tool_calls} record lookups · {run.model_calls ? `${run.model_calls} AI model call` : "No AI model used"}</span></p>
        {run.preview ? <p className="work-count">{run.preview.summary}</p> : <p>This result is older than 30 minutes or was made before your courses changed, so its records are no longer shown. Run the agent again for current records.</p>}
        <DoneNotice done={search.done} messages={{ confirmed: run.state === "confirmed" ? run.result_message ?? "Saved." : "", cancelled: run.state === "cancelled" ? "Draft discarded. Nothing was saved." : "" }} />
        {run.state === "confirmed" && run.result_href && <p><Link className="button secondary" href={link(run.result_href, query)}>Open what was saved</Link></p>}
        <SourceDrawer sources={sources} />
        <details><summary>Receipt timeline · {receipt(run).length} recorded steps</summary>
          <MomentTimeline moments={receipt(run)} label="What this run did, in order" timezone={timezone} locale={viewerLocale()} />
        </details>
      </div>
      <AgentCharts visuals={visuals} today={today} locale={viewerLocale()} />
      {run.preview?.needsModel && <div className="panel"><p><span className="tag tag-attention">Needs an approved AI model</span></p><p>{run.preview.needsModel}</p></div>}
      {run.preview?.generated && <div className="panel stack" aria-label="Written by the AI model">
        <h3>Written by the AI model from the sources below</h3>
        <p className="prose-text">{run.preview.generated.text}</p>
        <p className="meta">Based on: {run.preview.generated.citations.join(", ")}</p>
      </div>}
      {run.preview?.sections.map((section, index) => <div key={index} className="panel stack">
        <h3>{section.heading}</h3>
        {section.items.length ? <ul className="items">{section.items.map((item, itemIndex) => <li key={itemIndex}>
          <strong>{item.href ? <Link href={link(item.href, query)}>{item.title}</Link> : item.title}</strong>
          <div>{item.detail}</div>
          <div className="meta">Source: {item.source}</div>
        </li>)}</ul> : <p className="meta">{section.empty ?? "Nothing to show."}</p>}
      </div>)}
      {run.draft && run.state === "awaiting_confirmation" && <div className="panel stack" aria-labelledby="draft-title">
        <h3 id="draft-title">Draft {run.draft.label.toLowerCase()}</h3>
        <p className="meta">{run.draft.target}. Nothing is saved until you confirm.</p>
        {diff && <ApprovalDiff rows={diff} note="Read from the record as it is now. You can still edit the draft below before you confirm." />}
        <ActionForm action={decideAgentAction} context={context} operation="confirm" label="Confirm and save"
          confirmation={`Save this ${run.draft.label.toLowerCase()}? ${run.draft.target}.`} confirmationTitle="Save this draft" confirmationLabel="Save">
          <input type="hidden" name="run" value={run.id} /><input type="hidden" name="agent" value={agent.key} />
          {Object.entries(run.draft.fields).map(([name, value]) => run.draft!.fixed?.[name] !== undefined
            ? <p key={name}><strong>{run.draft!.fieldLabels?.[name] ?? name}:</strong> {run.draft!.fixed[name]}</p>
            : typeof value === "string"
            ? <label key={name}>{run.draft!.fieldLabels?.[name] ?? name}<textarea name={`draft.${name}`} defaultValue={value} maxLength={8000} rows={Math.min(12, Math.max(3, Math.ceil(value.length / 70)))} /></label>
            : <p key={name}><strong>{run.draft!.fieldLabels?.[name] ?? name}:</strong> {String(value ?? "None")}</p>)}
        </ActionForm>
        <ActionForm action={decideAgentAction} context={context} operation="cancel" label="Discard draft" secondary>
          <input type="hidden" name="run" value={run.id} /><input type="hidden" name="agent" value={agent.key} />
        </ActionForm>
      </div>}
    </section>}
    {history.length > 0 && <section className="panel stack" aria-labelledby="history-title">
      <h2 id="history-title">Your recent runs</h2>
      <ol className="items nx-timeline" aria-label="Your recent runs, newest first">{history.map(item => <li key={item.id}>
        <Link href={`/aura/agents/${agent.key}?${query}&run=${item.id}#result`}>{time(item.created_at)}</Link> · {states[item.state] ?? item.state}
        {item.state === "confirmed" && item.result_href && <> · <Link href={link(item.result_href, query)}>Open saved record</Link></>}
        <div className="meta">{(calls.get(item.id) ?? []).length} record {(calls.get(item.id) ?? []).length === 1 ? "lookup" : "lookups"}
          {item.decided_at ? ` · decided ${time(item.decided_at)}` : ""}</div>
      </li>)}</ol>
    </section>}
  </Chrome>;
}
