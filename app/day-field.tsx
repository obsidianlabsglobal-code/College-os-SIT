"use client";

import { useState } from "react";
import { Field } from "./field";
import styles from "./field.module.css";

/** A date box with the likely days as buttons, so the usual answer is one tap. */
export function DayField({ label, name, days, start, required, hint, onDay }: { label: string; name: string; days: { iso: string; label: string }[]; start?: string; required?: boolean; hint?: string; onDay?: (iso: string) => void }) {
  const [day, setDay] = useState(start ?? "");
  const choose = (iso: string) => { setDay(iso); onDay?.(iso); };
  return <div className={styles.field}>
    <Field label={label} name={name} type="date" missing="Choose the first day." required={required} hint={hint} value={day} onChange={event => choose(event.target.value)} />
    <div className={styles.days} role="group" aria-label={`Quick choice: ${label.toLowerCase()}`}>{days.map(d =>
      <button key={d.iso} type="button" aria-pressed={d.iso === day} onClick={() => choose(d.iso)}>{d.label}</button>)}</div>
  </div>;
}
