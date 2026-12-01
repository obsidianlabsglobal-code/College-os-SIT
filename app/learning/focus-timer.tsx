"use client";

import { useEffect, useState } from "react";
import { ActionForm } from "../forms";
import { learningAction } from "../actions/learning";
import type { Scope } from "../../lib/scope";

// PL-005: the timer runs in the browser; only the finished minutes and optional topic are recorded.
export function FocusTimer({ context }: { context: Pick<Scope, "institution" | "role"> }) {
  const [length, setLength] = useState(25);
  const [elapsed, setElapsed] = useState(0);
  const [running, setRunning] = useState(false);
  const left = Math.max(length * 60 - elapsed, 0);
  const active = running && left > 0;
  useEffect(() => {
    if (!active) return;
    const tick = setInterval(() => setElapsed(e => e + 1), 1000);
    return () => clearInterval(tick);
  }, [active]);
  const minutes = Math.min(180, Math.max(1, Math.round(elapsed / 60)));
  const clock = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
  return <div className="stack">
    <label>Session length (minutes)<input type="number" min={1} max={180} value={length} disabled={active || elapsed > 0}
      onChange={e => setLength(Math.min(180, Math.max(1, Number(e.target.value) || 1)))} /></label>
    <p className="focus-clock" role="timer" aria-live="off" aria-label={`Focus timer, ${clock} left`}>{clock}</p>
    {left === 0 && <p role="status">Session complete. Record it below.</p>}
    <div className="row">
      <button type="button" className="button" onClick={() => setRunning(r => !r)} disabled={left === 0}>{active ? "Pause" : elapsed ? "Resume" : "Start focus"}</button>
      <button type="button" className="button secondary" onClick={() => { setRunning(false); setElapsed(0); }} disabled={!elapsed}>Reset</button>
    </div>
    {elapsed >= 60 && !active && <ActionForm action={learningAction} context={context} operation="focus" label={`Record ${minutes} minute${minutes === 1 ? "" : "s"}`}>
      <input type="hidden" name="minutes" value={minutes} />
      <label>What you worked on (optional)<input name="topic" maxLength={120} /></label>
    </ActionForm>}
  </div>;
}
