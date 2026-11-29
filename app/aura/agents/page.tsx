import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { ExperienceHeading, ExperienceStatus } from "../../experience/heading";
import { ActionForm } from "../../forms";
import { auraAgentAction } from "../../actions/aura-agents";
import { account, scope, workspaceQuery, type Scope } from "../../../lib/scope";
import { agentFieldOptions, agentRuns, agentsFor, findAgent, type AgentRun } from "../../../lib/aura/agents/runtime";
import type { AgentArea, AgentField, CatalogAgent, FieldOption } from "../../../lib/aura/agents/types";
import styles from "./agents.module.css";

const areas: Record<AgentArea, string> = {
  leadership: "Leadership", administration: "Administration", community: "Clubs and community", campus: "Campus operations",
};
const time = (value: Date | string) => new Intl.DateTimeFormat("en-IN", { timeStyle: "short", dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(value));

function kind(agent: CatalogAgent) {
  if (agent.generation === "needs_model") return { tone: "neutral" as const, text: "Wording needs an approved model" };
  if (agent.write) return { tone: "attention" as const, text: "Drafts for your approval" };
  return { tone: "complete" as const, text: "Reads records" };
}

function Field({ field, options }: { field: AgentField; options?: FieldOption[] }) {
  const common = { name: field.name, required: field.required, "aria-describedby": field.hint ? `hint-${field.name}` : undefined };
  const input = field.type === "select"
    ? <select {...common} defaultValue=""><option value="" disabled={field.required}>{field.required ? "Choose…" : "Any"}</option>
      {(options ?? []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
    : field.type === "textarea" ? <textarea {...common} maxLength={field.max} placeholder={field.placeholder} />
    : <input {...common} type={field.type === "datetime" ? "datetime-local" : field.type} maxLength={field.type === "text" ? field.max : undefined}
      min={field.type === "number" ? field.min : undefined} max={field.type === "number" ? field.max : undefined} placeholder={field.placeholder} />;
  return <label>{field.label}{input}{field.hint && <span id={`hint-${field.name}`} className="meta">{field.hint}</span>}</label>;
}

function stateOf(run: AgentRun) {
  if (run.state === "answered") return { tone: "complete" as const, text: "Answered from records" };
  if (run.state === "succeeded") return { tone: "complete" as const, text: "Confirmed and saved" };
  if (run.state === "cancelled") return { tone: "neutral" as const, text: "Cancelled. Nothing saved" };
  return run.expired ? { tone: "neutral" as const, text: "Expired. Prepare again" } : { tone: "attention" as const, text: "Awaiting your confirmation" };
}

function RunCard({ run, agent, current }: { run: AgentRun; agent: CatalogAgent; current: Scope }) {
  const state = stateOf(run);
  const preview = run.preview;
  return <li id={`run-${run.id}`} tabIndex={-1} className={styles.run} aria-label={`${agent.label}, ${time(run.created_at)}`}>
    <div className={styles.runHead}><h3>{agent.label}</h3><ExperienceStatus tone={state.tone}>{state.text}</ExperienceStatus>
      <span className="meta">{time(run.created_at)}</span></div>
    <p className={styles.summary}>{preview.summary}</p>
    {preview.modelNeeded && <p className={styles.notice} role="note">{preview.modelNeeded}</p>}
    {preview.sections.map(section => <section key={section.heading} className={styles.section} aria-label={section.heading}>
      <h4>{section.heading}</h4>
      {section.items.length ? <ul className={styles.items}>{section.items.map((item, index) => <li key={index} data-tone={item.tone}>
        {item.href ? <Link href={item.href}>{item.title}</Link> : <strong>{item.title}</strong>}
        <span className="meta">{item.detail}</span>
      </li>)}</ul> : <p className="meta">{section.empty ?? "Nothing found."}</p>}
    </section>)}
    {preview.draft && <figure className={styles.draft}><figcaption className="meta">Proposed text · edit it after saving</figcaption>
      <strong>{preview.draft.title}</strong><p>{preview.draft.body}</p></figure>}
    {preview.assumptions && preview.assumptions.length > 0 && <div className="meta"><strong>Assumptions:</strong>
      <ul className={styles.assumptions}>{preview.assumptions.map(item => <li key={item}>{item}</li>)}</ul></div>}
    {run.state === "awaiting_approval" && !run.expired && agent.write && <div className={styles.decide}>
      <p className="meta">{agent.write.effect}</p>
      <ActionForm action={auraAgentAction} context={current} operation="confirm" label={agent.write.label}>
        <input type="hidden" name="run" value={run.id} /><input type="hidden" name="agent" value={agent.id} />
      </ActionForm>
      <ActionForm action={auraAgentAction} context={current} operation="cancel" label="Cancel" secondary>
        <input type="hidden" name="run" value={run.id} /><input type="hidden" name="agent" value={agent.id} />
      </ActionForm>
    </div>}
    <p className={styles.evidence}>Sources: {preview.sources.join(", ") || "None"} · Records read {run.tools.length} times · {run.mode === "fixture_model" ? "Test wording" : "No AI model used"}</p>
  </li>;
}

export default async function AuraAgents({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const available = agentsFor(current.role);
  if (!available.length) notFound();
  const query = workspaceQuery(current);
  const selected = params.agent ? findAgent(params.agent, current.role) : null;
  const [options, runs] = await Promise.all([selected ? agentFieldOptions(current, selected) : {}, agentRuns(current, selected?.id)]);
  const byId = new Map<string, CatalogAgent>(available.map(agent => [agent.id, agent]));
  const groups = (Object.keys(areas) as AgentArea[]).map(area => ({ area, agents: available.filter(agent => agent.area === area) })).filter(group => group.agents.length);
  return <Chrome user={user} current={current} section="/aura/agents">
    <ExperienceHeading title={selected ? selected.label : "AURA agents"} parent={selected ? { href: `/aura/agents?${query}`, label: "AURA agents" } : undefined}
      context={selected ? selected.description : "Each agent reads only records you can already open, prepares a preview with its sources, and saves nothing until you confirm."} />
    <div className={styles.layout}>
      <div className="stack">
        {selected ? <section className="panel stack" aria-labelledby="agent-prepare">
          <h2 id="agent-prepare">Prepare</h2>
          <p><ExperienceStatus tone={kind(selected).tone}>{kind(selected).text}</ExperienceStatus></p>
          <ActionForm action={auraAgentAction} context={current} operation="prepare" label="Prepare preview">
            <input type="hidden" name="agent" value={selected.id} />
            {selected.fields.map(field => <Field key={field.name} field={field} options={(options as Record<string, FieldOption[]>)[field.name]} />)}
          </ActionForm>
        </section> : groups.map(group => <section key={group.area} className="stack" aria-labelledby={`area-${group.area}`}>
          <h2 id={`area-${group.area}`}>{areas[group.area]}</h2>
          <ul className={styles.grid}>{group.agents.map(agent => <li key={agent.id} className={styles.agent}>
            <Link href={`/aura/agents?${query}&agent=${encodeURIComponent(agent.id)}`}>{agent.label}</Link>
            <span className="meta">{agent.description}</span>
            <ExperienceStatus tone={kind(agent).tone}>{kind(agent).text}</ExperienceStatus>
          </li>)}</ul>
        </section>)}
      </div>
      <section className="stack" aria-labelledby="agent-activity">
        <h2 id="agent-activity">{selected ? "Recent previews" : "Your recent agent activity"}</h2>
        {!runs.length && <p className="meta">Nothing prepared yet.</p>}
        <ol className={styles.runs}>{runs.map(run => {
          const agent = byId.get(run.agent);
          return agent ? <RunCard key={run.id} run={run} agent={agent} current={current} /> : null;
        })}</ol>
      </section>
    </div>
  </Chrome>;
}
