"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AskItem, AskResult } from "../../lib/ask";
import { Icon } from "../experience/workspace-icon";
import { useClientReady } from "../experience/use-client-ready";
import { Results, Row } from "./results";
import { Voice } from "./voice";
import styles from "./ask.module.css";

// One box for everything, from any page: "/" or Ctrl K on a laptop, one tap on a phone. It finds pages and records, answers what College OS
// already works out, and opens forms filled in. It never sends anything itself. Without JavaScript the button is a link to the Search page.
const OPEN = "nexus:ask";
/** Opens the box from any other button, with words to start from if there are some. */
export const openAsk = (words = "") => window.dispatchEvent(new CustomEvent(OPEN, { detail: words }));

// Kept under the drafts' name so that signing out forgets it too (ForgetDraftsOnSignOut in app/experience/ui-kit.tsx).
const RECENT = 5, WAIT = 220;
type Status = "idle" | "waiting" | "done" | "signed-out" | "failed";

export function AskAnywhere({ institution, role, account }: { institution: string; role: string; account: string }) {
  const ready = useClientReady(), router = useRouter(), page = `/search?${new URLSearchParams({ institution, role })}`, recentKey = `nexus-draft-v1:ask:${account}:${institution}:${role}`;
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null), request = useRef<AbortController | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [text, setText] = useState(""), [shown, setShown] = useState<{ words: string; result: AskResult } | null>(null), [status, setStatus] = useState<Status>("idle"), [recent, setRecent] = useState<AskItem[]>([]);

  const run = useCallback(async (words: string) => {
    clearTimeout(timer.current); request.current?.abort();
    if (words.trim().length < 2) { setShown(null); setStatus("idle"); return null; }
    const mine = new AbortController(); request.current = mine; setStatus("waiting");
    try {
      const response = await fetch("/search/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ institution, role, q: words.trim() }), signal: mine.signal });
      if (response.redirected || response.status === 401 || response.status === 404) { setStatus("signed-out"); return null; }
      if (!response.ok) throw new Error("ask");
      const result = await response.json() as AskResult;
      if (mine.signal.aborted) return null;
      setShown({ words, result }); setStatus("done");
      return result;
    } catch { if (!mine.signal.aborted) setStatus("failed"); return null; }
  }, [institution, role]);
  const type = (words: string) => { setText(words); clearTimeout(timer.current); request.current?.abort(); if (words.trim().length < 2) { setShown(null); setStatus("idle"); } else timer.current = setTimeout(() => void run(words), WAIT); };

  const open = useCallback((words = "") => {
    if (dialog.current?.open) { input.current?.focus(); return; }
    let list: AskItem[] = [];
    try { const saved = JSON.parse(localStorage.getItem(recentKey) ?? "[]") as AskItem[]; if (Array.isArray(saved)) list = saved.filter(x => typeof x?.title === "string" && typeof x.href === "string" && x.href.startsWith("/") && !x.href.startsWith("//")).slice(0, RECENT); } catch { /* storage blocked: no recent choices */ }
    setRecent(list); setText(words); setShown(null); setStatus("idle");
    dialog.current?.showModal(); input.current?.focus();
    if (words) void run(words);
  }, [recentKey, run]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null, typing = !!target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      const slash = event.key === "/" && !typing && !event.ctrlKey && !event.metaKey && !event.altKey, k = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k";
      if (!slash && !k || document.querySelector("dialog[open]") && !dialog.current?.open) return;
      event.preventDefault(); event.stopImmediatePropagation(); open();
    };
    const onOpen = (event: Event) => open(String((event as CustomEvent<unknown>).detail ?? ""));
    window.addEventListener("keydown", onKey, true); window.addEventListener(OPEN, onOpen);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener(OPEN, onOpen); };
  }, [open]);
  useEffect(() => () => { clearTimeout(timer.current); request.current?.abort(); }, []);

  /** Remembers the choice on this phone or laptop only: the page's name and address, without what was typed or filled in. */
  const choose = (item: AskItem) => {
    dialog.current?.close();
    const [front, anchor] = item.href.split("#"), [path, search] = front.split("?"), params = new URLSearchParams(search);
    for (const key of [...params.keys()]) if (key === "fill" || key.startsWith("f_")) params.delete(key);
    const entry: AskItem = { key: item.key, title: item.title, detail: item.key.startsWith("record:") ? "" : item.detail, href: `${path}?${params}${anchor ? `#${anchor}` : ""}`, known: [] };
    try { localStorage.setItem(recentKey, JSON.stringify([entry, ...recent.filter(r => r.href !== entry.href)].slice(0, RECENT))); } catch { /* storage blocked: nothing kept */ }
  };
  const move = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const list = [...(dialog.current?.querySelectorAll<HTMLElement>("[data-ask-result]") ?? [])], at = list.indexOf(document.activeElement as HTMLElement), next = event.key === "ArrowDown" ? at + 1 : at - 1;
    if (!list.length || at < 0 && event.key === "ArrowUp") return;
    event.preventDefault(); (next < 0 ? input.current : list[Math.min(next, list.length - 1)])?.focus();
  };
  const submit = async () => {
    const result = shown?.words === text && status === "done" ? shown.result : await run(text);
    // Only a clear match opens by itself; a guess waits to be chosen.
    if (result?.first && dialog.current?.open) { choose(result.first); router.push(result.first.href); }
  };
  const found = shown?.result, count = found ? (found.answer ? 1 : 0) + found.do.length + found.pages.length + found.records.length : 0;
  return <>
    <a className={styles.trigger} href={page} aria-label="Ask or search" aria-haspopup="dialog" aria-keyshortcuts="/ Control+K" onClick={event => { if (!ready || event.ctrlKey || event.metaKey) return; event.preventDefault(); open(); }}>
      <Icon name="search" size={18} /><span>Ask or search</span><kbd aria-hidden="true">/</kbd></a>
    <dialog ref={dialog} className={`workspace-sheet ${styles.sheet}`} aria-labelledby="ask-anywhere-title" onKeyDown={move} onClose={() => { clearTimeout(timer.current); request.current?.abort(); }}
      onClick={event => { if (event.target === dialog.current) dialog.current?.close(); }}>
      <div className="row spread"><h2 id="ask-anywhere-title">What do you need?</h2><form method="dialog"><button className="button secondary">Close</button></form></div>
      <form role="search" className={styles.bar} onSubmit={event => { event.preventDefault(); void submit(); }}>
        <label className="sr-only" htmlFor="ask-anywhere">Ask or search in your own words</label>
        <input ref={input} id="ask-anywhere" type="text" enterKeyHint="search" autoComplete="off" maxLength={200} value={text} placeholder={role === "student" ? "Try: apply leave Friday" : "Try: notice for my class"} onChange={event => type(event.target.value)} />
        <Voice button="Find" onHeard={words => { clearTimeout(timer.current); request.current?.abort(); setText(words); setShown(null); setStatus("idle"); input.current?.focus(); }} />
        <button className="button">Find</button>
      </form>
      <p className="sr-only" role="status">{status === "waiting" ? "Looking" : status === "done" ? found?.answer ? [found.lead, found.answer.summary, found.also?.summary].filter(Boolean).join(" ") : count ? `${count} ${count === 1 ? "choice" : "choices"}. ${found?.lead ?? ""}` : "Nothing found" : ""}</p>
      {status === "signed-out" ? <p>You are signed out, or this workspace has changed. <a href={page}>Open Search again</a></p>
        : status === "failed" ? <p className="error" role="alert">College OS could not be reached. Check your connection and press Find.</p>
        : found ? <div aria-busy={status === "waiting"}><Results result={found} onChoose={choose} />
          {found.didYouMean && <p>Did you mean <button type="button" className={styles.suggest} onClick={() => type(found.didYouMean!)}>{found.didYouMean}</button>?</p>}</div>
        : recent.length > 0 ? <section aria-label="Recent on this device" className={styles.group}><h3>Recent on this device</h3><ul>{recent.map(item => <li key={item.href}><Row item={item} onChoose={choose} /></li>)}</ul></section>
        : status === "idle" && <p className="meta">Use your own words. You can ask for a page, a person, a form or your own numbers. Nothing is sent until you press the button on a form.</p>}
    </dialog>
  </>;
}
