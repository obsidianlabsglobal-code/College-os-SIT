"use client";

import { wallTime } from "../../../lib/time-format";
import { useRef, useState } from "react";
import styles from "../../experience/services-charts.module.css";

export type Slot = { value: string; time: string; taken: boolean };

// Design Bible row 145 (availability picker): college-hours times on the next weekdays. Tapping one fills the existing
// "Preferred time" box, which stays the one field that is sent; the teacher still accepts or declines. Times that clash with
// one of your own requested or accepted meetings are shown crossed out.
export function SlotPicker({ days }: { days: readonly { label: string; slots: readonly Slot[] }[] }) {
  const root = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState("");
  if (!days.length) return null;
  const pick = (value: string) => {
    const input = root.current?.closest("form")?.querySelector<HTMLInputElement>('input[name="at"]');
    if (!input) return;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    setChosen(value);
  };
  return <div ref={root} className={styles.slotDays} role="group" aria-label="Suggested times in college hours">
    <p className="meta">Tap a time to fill the box above, or type your own. These are college hours, not the teacher&apos;s calendar; the teacher confirms.</p>
    {days.map(day => <div key={day.label} className={styles.slotDay}><span>{day.label}</span>
      <ul className={styles.slots}>{day.slots.map(slot => <li key={slot.value}>
        <button type="button" disabled={slot.taken} aria-pressed={chosen === slot.value} onClick={() => pick(slot.value)}
          title={slot.taken ? "You already have a meeting near this time" : undefined}>{wallTime(slot.time)}{slot.taken ? " (you are busy)" : ""}</button>
      </li>)}</ul></div>)}
  </div>;
}
