"use client";

import { useId, useState } from "react";
import { SplitBars } from "../experience/leadership-charts";
import styles from "../experience/leadership-charts.module.css";

// Design Bible rows 134 and 332: a slider beside the proposal's number box, and a split view of now against the proposal that
// follows it live. The number box and Compare button are the same form as before, so without JavaScript the page still works:
// the split view then shows the value that was compared. Counts come from each section's own sorted values, so moving the
// slider reads nothing new.

export type CurveRow = { key: string; label: string; measured: number; now: number | null; values: readonly number[] };

export function ScenarioSlider({ form, name, label, initial, hidden, rows, nowLabel, title, noun }: {
  form: string; name: string; label: string; initial: number; hidden: readonly (readonly [string, string])[]; rows: readonly CurveRow[];
  nowLabel: string; title: string; noun: string;
}) {
  const [text, setText] = useState(String(initial));
  const live = useId();
  const typed = Number(text), value = Number.isInteger(typed) && typed >= 1 && typed <= 100 ? typed : initial;
  const below = (r: CurveRow) => r.values.filter(v => v < value).length;
  const totalNow = rows.reduce((n, r) => n + (r.now ?? 0), 0), totalProposed = rows.reduce((n, r) => n + below(r), 0);
  const known = rows.some(r => r.now !== null);
  const change = totalProposed - totalNow;
  return <>
    <form method="get" className="row" aria-label={form}>
      {hidden.map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <label>{label}<input name={name} type="number" min={1} max={100} value={text} onChange={e => setText(e.target.value)} required /></label>
      {rows.length > 0 && <span className={styles.slider} style={{ flex: "1 1 12rem" }}>
        <input type="range" min={1} max={100} step={1} value={value} onChange={e => setText(e.target.value)}
          aria-label="Drag to try another value" aria-describedby={live} />
      </span>}
      <button className="button secondary">Compare</button>
    </form>
    {rows.length > 0 && <>
      <p id={live} className={styles.live} aria-live="polite">At {value}%: {totalProposed} {noun} below{known
        ? `, against ${totalNow} under the rule in force (${change === 0 ? "no change" : `${change > 0 ? "+" : "−"}${Math.abs(change)}`}).` : "."}</p>
      <SplitBars title={title} nowLabel={nowLabel} proposedLabel={`Below ${value}%`}
        rows={rows.map(r => ({ key: r.key, label: r.label, now: r.now ?? 0, nowText: r.now === null ? "—" : String(r.now), proposed: below(r), max: Math.max(1, r.measured) }))}
        note={`Each pair of bars is one section, out of its ${noun} with records. Move the slider to see the change at once; press Compare to update the table.`} />
    </>}
  </>;
}
