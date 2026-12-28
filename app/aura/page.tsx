import { ReceiptFocus } from "./receipt-focus";
import Link from "next/link";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Chrome } from "../chrome";
import { ExperienceHeading, ExperienceStatus } from "../experience/heading";
import { ActionForm } from "../forms";
import { auraAction } from "../actions/aura";
import { account, scope, workspaceQuery, workspaces, type Scope } from "../../lib/scope";
import { clubView } from "../../lib/club-views";
import { auraAttention, eventPlans } from "../../lib/aura/tasks";
import { auraRequests, spendSummary, type AuraRequest } from "../../lib/aura/assistant";
import { capabilities, capabilitiesFor, type CapabilityItem } from "../../lib/aura/capabilities";
import { eventInput } from "../../lib/club-contracts";
import { EventFields } from "../clubverse/controls";
import { topics,tutorActivity,tutorEnabled } from "../../lib/aura/tutor";
import { AcademicPanel } from "./academic-panel";
import { Composer } from "./composer";
import styles from "./aura.module.css";
import { ActionCapsule } from "./capsule";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";
import { plans } from "../../lib/aura/orchestrator";
import { PlanGraph, type PlanGraphStep } from "../experience/aura-charts";
import { MomentTimeline, SourceDrawer, type Moment } from "../experience/services-charts";
import { requestMoments, type RequestMoments } from "../../lib/aura/receipts";

