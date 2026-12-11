"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState, useTransition, type ReactNode } from "react";
import type { ActionState } from "../actions/workflow";
import cal from "./learning-charts.module.css";
import styles from "./learn-tutor.module.css";

// Learning and tutor pieces for Bible rows 38 (reading pane anchors), 39 (source chips), 42 (drag a study block),
// 293 (bento unfold) and 347 (Learning Studio). Only the student's own records are passed in; nothing is drawn without them.

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const clock = (t: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", timeStyle: "short" }).format(new Date(`1970-01-01T${t}:00Z`));
const dayLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/* ---------- 38 Reading pane: section anchors ---------- */

/** "On this page" links for a long reading page; each target is a heading id on the same page. */
export function ReadingNav({ sections }: { sections: readonly { id: string; label: string }[] }) {
  if (sections.length < 2) return null;
  return <nav className={styles.anchors} aria-label="On this page">
    <span className={styles.anchorsTitle}>On this page</span>
    <ul>{sections.map(s => <li key={s.id}><a href={`#${s.id}`}>{s.label}</a></li>)}</ul>
  </nav>;
}

/* ---------- 39 Inline source chips ---------- */

/** Small chips that open each linked material; the words stay "Title (version N)" as before. */
export function SourceChips({ lead, sources }: { lead: string; sources: readonly { id: string; title: string; version: number; href: string }[] }) {
  if (!sources.length) return null;
  return <span className={styles.chips}><span className={styles.chipsLead}>{lead}</span>
    {sources.map((s, i) => <span key={s.id} className={styles.chipItem}><a className={styles.chip} href={s.href}><span><DocIcon />{s.title} (version {s.version})</span></a>
      {i < sources.length - 1 && <span className={styles.comma}>, </span>}</span>)}
  </span>;
}

function DocIcon() {
  return <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
    <path d="M4 1.5h5l3 3v10H4z M9 1.5v3h3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>;
}

/* ---------- 293 Bento unfold ---------- */

/** A card that opens in place to show more (details/summary, so it works before scripts load); the opening slide is
 * skipped for people who ask for less motion. */
export function Unfold({ summary, children, tone, overlay }: { summary: string; children: ReactNode; tone?: "slab";
  /** Sit the closed summary at the end of the line above, so a card does not grow until it is opened. */ overlay?: boolean }) {
  return <details className={overlay ? `${styles.unfold} ${styles.overlay}` : styles.unfold} data-tone={tone}>
    <summary className={styles.unfoldSummary}><span>{summary}</span><Chevron /></summary>
    <div className={styles.unfoldBody}>{children}</div>
  </details>;
}

function Chevron() {
  return <svg className={styles.chevron} viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
    <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** Facts in an unfolded card: a short label and its value, one per row. */
export function UnfoldFacts({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return <dl className={styles.facts}>{rows.map(r => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>;
}

/* ---------- 347 Learning Studio ---------- */

export type StudioTile = { key: string; title: string; href: string | null; count: number; unit: string; detail: string; family: "sky" | "mint" | "lavender" | "apricot" | "rose";
  share?: { done: number; total: number; label: string } };

/** One hub for the student's learning tools: each tile has its live count, a short line on what is waiting, and a link. */
export function LearningStudio({ tiles }: { tiles: readonly StudioTile[] }) {
  return <ul className={styles.studio}>{tiles.map(t => {
    const body = <>
      <span className={styles.tileHead}><strong>{t.title}</strong>{t.href && <span aria-hidden="true">→</span>}</span>
      <span className={styles.tileCount}><b>{t.count}</b> {t.unit}</span>
      {t.share && t.share.total > 0 && <span className={styles.tileBar} role="img" aria-label={`${t.share.done} of ${t.share.total} ${t.share.label}`}>
        <span style={{ inlineSize: `${Math.round(100 * t.share.done / t.share.total)}%` }} /></span>}
      <span className={styles.tileDetail}>{t.detail}</span>
    </>;
    return <li key={t.key} data-family={t.family}>{t.href ? <Link className={styles.tile} href={t.href}>{body}</Link> : <div className={styles.tile}>{body}</div>}</li>;
  })}</ul>;
}

/* ---------- 42 Editable time blocks: drag a block on the week grid ---------- */

export type MovableBlock = { id: string; day: string; start: string; minutes: number; topic: string; done: boolean };

/**
 * Wraps one WeekGrid (learning-charts) and lets the student drag a planned block to another day or start time, in
 * 15-minute steps. On release it submits the same move action as the "Move" form under each block, which stays the
 * keyboard and no-script way. Escape cancels a drag. Done blocks do not move.
 */
export function PlanDrag({ start, blocks, action, context, children }: {
  start: string; blocks: readonly MovableBlock[];
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  context: { institution: string; role: string }; children: ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const [status, setStatus] = useState("");
  const [, startTransition] = useTransition();

  useLayoutEffect(() => {
    const root = wrap.current;
    if (!root) return;
    const base = Date.parse(`${start}T00:00:00Z`);
    const days = Array.from({ length: 7 }, (_, i) => new Date(base + i * 86_400_000).toISOString().slice(0, 10));
    const shown = blocks.filter(b => days.includes(b.day));
    const spans = Array.from(root.querySelectorAll<HTMLElement>(`.${cal.block}`));
    const cols = Array.from(root.querySelectorAll<HTMLElement>(`.${cal.calCol}`));
    // The grid draws day by day, each day's blocks by start time: the same order here pairs each block with its mark.
    if (!shown.length || spans.length !== shown.length || cols.length !== 7) return;
    const ordered = days.flatMap(d => shown.filter(b => b.day === d).sort((a, b) => a.start.localeCompare(b.start)));
    const first = Math.floor(Math.min(...shown.map(b => toMin(b.start))) / 60);
    const last = Math.min(24, Math.max(first + 3, Math.ceil(Math.max(...shown.map(b => toMin(b.start) + b.minutes)) / 60)));
    const range = (last - first) * 60;
    const undo: (() => void)[] = [];

    ordered.forEach((b, i) => {
      const el = spans[i];
      if (b.done) return;
      el.dataset.movable = "";
      const down = (e: PointerEvent) => {
        if (e.button !== 0 || busy.current) return;
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        const rects = cols.map(c => c.getBoundingClientRect());
        const origin = rects[days.indexOf(b.day)];
        const from = toMin(b.start);
        const x0 = e.clientX, y0 = e.clientY;
        let moved = false, target: { day: string; start: string } | null = null, over: HTMLElement | null = null;
        const settle = (keep: boolean) => {
          el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", cancel);
          window.removeEventListener("keydown", key);
          delete el.dataset.moving; if (over) delete over.dataset.drop;
          if (!keep) el.style.transform = "";
        };
        const move = (ev: PointerEvent) => {
          const dy = ev.clientY - y0;
          if (!moved && Math.hypot(ev.clientX - x0, dy) < 6) return;
          moved = true; el.dataset.moving = "";
          let col = rects.findIndex(r => ev.clientX >= r.left && ev.clientX < r.right);
          if (col < 0) col = ev.clientX < rects[0].left ? 0 : 6;
          const raw = from + dy / origin.height * range;
          const at = Math.max(first * 60, Math.min(Math.min(last * 60 - b.minutes, 23 * 60 + 45), Math.round(raw / 15) * 15));
          el.style.transform = `translate(${rects[col].left - origin.left}px, ${(at - from) / range * origin.height}px)`;
          if (over !== cols[col]) { if (over) delete over.dataset.drop; over = cols[col]; over.dataset.drop = ""; }
          target = { day: days[col], start: hhmm(at) };
          setStatus(`Release to move “${b.topic}” to ${dayLabel(target.day)} at ${clock(target.start)}.`);
        };
        const cancel = () => { settle(false); if (moved) setStatus("Move cancelled."); };
        const key = (ev: KeyboardEvent) => { if (ev.key === "Escape") cancel(); };
        const up = () => {
          const to = target;
          if (!moved || !to || (to.day === b.day && to.start === b.start)) { settle(false); if (moved) setStatus("Not moved."); return; }
          settle(true);
          busy.current = true; el.dataset.saving = "";
          setStatus(`Moving “${b.topic}”…`);
          const form = new FormData();
          form.set("institution", context.institution); form.set("role", context.role);
          form.set("block", b.id); form.set("day", to.day); form.set("start", to.start);
          startTransition(async () => {
            const result = await action({}, form);
            busy.current = false; delete el.dataset.saving;
            if (result.error) { el.style.transform = ""; setStatus(result.error); }
            else setStatus(`Moved “${b.topic}” to ${dayLabel(to.day)} at ${clock(to.start)}.`);
          });
        };
        el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", cancel);
        window.addEventListener("keydown", key);
      };
      el.addEventListener("pointerdown", down);
      undo.push(() => { el.removeEventListener("pointerdown", down); delete el.dataset.movable; delete el.dataset.saving; el.style.transform = ""; });
    });
    return () => undo.forEach(f => f());
  }, [start, blocks, action, context.institution, context.role]);

  return <div ref={wrap} className={styles.drag}>
    {children}
    <p className={styles.dragStatus} aria-live="polite">{status}</p>
  </div>;
}
