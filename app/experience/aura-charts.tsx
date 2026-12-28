import styles from "./aura-charts.module.css";

// Design Bible rows 56 and 287: the plan graph (dependency graph) for an AURA plan. Each step is a box, an arrow runs from a
// step to every step that needs it, and columns follow depth (the longest chain of "needs" before a step). Server-rendered
// SVG that scales to the card width. Status is always written in words inside the box, never shown by colour alone. The
// numbered list under it stays the full text version.

export type PlanGraphStep = { key: string; label: string; status: string; needs: readonly string[] };

const statusWord: Record<string, string> = {
  succeeded: "Done", failed: "Could not be read", skipped: "Skipped", unavailable: "No longer available",
};
const word = (status: string) => statusWord[status] ?? "Not shown";

/** Longest chain of needs before each step. Needs on steps outside the plan are ignored; a loop is cut, not followed. */
function depths(steps: readonly PlanGraphStep[]) {
  const byKey = new Map(steps.map(step => [step.key, step]));
  const memo = new Map<string, number>();
  const visit = (key: string, path: Set<string>): number => {
    if (memo.has(key)) return memo.get(key)!;
    if (path.has(key)) return 0;
    path.add(key);
    const parents = byKey.get(key)!.needs.filter(need => byKey.has(need));
    const depth = parents.length ? 1 + Math.max(...parents.map(need => visit(need, path))) : 0;
    path.delete(key);
    memo.set(key, depth);
    return depth;
  };
  return new Map(steps.map(step => [step.key, visit(step.key, new Set())]));
}

const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…` : text;

/** Plan graph: shown only for a plan of two or more steps. */
export function PlanGraph({ id, title, steps }: { id: string; title: string; steps: readonly PlanGraphStep[] }) {
  if (steps.length < 2) return null;
  const depth = depths(steps);
  const columns = Math.max(...depth.values()) + 1;
  // Wider boxes when there are few columns; the viewBox scales the whole drawing down to the card on a phone.
  const colW = columns <= 2 ? 132 : columns === 3 ? 108 : 88;
  const hGap = columns <= 2 ? 36 : 26, nodeH = 42, vGap = 12, pad = 4;
  const maxChars = Math.floor((colW - 18) / 6.7);

  // Rows: a step sits level with the first free row at or below the step it needs, so single chains run straight across.
  const row = new Map<string, number>();
  for (let d = 0; d < columns; d++) {
    const taken = new Set<number>();
    for (const step of steps.filter(s => depth.get(s.key) === d)) {
      const parentRows = step.needs.map(need => row.get(need)).filter((r): r is number => r !== undefined);
      let r = parentRows.length ? Math.min(...parentRows) : 0;
      while (taken.has(r)) r++;
      taken.add(r);
      row.set(step.key, r);
    }
  }
  const rows = Math.max(...row.values()) + 1;
  const W = columns * colW + (columns - 1) * hGap + 2 * pad;
  const H = rows * nodeH + (rows - 1) * vGap + 2 * pad;
  const x = (key: string) => pad + depth.get(key)! * (colW + hGap);
  const y = (key: string) => pad + row.get(key)! * (nodeH + vGap);

  const known = new Set(steps.map(step => step.key));
  const labelOf = new Map(steps.map(step => [step.key, step.label]));
  const edges = steps.flatMap(step => step.needs.filter(need => known.has(need)).map(need => ({ from: need, to: step.key, status: step.status })));
  const marker = `plan-arrow-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const counts = new Map<string, number>();
  for (const step of steps) counts.set(word(step.status), (counts.get(word(step.status)) ?? 0) + 1);
  const tally = [...counts].map(([text, n]) => `${n} ${text.toLowerCase()}`).join(", ");
  const waits = steps.filter(step => step.needs.some(need => known.has(need)))
    .map(step => `${step.label} waits for ${step.needs.filter(need => known.has(need)).map(need => labelOf.get(need)).join(" and ")}`);
  const label = `${title}: ${steps.length} steps. ` + steps.map(step => {
    const needs = step.needs.filter(need => known.has(need)).map(need => labelOf.get(need));
    return `${step.label}${needs.length ? `, needs ${needs.join(" and ")}` : ""}, ${word(step.status).toLowerCase()}`;
  }).join("; ") + ".";

  return <figure className={styles.figure}>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} style={{ maxInlineSize: `${W}px`, minInlineSize: `${W}px` }} role="img" aria-label={label}>
      <defs>
        <marker id={marker} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L8 4L0 8Z" className={styles.arrowHead} />
        </marker>
      </defs>
      {edges.map(edge => {
        const x1 = x(edge.from) + colW, y1 = y(edge.from) + nodeH / 2;
        const x2 = x(edge.to) - 2, y2 = y(edge.to) + nodeH / 2;
        const mid = (x1 + x2) / 2;
        return <path key={`${edge.from}-${edge.to}`} d={`M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`}
          className={styles.edge} data-status={edge.status} markerEnd={`url(#${marker})`} />;
      })}
      {steps.map(step => <g key={step.key} className={styles.node} data-status={step.status} transform={`translate(${x(step.key)} ${y(step.key)})`}>
        <title>{`${step.label}: ${word(step.status)}`}</title>
        <rect width={colW} height={nodeH} rx={8} className={styles.box} />
        <rect x={3} y={8} width={3} height={nodeH - 16} rx={1.5} className={styles.stripe} />
        <text x={12} y={17} className={styles.name}>{clip(step.label, maxChars)}</text>
        <text x={12} y={32} className={styles.state}>{clip(word(step.status), maxChars)}</text>
      </g>)}
    </svg>
    <figcaption className={styles.note}>{waits.length ? `${waits.join(". ")}. ` : "No step waits for another. "}{tally[0].toUpperCase() + tally.slice(1)}.</figcaption>
  </figure>;
}
