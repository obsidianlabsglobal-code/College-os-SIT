"use client";

import { useState } from "react";
import styles from "./timetable.module.css";
import { classesNeeded } from "../../lib/attendance-math";

export function AttendanceForecast({present,recorded,target,source}:{present:number;recorded:number;target:number|null;source:string|null}) {
  const [future,setFuture] = useState("5");
  const [expected,setExpected] = useState("5");
  const total=Number(future), attending=Number(expected);
  const valid= future!=="" && expected!=="" && Number.isInteger(total) && Number.isInteger(attending)
    && total>=0 && total<=100 && attending>=0 && attending<=total;
  return <details className={styles.forecast}>
    <summary>Try an attendance scenario</summary>
    {target !== null && <p>Planning target {target}% · {source}</p>}
    {target !== null && (() => { const needed = classesNeeded(present,recorded,target); return <p className="meta">
      {needed === null ? "The planning target can no longer be reached." : needed === 0 ? "You are at or above the planning target."
        : `Attending the next ${needed} consecutive class${needed === 1 ? "" : "es"} reaches the planning target.`}</p>; })()}
    {/* Design Bible what-if slider: drag, or type the exact number in the box beside it. Both edit the same figures. */}
    <div className={styles.whatIf}>
      <label className={styles.slide}><span>Slide: classes still to come <b>{valid ? total : "—"}</b></span>
        <input type="range" min={0} max={60} value={Math.min(60, Number(future) || 0)}
          onChange={event=>{ const next = event.target.value; setFuture(next); if (Number(expected) > Number(next)) setExpected(next); }} /></label>
      <label className={styles.slide}><span>Slide: of those, classes you attend <b>{valid ? attending : "—"}</b></span>
        <input type="range" min={0} max={Math.min(60, Number(future) || 0)} value={Math.min(Number(future) || 0, Number(expected) || 0)}
          onChange={event=>setExpected(event.target.value)} /></label>
      {valid && <span className={styles.whatIfBar} role="img" aria-label={`Projected ${((present+attending)*100/(recorded+total)).toFixed(1)}% against ${target ?? "no"} target`}>
        <span style={{ width: `${(present+attending)*100/(recorded+total)}%` }} data-low={target !== null && 100*(present+attending) < target*(recorded+total) || undefined} />
        {target !== null && <i style={{ left: `${target}%` }} />}
      </span>}
    </div>
    <div className="row">
      <label>Future recorded classes<input type="number" min={0} max={100} value={future}
        onChange={event=>setFuture(event.target.value)} /></label>
      <label>Classes you would attend<input type="number" min={0} max={100} value={expected}
        onChange={event=>setExpected(event.target.value)} /></label>
    </div>
    <p className="meta" role="status">{valid
      ? `Projected ${((present+attending)*100/(recorded+total)).toFixed(1)}% · ${present+attending} of ${recorded+total} classes`
      : "Enter whole numbers. Classes attended must be between zero and the number of future classes."}</p>
    {target !== null && valid && <p role="status">{100*(present+attending) >= target*(recorded+total)
      ? "This scenario meets the planning target." : "This scenario falls below the planning target."} Official eligibility is assessed separately.</p>}
  </details>;
}
