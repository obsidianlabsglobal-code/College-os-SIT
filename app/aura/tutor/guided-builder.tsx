"use client";

import { useState } from "react";

/** Steps for new guided questions; the server action reads s<n>-* fields and validates them. */
export function GuidedBuilder() {
  const [count, setCount] = useState(1);
  return <>
    <input type="hidden" name="count" value={count} />
    {Array.from({ length: count }, (_, s) => <fieldset key={s} className="stack">
      <legend>Step {s + 1}</legend>
      <label>Guiding question<textarea name={`s${s}-prompt`} required maxLength={1000} rows={2} /></label>
      <label>Hint shown when a key point is missed<textarea name={`s${s}-hint`} required maxLength={1000} rows={2} /></label>
      {[0, 1, 2, 3].map(p => <div key={p} className="stack">
        <label>Key point {p + 1}{p > 0 ? " (optional)" : ""}<input name={`s${s}-p${p}-label`} required={p === 0} maxLength={200} /></label>
        <label>Phrases that show this point, separated by commas<input name={`s${s}-p${p}-phrases`} required={p === 0} maxLength={500} /></label>
      </div>)}
    </fieldset>)}
    <div className="row">
      {count < 12 && <button type="button" className="button secondary" onClick={() => setCount(c => c + 1)}>Add a step</button>}
      {count > 1 && <button type="button" className="button secondary" onClick={() => setCount(c => c - 1)}>Remove the last step</button>}
    </div>
  </>;
}