const suggestions = { student: ["Brief me", "Can I miss my next class?", "How many classes can I skip?", "My assignments", "My results", "Latest notices", "My requests"], faculty: ["Brief me", "Pending grading", "My assignments", "Latest notices", "Clubs"] };
const time = (value: Date | string) => localeDateFormat({ timeStyle: "short", dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(value));
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(micros < 10_000 ? 4 : 2)}`;

function badge(request: AuraRequest) {
  const kind = request.result?.kind;
  if (request.state === "prepared" || request.state === "awaiting_confirmation") return { tone: "confirm", text: "Needs your confirmation" };
  if (request.route === "direct") return { tone: "direct", text: "Direct system action" };
  if (kind === "unsupported" || request.route === "unsupported") return { tone: "muted", text: "Unsupported" };
  if (request.route === "unavailable") return { tone: "muted", text: "Model assistance unavailable" };
  if (request.route === "model") return { tone: "model", text: "AI-assisted" };
  return { tone: "muted", text: request.state };
}

function stateText(request: AuraRequest) {
  if (request.state === "succeeded" && request.result?.eventId) return { tone: "done", text: "Confirmed: private event draft saved" };
  if (request.state === "succeeded") return { tone: "done", text: request.result?.kind === "explanation" ? "Answered" : "I checked the database" };
  if (request.state === "prepared") return { tone: "confirm", text: "I proposed this. Review and edit it" };
  if (request.state === "awaiting_confirmation") return { tone: "confirm", text: request.task_state === "awaiting_approval" ? "Awaiting your approval" : "Preview closed" };
  if (request.state === "cancelled") return { tone: "muted", text: "Cancelled" };
  if (request.state === "failed") return { tone: "muted", text: "I could not complete this" };
  return { tone: "muted", text: "In progress" };
}

function Evidence({ request }: { request: AuraRequest }) {
  const result = request.result ?? {};
  return <div className={styles.evidence}>
    {typeof result.source === "string" && <span>Source: {result.source}{typeof result.checkedAt === "string" ? ` · checked ${time(result.checkedAt)}` : ""}</span>}
    {request.capability && <span>Used: {capabilities.find(item => item.name === request.capability)?.label ?? "AURA tool"}
      {request.pins?.tools[request.capability] ? ` · version ${request.pins.tools[request.capability]}` : ""}</span>}
    <span>Model calls {request.model_calls} · Tool operations {request.tool_calls}</span>
    {request.usage.map((call, index) => <span key={index}>
      {call.model}{call.prompt_version ? ` · instructions version ${call.prompt_version}` : ""} · {call.status}{call.input_tokens !== null ? ` · ${call.input_tokens} input / ${call.output_tokens} output tokens` : ""}
      {call.cost_micros !== null ? ` · ${dollars(Number(call.cost_micros))}${call.status === "indeterminate" ? " reserved (outcome unknown)" : ""}` : ""}
      {call.provider_request_id && <> · <code>{call.provider_request_id}</code></>}
    </span>)}
  </div>;
}

const stepStatus: Record<string, string> = { failed: "Could not be read this time.", skipped: "Skipped because the step before it could not be read.",
  unavailable: "No longer available to you." };

type ShownStep = { tool: string; label: string; status: string; summary?: string; items?: CapabilityItem[] };

const modelWord: Record<string, string> = { succeeded: "AI model replied", failed: "AI model call failed", reserved: "AI model call waiting", indeterminate: "AI model outcome unknown" };

/** Row 283: the request's recorded moments, oldest first. Only timestamps the database holds; nothing is inferred. */
function taskMoments(request: AuraRequest, moments?: RequestMoments): Moment[] {
  if (!moments) return [];
  const out: Moment[] = [{ at: moments.created_at, text: "You asked" }];
  for (const call of moments.model) {
    out.push({ at: call.started, text: "AI model call sent" });
    if (call.finished) out.push({ at: call.finished, text: modelWord[call.status] ?? "AI model call ended", tone: call.status === "failed" ? "stop" : "done" });
  }
  if (moments.task) {
    out.push({ at: moments.task.created_at, text: "Preview saved for your approval", tone: "wait" });
    if (moments.task.decided_at) out.push({ at: moments.task.decided_at, text: moments.task.decision === "confirmed" ? "You confirmed the preview" : "You turned the preview down",
      tone: moments.task.decision === "confirmed" ? "done" : "stop" });
    else if (!moments.task.finished_at) out.push({ at: moments.task.expires_at, text: "Preview closes if not confirmed", tone: "wait" });
  }
  if (moments.finished_at) out.push({ at: moments.finished_at, text: request.state === "succeeded" ? "Request finished" : request.state === "failed" ? "Request stopped" : "Request closed",
    tone: request.state === "succeeded" ? "done" : "stop" });
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Row 282: one entry per source behind the answer, read from the stored result. */
function answerSources(request: AuraRequest) {
  const result = request.result ?? {};
  if (result.kind === "read" && typeof result.source === "string")
    return [{ name: result.source, lines: Array.isArray(result.items) ? result.items.length : undefined,
      detail: typeof result.checkedAt === "string" ? `read ${time(result.checkedAt)}` : undefined }];
  if (result.kind === "plan" && Array.isArray(result.steps))
    return (result.steps as ShownStep[]).filter(step => step.status === "succeeded" || step.summary).map(step => ({ name: step.label, lines: step.items?.length ?? 0,
      detail: request.pins?.tools[step.tool] ? `reader version ${request.pins.tools[step.tool]}` : undefined }));
  return [];
}

/** The plan graph's edges come from the declared plan the request ran (request.capability is its name). Old requests whose
 *  recorded steps no longer match the declared plan get no graph, rather than arrows that may be wrong. */
function planSteps(request: AuraRequest, steps: ShownStep[]): PlanGraphStep[] | null {
  const plan = Object.values(plans).find(item => item.name === request.capability);
  if (!plan || plan.steps.length !== steps.length) return null;
  const declared = new Map<string, readonly string[]>(plan.steps.map(step => [step.tool, "needs" in step ? [step.needs] : []]));
  if (!steps.every(step => declared.has(step.tool))) return null;
  return steps.map(step => ({ key: step.tool, label: step.label, status: step.status, needs: declared.get(step.tool)! }));
}

function Items({ items }: { items: CapabilityItem[] }) {
  if (!items.length) return null;
  return <ul className={styles.items}>{items.map((item, index) => <li key={index}>
    {item.href ? <Link href={item.href}>{item.title}</Link> : <strong>{item.title}</strong>}
    <span className="meta">{item.detail}</span>
  </li>)}</ul>;
}

function ProposalForm({ request, current }: { request: AuraRequest; current: Scope }) {
  const result = request.result as { clubId: string; clubName: string; timezone: string; notes: string[];
    draft: { title: string; location: string; starts: string; ends: string; capacity: number | ""; audience: string; requirements: string } };
  const draft = result.draft;
  return <div className="stack">
    <p className="meta">For {result.clubName}. Edit anything before saving a preview. Nothing is saved, booked or published yet.</p>
    <ul className={styles.notes}>{result.notes.map(note => <li key={note}>{note}</li>)}</ul>
    <ActionForm action={auraAction} context={current} operation="proposal" label="Save preview for confirmation">
      <input type="hidden" name="request" value={request.id} />
      <input type="hidden" name="club" value={result.clubId} />
      <label>Event title<input name="title" maxLength={140} required defaultValue={draft.title} /></label>
      <label>Location<input name="location" maxLength={180} required defaultValue={draft.location} placeholder="Type a venue you have arranged" /></label>
      <label>Starts ({result.timezone})<input name="starts" type="datetime-local" required defaultValue={draft.starts} /></label>
      <label>Ends ({result.timezone})<input name="ends" type="datetime-local" required defaultValue={draft.ends} /></label>
      <label>Capacity<input name="capacity" type="number" min={1} max={10000} required defaultValue={draft.capacity} /></label>
      <label>Event audience<select name="audience" defaultValue={draft.audience}><option value="club">Club members</option><option value="eligible">Eligible students</option></select></label>
      <label>Requirements and event plan<textarea name="requirements" maxLength={4000} required defaultValue={draft.requirements} /></label>
    </ActionForm>
  </div>;
}

type Plan = Awaited<ReturnType<typeof eventPlans>>[number];
const closed = (task?: Plan) => !!task && (task.state === "cancelled" || (task.state === "awaiting_approval" && task.expired));

function Retry({ task, current }: { task?: Plan; current: Scope }) {
  if (!closed(task)) return null;
  if (task!.retried_by) return <p className="meta">Prepared again as a new preview.</p>;
  return <ActionForm action={auraAction} context={current} label="Prepare again" operation="retry" secondary>
    <input name="id" type="hidden" value={task!.id} />
    <p className="meta">Makes a new preview from the same plan. Your club role, the schedule and the hourly limit are checked again.</p>
  </ActionForm>;
}

/** AI-020: a failed request can be asked again once, without a model; a refusal of a human-only decision cannot. */
function RetryRequest({ request, current }: { request: AuraRequest; current: Scope }) {
  if (request.state !== "failed") return null;
  if (request.retried_by) return <p className="meta">Asked again once. See the newer request above.</p>;
  if (request.retry_of || request.result?.humanOnly === true) return null;
  return <ActionForm action={auraAction} context={current} label="Try once more" operation="retry-request" secondary>
    <input name="id" type="hidden" value={request.id} />
    <p className="meta">Asks the same thing again, reading records directly. No AI model is used. You can do this once.</p>
  </ActionForm>;
}

function RequestCard({ request, current, query, task, moments, timezone }: { request: AuraRequest; current: Scope; query: string; task?: Plan; moments?: RequestMoments; timezone: string }) {
  const result = request.result ?? {};
  const kind = result.kind;
  const route = badge(request);
  const state = stateText(request);
  const reply = typeof result.reply === "string" && result.reply ? result.reply : null;
  return <li id={`aura-request-${request.id}`} tabIndex={-1} className={styles.card} aria-label={`Request: ${request.message}`}>
    <p className={styles.ask}>“{request.message}”</p>
    <div className={styles.badges}>
      <span className={styles.badge} data-tone={route.tone}>{route.text}</span>
      <span className={styles.badge} data-tone={state.tone}>{state.text}</span>
      <span className="meta">{time(request.created_at)}</span>
    </div>
    <ActionCapsule request={request} />
    {kind === "read" && <><p>{String(result.summary)}</p><Items items={result.items as CapabilityItem[]} />
      {Array.isArray(result.notes) && result.notes.length > 0 && <ul className={styles.notes}>{(result.notes as string[]).map((note, index) => <li key={index}>{note}</li>)}</ul>}
      {!!result.action && <p><Link className="button secondary" href={(result.action as { href: string }).href}>{(result.action as { label: string }).label}</Link></p>}</>}
    {kind === "plan" && Array.isArray(result.steps) && (() => { const graph = planSteps(request, result.steps as ShownStep[]);
      return graph && <PlanGraph id={request.id} title={`${String(result.label)}, steps and what each waits for`} steps={graph} />; })()}
    {kind === "plan" && Array.isArray(result.steps) && <section className="stack" aria-label={String(result.label)}>
      <h3>{String(result.label)}</h3>
      <ol className="stack">{(result.steps as ShownStep[]).map(step => <li key={step.tool}>
        <strong>{step.label}</strong>
        {step.summary ? <><p>{step.summary}</p><Items items={step.items ?? []} /></>
          : <p className="meta">{stepStatus[step.status] ?? "Not shown"}</p>}
      </li>)}</ol>
    </section>}
    {reply && <figure className="stack" style={{ margin: 0 }}>
      <figcaption className="meta">AI-generated {kind === "explanation" ? "explanation. Educational help, not an official statement" : "note"}</figcaption>
      <p className={styles.reply}>{reply}</p>
    </figure>}
    {typeof result.uncertainty === "string" && result.uncertainty && <p className="meta">Assumptions: {result.uncertainty}</p>}
    {request.state === "failed" && <p>{request.failure}</p>}
    {request.retry_of && <p className="meta">Second try of an earlier request.</p>}
    <RetryRequest request={request} current={current} />
    {(kind === "unsupported" || kind === "unavailable") && Array.isArray(result.suggestions) && <p className="meta">
      AURA can currently do: {(result.suggestions as string[]).join(", ")}.</p>}
    {kind === "unavailable" && result.eventForm === true && <p className="meta">You can still plan an event without model assistance: open a club you organize and choose “Plan an event with AURA”.</p>}
    {request.state === "prepared" && kind === "event_proposal" && <ProposalForm request={request} current={current} />}
    {request.state === "awaiting_confirmation" && request.task_state === "awaiting_approval" && request.task_id && <div className="stack">
      <ActionForm action={auraAction} context={current} label="Confirm and save event draft" operation="confirm">
        <input name="id" type="hidden" value={request.task_id} />
        <p className="meta">Saves a private event draft. Approval, publication and room booking are separate club actions.</p>
      </ActionForm>
      <ActionForm action={auraAction} context={current} label="Cancel preview" operation="cancel" secondary>
        <input name="id" type="hidden" value={request.task_id} />
      </ActionForm>
    </div>}
    <Retry task={task} current={current} />
    {request.event_id && request.club_id && <p><Link href={`/clubverse/${request.club_id}?${query}#event-${request.event_id}`}>Open saved event draft</Link> · record <code>{request.event_id}</code></p>}
    <Evidence request={request} />
    <SourceDrawer sources={answerSources(request)} />
    {(() => { const steps = taskMoments(request, moments);
      return steps.length > 1 && <details className={styles.evidence}><summary className="touch">Task timeline · {steps.length} recorded moments</summary>
        <MomentTimeline moments={steps} label="This request, step by step" timezone={timezone} locale={viewerLocale()} /></details>; })()}
  </li>;
}

