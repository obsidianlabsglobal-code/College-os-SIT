"use client";

import { useEffect, useRef, useState } from "react";
import { APP_VERSION, isNewVersion } from "../../lib/app-version";

const CHECK_GAP_MS = 60_000;
const POLL_MS = 10 * 60_000;

/** True when the person has typed or changed something on this page that a reload would lose. */
function hasUnsavedInput() {
  for (const el of Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select"))) {
    if (el instanceof HTMLSelectElement) { if (Array.from(el.options).some(o => o.selected !== o.defaultSelected)) return true; continue; }
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) { if (el.checked !== el.defaultChecked) return true; continue; }
    if (el instanceof HTMLInputElement && (el.type === "hidden" || el.type === "file")) continue;
    if (el.value !== el.defaultValue) return true;
  }
  return false;
}

/**
 * Keeps an open or installed app on the newest deployment. When the live version changes:
 * - reopening the app (it comes back to the screen) reloads it, unless something typed on the page would be lost;
 * - the next tap on a link inside the app opens it with a full page load, which brings the new version;
 * - a small bar offers "Update" meanwhile.
 * A reload keeps the sign-in cookie, so nobody is signed out. Local and test builds ("dev") never prompt.
 */
export function UpdateWatcher() {
  const [stale, setStale] = useState(false);
  const staleRef = useRef(false);
  const lastCheck = useRef(0);

  useEffect(() => {
    if (APP_VERSION === "dev") return;
    let hiddenSince = 0;
    const check = async (force = false) => {
      const now = Date.now();
      if (staleRef.current || (!force && now - lastCheck.current < CHECK_GAP_MS)) return staleRef.current;
      lastCheck.current = now;
      try {
        const response = await fetch("/api/version", { cache: "no-store", credentials: "same-origin" });
        if (!response.ok) return false;
        const { version } = await response.json() as { version?: unknown };
        if (isNewVersion(APP_VERSION, version)) { staleRef.current = true; setStale(true); }
      } catch { /* offline or blocked: try again later */ }
      return staleRef.current;
    };
    const refreshWorker = () => { navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => undefined); };
    const onVisibility = async () => {
      if (document.visibilityState === "hidden") { hiddenSince = Date.now(); return; }
      refreshWorker();
      const reopened = hiddenSince > 0;
      hiddenSince = 0;
      if (await check(reopened) && reopened && !hasUnsavedInput()) window.location.reload();
    };
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) void check(true).then(s => { if (s && !hasUnsavedInput()) window.location.reload(); }); };
    // The next link tap after a new version is live becomes a full page load instead of an in-app switch.
    const onClick = (event: MouseEvent) => {
      if (!staleRef.current || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search && url.hash)) return;
      event.preventDefault();
      window.location.assign(url.href);
    };
    const onFocus = () => { void check(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("focus", onFocus);
    document.addEventListener("click", onClick, true);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void check(); }, POLL_MS);
    void check(true);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("click", onClick, true);
      window.clearInterval(timer);
    };
  }, []);

  if (!stale) return null;
  return <div className="update-bar" role="status">
    <span>A new version of NEXUS is ready.</span>
    <button type="button" className="button" onClick={() => window.location.reload()}>Update</button>
  </div>;
}
