"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { createPortal } from "react-dom";
import styles from "./offline-copies.module.css";

// The service worker's page-copy cache (public/offline-copy.js). Deleted here as well as in the worker, so a sign-out clears
// copies even when the worker is not running yet.
const PAGES = "nexus-pages-v1";
const SIGN_IN = /^\/login(\/|$)/;

function clearCopies() {
  navigator.serviceWorker?.controller?.postMessage({ type: "nexus-clear-pages" });
  return window.caches?.delete(PAGES).catch(() => false);
}

/** Pages opened inside the app (no full load) never pass through the worker, so the page hands it a snapshot to keep. */
function snapshotWhenSettled(tries = 4): number {
  return window.setTimeout(() => {
    const worker = navigator.serviceWorker?.controller;
    if (!worker || !navigator.onLine || SIGN_IN.test(location.pathname)) return;
    // Still streaming in (a skeleton is showing): wait for the real content.
    if (document.querySelector("[aria-busy='true']") && tries > 0) { snapshotWhenSettled(tries - 1); return; }
    worker.postMessage({ type: "nexus-save-page", url: location.href, html: "<!doctype html>" + document.documentElement.outerHTML });
  }, 1200);
}

function internalLink(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return null;
  const url = new URL(link.href, location.href);
  if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return null;
  return url;
}

/**
 * Offline and slow-network plumbing for every page:
 * - keeps the last copy of pages opened in the app for the worker to show offline, and wipes them at sign-in and sign-out;
 * - says plainly when the phone is offline, and stops a form from being sent into nothing (the typing stays on the page);
 * - shows a thin progress line from a tap on a link until the next page opens, so a slow connection never looks frozen.
 */
export function OfflineCopies() {
  const pathname = usePathname();
  const first = useRef(true);
  const [offline, setOffline] = useState(false);
  const [blocked, setBlocked] = useState(false);
  // An open window covers the whole page, this note as well, so the note is then shown inside that window.
  const [over, setOver] = useState<HTMLDialogElement | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (SIGN_IN.test(pathname)) { void clearCopies(); return; }
    // A full page load was already kept by the worker as it arrived.
    if (first.current) { first.current = false; return; }
    const timer = snapshotWhenSettled();
    return () => window.clearTimeout(timer);
  }, [pathname]);

  useEffect(() => {
    const sync = () => { setOver(document.querySelector<HTMLDialogElement>("dialog[open]")); setOffline(!navigator.onLine); if (navigator.onLine) setBlocked(false); };
    sync();
    const onSubmit = (event: SubmitEvent) => {
      const form = event.target as HTMLFormElement | null;
      if (form?.hasAttribute("data-sign-out")) void clearCopies();
      // A form that keeps its own unsent work and says so itself (the roll sheet) is left to do that. A window's Close button sends nothing.
      if (navigator.onLine || form?.hasAttribute("data-keeps-unsent") || form?.getAttribute("method")?.toLowerCase() === "dialog") return;
      // Captured on window, before React's own listener: nothing is sent and nothing typed is lost.
      event.preventDefault();
      event.stopPropagation();
      setOver(form?.closest<HTMLDialogElement>("dialog[open]") ?? null);
      setOffline(true);
      setBlocked(true);
    };
    let poll = 0, giveUp = 0;
    const stop = () => { window.clearInterval(poll); window.clearTimeout(giveUp); setLoading(false); };
    const onClick = (event: MouseEvent) => {
      if (!navigator.onLine || !internalLink(event)) return;
      stop();
      const from = location.href;
      // Next.js changes the address when the new page is ready; that ends the line.
      poll = window.setInterval(() => {
        if (location.href === from) return;
        stop();
        if (!SIGN_IN.test(location.pathname)) snapshotWhenSettled();
      }, 150);
      giveUp = window.setTimeout(stop, 10_000);
      setLoading(true);
    };
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    window.addEventListener("submit", onSubmit, true);
    // Closing that window puts the note back on the page. A window's close event does not bubble, so it is caught on the way down.
    const onClose = () => setOver(document.querySelector<HTMLDialogElement>("dialog[open]"));
    window.addEventListener("close", onClose, true);
    window.addEventListener("pageshow", stop);
    window.addEventListener("popstate", stop);
    // Capture on window: Next.js links cancel the click's default before a bubbling listener would see it.
    window.addEventListener("click", onClick, true);
    return () => {
      stop();
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
      window.removeEventListener("submit", onSubmit, true);
      window.removeEventListener("close", onClose, true);
      window.removeEventListener("pageshow", stop);
      window.removeEventListener("popstate", stop);
      window.removeEventListener("click", onClick, true);
    };
  }, []);

  const note = offline && <div className={styles.note} role={blocked ? "alert" : "status"}>
    {blocked ? "You're offline. Nothing was sent; what you typed is still here. Try again when you're connected."
      : "You're offline. You can keep reading; changes can't be sent until you reconnect."}
  </div>;
  return <>
    {loading && <div className={styles.progress} data-nav-progress aria-hidden="true" />}
    {over?.isConnected ? createPortal(note, over) : note}
  </>;
}