export const metadata = { title: "AURA" };

export default async function Aura({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "student" && current.role !== "faculty") notFound();
  const club = z.uuid().safeParse(params.club);
  const [requests, spend, tasks, context, usage, attention] = await Promise.all([
    auraRequests(current), spendSummary(current), eventPlans(current), club.success ? clubView(current, club.data) : null,tutorActivity(current),
    auraAttention(current),
  ]);
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const query = workspaceQuery(current);
  const catalog = capabilitiesFor(current.role);
  const linked = new Set(requests.map(request => request.task_id).filter(Boolean));
  const [moments, zone] = await Promise.all([requestMoments(current, requests.map(request => request.id)),
    workspaces(user.id).then(rows => rows.find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "Asia/Kolkata")]);
  return <Chrome user={user} current={current} section="/aura">
    <ExperienceHeading title="AURA" context="Ask about your coursework, notices and clubs. AURA reads NEXUS records directly and uses a language model only when a request needs interpretation." />
    <p><Link className="button secondary" href={`/aura/ask?${workspaceQuery(current)}`}>Ask AURA a question in plain words</Link> <Link className="button secondary" href={`/aura/agents?${workspaceQuery(current)}`}>AURA agents</Link> <Link className="button secondary" href={`/aura/tutor?${workspaceQuery(current)}`}>Course tutor</Link></p>
    <div className={styles.layout}>
      <div className="stack">
        <Composer institution={current.institution} role={current.role} nonce={randomUUID()} suggestions={[...suggestions[current.role],"My timetable",...(current.role==="student"?["My attendance"]:[])]} modelEnabled={!spend.gate} provider={spend.provider} notice={spend.notice} />
        {tutorEnabled(current) && <AcademicPanel workspace={{institution:current.institution,role:current.role}} topics={topics} request={randomUUID()}/>}
        {usage.length>0 && <section className="panel"><h2>Your recent tutor usage</h2>
          {usage.map(r=><p key={r.id}>{topics[r.topic]} · {r.state} · {r.input_tokens ?? "Unknown"} input and {r.output_tokens ?? "unknown"} output tokens · {r.state==="answered"?"Estimated":"Reserved"} USD {(Number(r.budget_microusd)/1_000_000).toFixed(6)}</p>)}</section>}
        <section aria-labelledby="aura-conversation" className="stack">
          <h2 id="aura-conversation">AURA activity</h2>
          {!requests.length && <p className="empty-state">No requests yet. Try one of the suggestions above.</p>}
          {(attention.awaiting > 0 || attention.retryable > 0 || attention.failed > 0) && <div className="panel stack" role="status" aria-label="Needs your attention">
            <h3>Needs your attention</h3>
            <ul className="items">
              {attention.awaiting > 0 && <li>{attention.awaiting} preview{attention.awaiting === 1 ? "" : "s"} awaiting your confirmation</li>}
              {attention.retryable > 0 && <li>{attention.retryable} expired or cancelled preview{attention.retryable === 1 ? "" : "s"} you can prepare again</li>}
              {attention.failed > 0 && <li>{attention.failed} request{attention.failed === 1 ? "" : "s"} could not complete in the last 30 days. Each can be tried once more from its card.</li>}
            </ul>
          </div>}
          <ReceiptFocus latest={requests[0]?.id} />
          <ol className={styles.thread}>{requests.map(request => <RequestCard key={request.id} request={request} current={current} query={query} task={request.task_id ? taskById.get(request.task_id) : undefined}
            moments={moments.get(request.id)} timezone={zone} />)}</ol>
        </section>
        {tasks.some(task => !linked.has(task.id)) && <section className="panel stack" aria-labelledby="aura-event-plans">
          <h2 id="aura-event-plans">Event plans from club pages</h2>
          {tasks.filter(task => !linked.has(task.id)).map(task => {
            const plan = eventInput.safeParse(task.payload);
            if (!plan.success) return null;
            const awaiting = task.state === "awaiting_approval";
            return <article key={task.id} className="club-record stack">
              <div><h3>{plan.data.title}</h3><ExperienceStatus tone={awaiting && !task.expired ? "attention" : task.state === "succeeded" ? "complete" : "neutral"}>
                {awaiting ? task.expired ? "Expired" : "Awaiting your confirmation" : task.state === "succeeded" ? "Event draft saved" : "Cancelled"}
              </ExperienceStatus></div>
              <p>{plan.data.location} · {plan.data.capacity} places · {plan.data.audience === "club" ? "Club members" : "Eligible students"}</p>
              <p className="meta">Institution local time · {plan.data.starts.replace("T", " ")} to {plan.data.ends.replace("T", " ")}</p>
              <p className="prose-text">{plan.data.requirements}</p>
              <p className="meta">Tools recorded {task.tools?.length ?? 0} · Model calls 0</p>
              {awaiting && !task.expired && <ActionForm action={auraAction} context={current} label="Confirm and save event draft" operation="confirm">
                <input name="id" type="hidden" value={task.id} />
                <p className="meta">Saves a private event draft. Approval and publication are separate club actions.</p>
              </ActionForm>}
              {awaiting && <ActionForm action={auraAction} context={current} label="Cancel preview" operation="cancel" secondary>
                <input name="id" type="hidden" value={task.id} />
              </ActionForm>}
              <Retry task={task} current={current} />
              {task.event_id && <Link href={`/clubverse/${task.club_id}?${query}#event-${task.event_id}`}>Open saved event draft</Link>}
            </article>;
          })}
        </section>}
        {context?.officer && <section className="panel stack" aria-labelledby="aura-manual-plan">
          <h2 id="aura-manual-plan">Prepare an event plan</h2><p className="meta">{context.club.name} </p><p className="meta">Guided event planning · Deterministic mode</p>
          <ActionForm action={auraAction} context={current} label="Review event plan" operation="preview">
            <input name="club" type="hidden" value={context.club.id} />
            <EventFields timezone={context.club.timezone} />
          </ActionForm>
        </section>}
      </div>
      <aside className="stack" aria-label="AURA status and capabilities">
        <section className="panel stack" aria-labelledby="aura-model-status">
          <h2 id="aura-model-status">Model assistance</h2>
          {spend.gate ? <p><span className={styles.badge} data-tone="muted">Unavailable</span> {spend.gate}</p>
            : <p><span className={styles.badge} data-tone="model">Configured</span> Routine requests use {spend.routineModel}{spend.provider === "Anthropic" ? "" : ` (${spend.provider})`}.</p>}
          {!spend.gate && spend.notice && <p className="meta">{spend.notice}</p>}
          <p className="meta">Today for this institution: {dollars(Math.round(spend.todayUsd * 1_000_000))} across {spend.callsToday} model call{spend.callsToday === 1 ? "" : "s"}
            {spend.dailyCapUsd !== null ? ` · limit $${spend.dailyCapUsd.toFixed(2)}` : ""}. Software limits; actual provider charges are billed by the provider.</p>
          <p className="meta">Direct requests never call a model.</p>
        </section>
        <section className="panel stack" aria-labelledby="aura-capabilities">
          <h2 id="aura-capabilities">What AURA can do</h2>
          <ul className={styles.capabilities}>{catalog.map(item => <li key={item.name}>
            <span>{item.label}</span>
            <span className={styles.badge} data-tone={item.risk === "read" ? "direct" : "confirm"}>{item.risk === "read" ? "Reads records" : "Needs confirmation"}</span>
          </li>)}</ul>
          <p className="meta">Not yet available: venue booking status and club event listings. AURA says so instead of guessing.</p>
        </section>
      </aside>
    </div>
  </Chrome>;
}
