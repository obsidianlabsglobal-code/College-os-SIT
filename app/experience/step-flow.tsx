// Draws a record's existing status as a short journey. Display only: labels come from the caller's own status names and are
// painted by CSS, so the record's status tag stays the single piece of status text on the page.
export function StepFlow({ steps, current, outcome }: { steps: readonly string[]; current: number; outcome?: "resolved" | "declined" }) {
  return <ol className="step-flow" aria-hidden="true">
    {steps.map((label, index) => <li key={label} data-step={index < current ? "done" : index === current ? "current" : "next"}
      data-outcome={index === current ? outcome : undefined}><span data-label={label} /></li>)}
  </ol>;
}
