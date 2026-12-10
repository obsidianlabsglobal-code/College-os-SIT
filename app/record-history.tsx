import type { HistoryStep } from "../lib/record-history";
import { localeDateFormat } from "../lib/locale-format";

const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** OP-016: the recorded steps of one record, for people who may read it. Renders nothing without steps. */
export function RecordHistory({ steps, label = "History" }: { steps: HistoryStep[] | undefined; label?: string }) {
  if (!steps?.length) return null;
  return <details className="record-history"><summary className="touch">{label}</summary>
    <ol className="items nx-timeline">{steps.map((step, n) => <li key={n} className="meta">
      {when.format(new Date(step.at))} · {step.label}{step.actor ? ` · ${step.actor}` : ""}</li>)}</ol>
  </details>;
}
