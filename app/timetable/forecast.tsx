"use client";

import { useState } from "react";
import styles from "./timetable.module.css";
import { meetsMinimum } from "../../lib/attendance-math";
import type { AttendancePlan } from "../../lib/attendance-insights";

const classes = (n: number) => `${n} class${n === 1 ? "" : "es"}`;
const percent = (part: number, whole: number) => (Math.round(1000 * part / whole) / 10).toFixed(1);

/** One subject's plan for the rest of the term (official figures and the exam rule from the server), then the student's own what-if. */
export function AttendanceForecast({ plan, official = true }: { plan: AttendancePlan; official?: boolean }) {
  const { present, counted, excused, minimum, minimum_source, remaining, advice } = plan;
  const [left, setLeft] = useState(remaining === null ? "" : String(remaining));
  const [miss, setMiss] = useState("0");
  const total = Number(left), missed = Number(miss);
  const valid = left !== "" && miss !== "" && Number.isInteger(total) && Number.isInteger(missed) && total >= 0 && total <= 200 && missed >= 0 && missed <= total;
  const finalPresent = present + total - missed, finalCounted = counted + total;
  const projected = valid && finalCounted ? percent(finalPresent, finalCounted) : null;
  const meets = minimum !== null && meetsMinimum(finalPresent, finalCounted, minimum);
  return <div className={styles.forecast}>
    <dl className={styles.plan}>
      {official && <div><dt>Official so far</dt><dd>{counted ? `${present} of ${classes(counted)} attended · ${percent(present, counted)}%` : "No classes counted yet"}
        {excused > 0 && <span className="meta"> · {excused} excused absence{excused === 1 ? "" : "s"} not counted</span>}</dd></div>}
      <div><dt>College minimum for the exam</dt><dd>{minimum === null ? "Not set yet" : `${minimum}%`}
        {minimum_source && <span className="meta"> · {minimum_source}</span>}</dd></div>
      <div><dt>Classes left this term</dt><dd>{remaining === null ? "Timetable not published yet" : remaining}</dd></div>
    </dl>
    <p><strong>{advice}</strong></p>
    <details>
      <summary>Try your own what-if</summary>
      <p className="meta">A projection from the numbers below, not official attendance. {remaining === null
        ? "The rest of this term's timetable isn't published yet, so enter how many classes you expect."
        : "Classes left is filled in from the published timetable; change it if you like."}</p>
      <div className={styles.whatIf}>
        <label className={styles.slide}><span>Drag to try a number of missed classes <b>{valid ? missed : "—"}</b></span>
          <input type="range" min={0} max={valid ? total : 0} value={valid ? missed : 0} onChange={event => setMiss(event.target.value)} /></label>
        {projected !== null && <span className={styles.whatIfBar} role="img" aria-label={`Projected ${projected}%${minimum === null ? "" : ` against the ${minimum}% minimum`}`}>
          <span style={{ width: `${projected}%` }} data-low={minimum !== null && !meets || undefined} />
          {minimum !== null && <i style={{ left: `${minimum}%` }} />}
        </span>}
      </div>
      <div className="row">
        <label>Classes left this term<input type="number" min={0} max={200} value={left}
          onChange={event => { const next = event.target.value; setLeft(next); if (Number(miss) > Number(next)) setMiss(next === "" ? "0" : next); }} /></label>
        <label>Classes you might miss<input type="number" min={0} max={200} value={miss} onChange={event => setMiss(event.target.value)} /></label>
      </div>
      <p className="meta" role="status">{!valid ? "Enter whole numbers. Classes you might miss must be between zero and the classes left."
        : projected === null ? "No classes are counted or left, so there is nothing to project."
        : `Projection: if you miss ${missed} of ${classes(total)}, you finish at ${projected}% (${finalPresent} of ${finalCounted})${minimum === null ? "."
          : meets ? `, at or above the ${minimum}% minimum.` : `, below the ${minimum}% minimum.`}`}</p>
    </details>
  </div>;
}
