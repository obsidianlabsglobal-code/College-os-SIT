"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { walkthroughAction } from "../actions/guide";
import type { TourStep } from "../../lib/guide-content";

// ID-017: the first sign-in walkthrough. A modal dialog keeps focus inside; each step outlines its section of the page
// when that section is shown. Finishing, skipping or "Don't show again" is saved for the member before it closes.
export function Walkthrough({ steps, institution, role }: { steps: TourStep[]; institution: string; role: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const [index, setIndex] = useState(0);
  const [off, setOff] = useState(false);
  const [saving, setSaving] = useState(false);
  const step = steps[index], last = index === steps.length - 1;

  // showModal focuses the first control (the "Don't show again" box); start on the main button instead.
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); primary.current?.focus(); }, []);
  useEffect(() => {
    const target = step.target ? document.querySelector<HTMLElement>(step.target) : null;
    if (!target?.getClientRects().length) return;
    target.setAttribute("data-guide-target", "");
    target.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    return () => target.removeAttribute("data-guide-target");
  }, [step]);

  async function close(outcome: "finished" | "skipped") {
    if (saving) return;
    setSaving(true);
    await walkthroughAction(institution, role, off ? "turned_off" : outcome).catch(() => false);
    dialog.current?.close();
    const url = new URL(location.href);
    if (url.searchParams.has("tour")) { url.searchParams.delete("tour"); history.replaceState(null, "", url); }
  }
  // Tab and Shift+Tab wrap inside the dialog, so focus never reaches the page or the browser bar behind it.
  function trap(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")];
    const [first, end] = [controls[0], controls[controls.length - 1]];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); end.focus(); }
    else if (!event.shiftKey && document.activeElement === end) { event.preventDefault(); first.focus(); }
  }

  return <dialog ref={dialog} className="workspace-sheet guide-tour" aria-labelledby="guide-title" aria-describedby="guide-text"
    onKeyDown={trap} onCancel={event => { event.preventDefault(); void close("skipped"); }}>
    <p className="meta" aria-live="polite">Step {index + 1} of {steps.length}</p>
    <h2 id="guide-title">{step.title}</h2>
    <p id="guide-text">{step.text}</p>
    <label><input type="checkbox" checked={off} onChange={event => setOff(event.target.checked)} /> Don’t show again</label>
    <div className="row guide-tour-controls">
      {index > 0 && <button type="button" className="button secondary" onClick={() => setIndex(index - 1)}>Back</button>}
      {!last && <button type="button" className="button secondary" disabled={saving} onClick={() => close("skipped")}>Skip</button>}
      <button ref={primary} type="button" className="button" disabled={saving} onClick={() => last ? close("finished") : setIndex(index + 1)}>{last ? "Done" : "Next"}</button>
    </div>
  </dialog>;
}
