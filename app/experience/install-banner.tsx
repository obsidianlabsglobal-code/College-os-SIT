"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import styles from "./install-banner.module.css";

// ID-016: whenever College OS runs in a browser tab rather than the installed app, invite the person to install it.
// Where the browser allows it (Android Chrome, Edge, desktop Chrome) the banner has a one-tap "Install NEXUS" button that
// opens the browser's own install dialog. Elsewhere (iPhone Safari has no such dialog) it links to the install guide.
// "Not now" hides it for this visit only (sessionStorage); it never shows inside the installed app. The quiet line on home waits for the
// third visit on this device: on the first two, home is only about the day.
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

// The browser offers installation once per page load, often before this banner is on screen, so keep the offer here.
let offer: InstallEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", event => { event.preventDefault(); offer = event as InstallEvent; notify(); });
  window.addEventListener("appinstalled", () => { offer = null; notify(); });
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const noSubscribe = () => () => {};

function inBrowserTab() {
  const installed = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  try { return !installed && sessionStorage.getItem("nexus-install-dismissed") !== "1"; } catch { return !installed; }
}

/** Visits of this device, this one counted (a visit is one tab from opening to closing). Without storage there is no telling: 0. */
function visits() {
  try {
    if (sessionStorage.getItem("nexus-visit") !== "1") {
      sessionStorage.setItem("nexus-visit", "1");
      localStorage.setItem("nexus-visits", String(Number(localStorage.getItem("nexus-visits")) + 1 || 1));
    }
    return Number(localStorage.getItem("nexus-visits"));
  } catch { return 0; }
}
export const INSTALL_FROM_VISIT = 3;
const returning = () => visits() >= INSTALL_FROM_VISIT && inBrowserTab();

/** installableOnly: show only where the browser can install in one tap (the sign-in pages). inline: the last quiet line of a page
 * instead of a card floating over it, so it never covers someone's work. */
export function InstallBanner({ installableOnly = false, inline = false }: { installableOnly?: boolean; inline?: boolean }) {
  const eligible = useSyncExternalStore(noSubscribe, inline ? returning : inBrowserTab, () => false);  // false on the server: no hydration mismatch
  const canInstall = useSyncExternalStore(subscribe, () => offer !== null, () => false);
  const [closed, setClosed] = useState(false);
  // The browser only offers installation once the page's service worker is registered.
  useEffect(() => { if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => undefined); }, []);
  if (!eligible || closed || (installableOnly && !canInstall)) return null;
  const install = async () => {
    const event = offer;
    if (!event) return;
    await event.prompt();
    const { outcome } = await event.userChoice;
    offer = null; notify();
    if (outcome === "accepted") setClosed(true);
  };
  return <aside className={inline ? styles.inline : `install-banner row ${styles.banner}`} aria-label="Install College OS">
    <span>{inline ? "Keep College OS on your home screen." : "Get NEXUS as an app for alerts and one-tap access."}</span>
    {canInstall ? <button type="button" className={inline ? "button secondary" : "button"} onClick={install}>Install NEXUS</button>
      : <Link className={inline ? "button secondary" : "button"} href="/get-app">How to install</Link>}
    <button type="button" className="button secondary" onClick={() => { try { sessionStorage.setItem("nexus-install-dismissed", "1"); } catch { /* ignore */ } setClosed(true); }}>Not now</button>
  </aside>;
}
