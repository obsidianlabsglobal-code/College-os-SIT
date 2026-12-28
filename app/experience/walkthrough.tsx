"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { walkthroughAction } from "../actions/guide";
import type { TourStep } from "../../lib/guide-content";

// ID-017: the first sign-in tour. The screen dims, one real part of the page or menu is lit, and a small card beside it
// says what it is. Steps whose part is not on the screen are skipped; on a phone a menu page that sits under More lights
// the More button. A modal dialog keeps focus inside; finishing, skipping or "Don't show again" is saved before it closes.
type Found = { el: HTMLElement | null; viaMore: boolean };
type Box = { top: number; left: number; width: number; height: number };
const PAD = 6, GAP = 12, GUTTER = 16;

// checkVisibility also knows a link inside a closed menu group, which still has a box in newer browsers but is not on the screen.
const shown = (el: Element | null | undefined): el is HTMLElement => !!el && el.getClientRects().length > 0 && (el.checkVisibility?.() ?? true);
function find(step: TourStep): Found | null {
  if (step.menu) {
    const links = [...document.querySelectorAll<HTMLElement>(`#workspace-navigation a[href^='${step.menu}?']`)];
    const link = links.find(shown);
    if (link) return { el: link, viaMore: false };
    // Phones open the rest from the dock's More; on a laptop the page sits in a closed group of the side menu, so that group is lit.
    const more = links.map(l => l.closest("details")?.querySelector<HTMLElement>("summary")).find(shown)
      ?? [...document.querySelectorAll<HTMLElement>("#workspace-navigation .more-trigger")].find(shown);
    return links.length && more ? { el: more, viaMore: true } : null;
  }
  if (!step.target) return { el: null, viaMore: false };
  const el = [...document.querySelectorAll<HTMLElement>(step.target)].find(shown);
  return el ? { el, viaMore: false } : null;
}
const same = (a: Box | null, b: Box | null) => a === b || (!!a && !!b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches || !!document.querySelector("[data-motion=reduce]");

export type TourOutcome = "finished" | "skipped" | "turned_off";
/** The card's own words; the NEXUS Driver bus-phone app passes Kannada or English. */
export type TourWords = { step: (n: number, total: number) => string; again: string; back: string; skip: string; next: string; done: string; more: string };
const english: TourWords = { step: (n, total) => `Step ${n} of ${total}`, again: "Don’t show again", back: "Back", skip: "Skip", next: "Next", done: "Done",
  more: " Open this part of the menu to find it." };

/** save: how the choice is kept. The web page saves it for the signed-in member; the bus-phone app passes its own. */
export function Walkthrough({ steps, institution, role, save, words = english }: { steps: TourStep[]; institution?: string; role?: string;
  save?: (outcome: TourOutcome) => Promise<unknown>; words?: TourWords }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const [cur, setCur] = useState(0);
  // Indexes of the steps whose part is on the screen now. Today fills in as it loads, so this is checked every frame.
  const [list, setList] = useState<number[] | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [place, setPlace] = useState<CSSProperties>({ opacity: 0 });
  const [off, setOff] = useState(false);
  const [saving, setSaving] = useState(false);
  const current = useRef(cur);
  // Today's sections arrive a moment after the menu, and can be swapped out for a moment while it refreshes. So for the
  // first 2.5 seconds every step counts as coming, and later a part counts as gone only after a second away.
  const present = (i: number) => { const s = seen.current; return s.start < 0 || s.at - s.start < 2500 || s.at - s.times[i] < 1000; };
  // When each step's part was last on the screen (animation-frame time), and the time of the latest check.
  const seen = useRef({ times: steps.map(() => -Infinity), at: 0, start: -1 });
  useEffect(() => { current.current = cur; }, [cur]);

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    primary.current?.focus();
    let frame = 0, lit: HTMLElement | null = null, scrolledFor = -1, prevList = "", prevBox: Box | null = null;
    const loop = (t: number) => {
      // A page change inside the app can move focus to the page behind the tour; bring it back to the main button.
      if (dialog.current?.open && !dialog.current.contains(document.activeElement)) primary.current?.focus();
      if (seen.current.start < 0) seen.current.start = t;
      for (const [i, step] of steps.entries()) if (find(step)) seen.current.times[i] = t;
      seen.current.at = t;
      const now = steps.flatMap((_, i) => present(i) ? [i] : []), key = now.join();
      if (key !== prevList) { prevList = key; setList(now); }
      // The current step's part went away (or never came): move on to the next one that is on the screen.
      if (!now.includes(current.current)) {
        const next = now.find(i => i > current.current) ?? now[now.length - 1] ?? 0;
        current.current = next; setCur(next);
      }
      const el = find(steps[current.current])?.el ?? null;
      if (el !== lit) {
        lit?.removeAttribute("data-guide-target");
        lit = el;
        el?.setAttribute("data-guide-target", "");
        // Scroll only when the step changes, not when Today swaps the same part back in.
        if (el && scrolledFor !== current.current) {
          scrolledFor = current.current;
          const tall = el.getBoundingClientRect().height > innerHeight * 0.6;
          el.scrollIntoView({ block: tall ? "start" : "center", inline: "nearest", behavior: reduced() ? "auto" : "smooth" });
        }
      }
      const r = el?.getBoundingClientRect();
      const spot = r ? { top: Math.round(r.top - PAD), left: Math.round(r.left - PAD), width: Math.round(r.width + PAD * 2), height: Math.round(r.height + PAD * 2) } : null;
      if (!same(prevBox, spot)) { prevBox = spot; setBox(spot); }
      const c = card.current;
      if (c) {
        const w = c.offsetWidth, h = c.offsetHeight, vw = document.documentElement.clientWidth, vh = innerHeight;
        let top: number, left: number;
        if (!spot) { top = Math.max(GUTTER, (vh - h) / 2); left = (vw - w) / 2; }
        else {
          const below = spot.top + spot.height + GAP, above = spot.top - GAP - h;
          top = below + h <= vh - GUTTER ? below : above >= GUTTER ? above : vh - h - GUTTER;
          left = Math.min(Math.max(spot.left + spot.width / 2 - w / 2, GUTTER), vw - w - GUTTER);
        }
        top = Math.round(top); left = Math.round(left);
        setPlace(p => p.top === top && p.left === left ? p : { top, left });
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(frame); lit?.removeAttribute("data-guide-target"); };
  }, [steps]);

  const step = steps[cur], viaMore = !!list && !!find(step)?.viaMore;
  const position = list ? Math.max(list.indexOf(cur), 0) : 0, total = list?.length || 1;
  const after = list?.find(i => i > cur), before = list?.filter(i => i < cur).pop();
  const last = !!list && after === undefined;

  async function close(outcome: "finished" | "skipped") {
    if (saving) return;
    setSaving(true);
    const chosen = off ? "turned_off" : outcome;
    await (save ? save(chosen) : walkthroughAction(institution ?? "", role ?? "", chosen)).catch(() => false);
    dialog.current?.close();
    const url = new URL(location.href);
    if (url.searchParams.has("tour")) { url.searchParams.delete("tour"); history.replaceState(null, "", url); }
  }
  // Read the page when pressed, so a press before the first check still moves on.
  const onScreen = () => steps.flatMap((step, i) => find(step) || present(i) ? [i] : []);
  const next = () => { const n = onScreen().find(i => i > cur); if (n === undefined) void close("finished"); else setCur(n); };
  const back = () => { const b = onScreen().filter(i => i < cur).pop(); if (b !== undefined) setCur(b); };
  // Tab and Shift+Tab wrap inside the card; the arrow keys move between steps.
  function keys(event: KeyboardEvent<HTMLDialogElement>) {
    const typing = event.target instanceof HTMLInputElement;
    if (event.key === "ArrowRight" && !typing) { event.preventDefault(); next(); return; }
    if (event.key === "ArrowLeft" && !typing) { event.preventDefault(); back(); return; }
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")];
    const [first, end] = [controls[0], controls[controls.length - 1]];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); end.focus(); }
    else if (!event.shiftKey && document.activeElement === end) { event.preventDefault(); first.focus(); }
  }

  return <dialog ref={dialog} className="guide-tour" aria-labelledby="guide-title" aria-describedby="guide-text"
    onKeyDown={keys} onCancel={event => { event.preventDefault(); void close("skipped"); }}>
    {box ? <div className="guide-spotlight" aria-hidden="true" style={box} /> : <div className="guide-scrim" aria-hidden="true" />}
    <div ref={card} className="guide-card" style={place}>
      <p className="meta" aria-live="polite">{words.step(position + 1, total)}</p>
      <h2 id="guide-title">{step.title}</h2>
      <p id="guide-text">{step.text}{viaMore && words.more}</p>
      <label><input type="checkbox" checked={off} onChange={event => setOff(event.target.checked)} /> {words.again}</label>
      <div className="row guide-tour-controls">
        {before !== undefined && <button type="button" className="button secondary" onClick={back}>{words.back}</button>}
        {!last && <button type="button" className="button secondary" disabled={saving} onClick={() => close("skipped")}>{words.skip}</button>}
        <button ref={primary} type="button" className="button" disabled={saving} onClick={next}>{last ? words.done : words.next}</button>
      </div>
    </div>
  </dialog>;
}
