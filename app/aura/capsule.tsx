import styles from "./aura.module.css";
import type { AuraRequest } from "../../lib/aura/assistant";
import type { CapabilityItem } from "../../lib/aura/capabilities";
import { answerVisual } from "../../lib/aura/agent-visuals";
import { AgentVisual } from "../experience/agent-charts";
import { viewerLocale } from "../../lib/locale-format";

// AURA action capsule: shows only states that the database has recorded for this request. No optimistic steps.
const writeSteps = ["Proposed", "Preview saved", "Your approval", "Saved"] as const;
const readSteps = ["Understood", "Checked records", "Answered"] as const;

/** Row 329: the step capsule itself, for any recorded run: each step done, current or still to come, or a stop. */
export function StepCapsule({ steps, reached, stopped, label }: { steps: readonly string[]; reached: number; stopped: string | null; label: string }) {
  return <ol className={styles.capsule} aria-label={label} data-stopped={stopped ? true : undefined}>
    {steps.map((step, index) => <li key={step} data-state={index < reached ? "done" : index === reached && !stopped ? (index === steps.length - 1 ? "done" : "current") : "pending"}
      aria-current={index === reached && !stopped && index < steps.length - 1 ? "step" : undefined}>
      <span aria-hidden="true" />{step}
    </li>)}
    {stopped && <li data-state="stopped"><span aria-hidden="true" />{stopped}</li>}
  </ol>;
}

export function ActionCapsule({ request }: { request: AuraRequest }) {
  const write = request.capability === "prepare_event_draft" || request.task_id !== null;
  const steps: readonly string[] = write ? writeSteps : readSteps;
  let reached: number;
  if (write) {
    reached = request.state === "succeeded" ? 3 : request.state === "awaiting_confirmation" ? (request.task_state === "awaiting_approval" ? 2 : 1) : request.state === "prepared" ? 0 : -1;
  } else {
    reached = request.state === "succeeded" ? 2 : request.state === "executing" ? 1 : request.state === "interpreting" || request.state === "created" ? 0 : -1;
  }
  const stopped = request.state === "failed" || request.state === "cancelled";
  // Row 345: an answer whose own lines carry figures (attendance, class times, deadlines) also gets its chart.
  const result = request.result ?? {};
  const chart = result.kind === "read" && Array.isArray(result.items) && request.state === "succeeded"
    ? answerVisual(request.capability, typeof result.summary === "string" ? result.summary : "", result.items as CapabilityItem[],
      new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format(new Date()))
    : null;
  return <>
    <StepCapsule steps={steps} reached={reached} stopped={stopped ? (request.state === "cancelled" ? "Cancelled" : "Stopped") : null} label="Task progress" />
    {chart && <AgentVisual visual={chart} today={new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format(new Date())} locale={viewerLocale()} />}
  </>;
}

const agentRead = ["Asked", "Records checked", "Answer ready"] as const;
const agentWrite = ["Records checked", "Draft ready", "Your decision", "Record saved"] as const;

// Where each recorded run state stands on the write path; a read-only answer and a stopped run use the read path.
const writeReached: Record<string, number> = { awaiting_confirmation: 2, confirming: 2, confirmed: 3, cancelled: 3 };

/** Row 329 for catalog agents: the same capsule for an agent run, from the run's recorded state only. */
export function AgentRunCapsule({ state }: { state: string }) {
  const writes = state in writeReached;
  const stopped = state === "failed" ? "Stopped" : state === "cancelled" ? "Not saved" : null;
  return <StepCapsule steps={writes ? agentWrite : agentRead} reached={writes ? writeReached[state] : state === "answered" ? 2 : 0}
    stopped={stopped} label="Run progress" />;
}
