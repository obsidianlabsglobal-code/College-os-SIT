"use client";

import { useState } from "react";

/** Question blocks for a new practice quiz; the server action reads q<n>-* fields and validates them. */
export function QuizBuilder() {
  const [count, setCount] = useState(1);
  return <>
    <input type="hidden" name="count" value={count} />
    {Array.from({ length: count }, (_, i) => <fieldset key={i} className="stack">
      <legend>Question {i + 1}</legend>
      <label>Question<textarea name={`q${i}-prompt`} required maxLength={1000} /></label>
      {[0, 1, 2, 3].map(o => <div key={o} className="row">
        <label className="row"><input type="radio" name={`q${i}-answer`} value={o} defaultChecked={o === 0} aria-label={`Option ${o + 1} is correct`} /> Correct</label>
        <label style={{ flex: 1 }}>Option {o + 1}{o > 1 ? " (optional)" : ""}<input name={`q${i}-option${o}`} required={o < 2} maxLength={300} /></label>
      </div>)}
      <label>Explanation shown after answering<textarea name={`q${i}-explanation`} required maxLength={2000} /></label>
    </fieldset>)}
    <div className="row">
      {count < 10 && <button type="button" className="button secondary" onClick={() => setCount(c => c + 1)}>Add a question</button>}
      {count > 1 && <button type="button" className="button secondary" onClick={() => setCount(c => c - 1)}>Remove the last question</button>}
    </div>
  </>;
}
