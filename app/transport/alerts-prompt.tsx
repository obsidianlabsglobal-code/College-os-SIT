"use client";

import { useEffect, useState } from "react";
import { subscribeGuardianPush, subscribePush, unsubscribeGuardianPush, unsubscribePush } from "../actions/push";
import styles from "./alerts-prompt.module.css";

// Bus alerts on this phone (lib/transport/bus-alerts.ts): the ask to allow notifications, for a rider (student or teacher,
// with their workspace) or a linked parent (with their guardian link). iPhone and iPad only deliver web push to the app
// added to the home screen, so Safari in a tab gets the three Add to Home Screen steps first. Everywhere else: one button
// that asks the browser and stores the subscription through the existing flow, then plain states for on, blocked and
// not supported. The phone fetches each alert from NEXUS; the push service never sees its words.

export type AlertsTarget = { institution: string; role: string } | { guardianLink: string };
type State = "checking" | "install" | "unsupported" | "unavailable" | "off" | "working" | "on" | "blocked";

const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((key.length + 3) % 4)), c => c.charCodeAt(0));
const sameKey = (a: ArrayBuffer | null | undefined, key: string) => {
  if (!a) return true;  // Some browsers do not report it; the server copy is refreshed either way.
  const x = new Uint8Array(a), y = keyBytes(key);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};
function appleTabOnly() {
  const touchMac = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || touchMac;
  const installed = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return apple && !installed;
}
async function registration() {
  if (!(await navigator.serviceWorker.getRegistration())) await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}

export function AlertsPrompt({ publicKey, target }: { publicKey: string | null; target: AlertsTarget }) {
  const [state, setState] = useState<State>("checking");
  const [error, setError] = useState("");
  const parent = "guardianLink" in target;
  const save = (endpoint: string) => "guardianLink" in target ? subscribeGuardianPush(target.guardianLink, endpoint) : subscribePush(target, endpoint);
  const remove = () => "guardianLink" in target ? unsubscribeGuardianPush(target.guardianLink) : unsubscribePush(target);

  useEffect(() => {
    // Browser capabilities are only known on the client; resolve them after mount.
    Promise.resolve().then(async (): Promise<State> => {
      if (appleTabOnly()) return "install";
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
      if (!publicKey) return "unavailable";
      if (Notification.permission === "denied") return "blocked";
      const existing = await (await registration()).pushManager.getSubscription();
      if (!existing || Notification.permission !== "granted" || !sameKey(existing.options?.applicationServerKey, publicKey)) return "off";
      // Already on in this browser: make sure this workspace (or this child's page) has it too.
      const saved = await save(existing.endpoint);
      return saved.ok ? "on" : "off";
    }).then(setState, () => setState("unsupported"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per page; the target does not change while it is open.
  }, []);

  const turnOn = async () => {
    if (!publicKey) return;
    setError("");
    setState("working");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") { setState(permission === "denied" ? "blocked" : "off"); return; }
      const reg = await registration();
      const old = await reg.pushManager.getSubscription();
      // A subscription made with another key cannot be reused: replace it.
      if (old && !sameKey(old.options?.applicationServerKey, publicKey)) await old.unsubscribe();
      const subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const saved = await save(subscription.endpoint);
      if (!saved.ok) { await subscription.unsubscribe(); setError(saved.error); setState("off"); return; }
      setState("on");
    } catch {
      setState(typeof Notification !== "undefined" && Notification.permission === "denied" ? "blocked" : "off");
      setError("Bus alerts were not turned on. Try again.");
    }
  };
  const turnOff = async () => {
    setError("");
    setState("working");
    try {
      await (await (await registration()).pushManager.getSubscription())?.unsubscribe();
      await remove();
      setState("off");
    } catch {
      setState("on");
      setError("Bus alerts could not be turned off. Try again.");
    }
  };

  const stop = parent ? "your child's stop" : "your stop";
  return <section id="bus-alerts" className={styles.panel} aria-labelledby="bus-alerts-title" aria-busy={state === "checking" || state === "working"}>
    <h2 id="bus-alerts-title" className={styles.title}>Bus alerts</h2>
    <p className={styles.reason}>
      {parent ? `Bus alerts: notices about your child's bus, and a heads-up 15, 10, 5 and 2 minutes before it reaches ${stop}.`
        : "Bus alerts: notices about your bus, and a heads-up 15, 10, 5 and 2 minutes before it reaches your stop."}
    </p>
    <div className={styles.body} aria-live="polite">
      {state === "checking" && <p className={styles.note}>Checking this phone…</p>}

      {state === "install" && <div className={styles.install}>
        <p className={styles.text}>On iPhone and iPad, phone alerts only work from the NEXUS app on your home screen, not from a Safari tab. Add it once:</p>
        <ol className={styles.steps}>
          <li className={styles.step}><ShareIcon /><span className={styles.stepText}>Tap the Share button in Safari (at the bottom on iPhone, at the top on iPad).</span></li>
          <li className={styles.step}><AddIcon /><span className={styles.stepText}>Scroll down, tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</span></li>
          <li className={styles.step}><HomeIcon /><span className={styles.stepText}>Open NEXUS from your home screen and come back here to allow bus alerts.</span></li>
        </ol>
      </div>}

      {state === "unsupported" && <p className={styles.text}>This browser cannot show phone alerts. Bus alerts still appear here in the app. On a phone, open NEXUS in Chrome or Safari.</p>}
      {state === "unavailable" && <p className={styles.text}>Phone alerts are not set up on this server yet. Bus alerts still appear here in the app.</p>}

      {(state === "off" || state === "working") && <button type="button" className={styles.allow} onClick={turnOn} disabled={state === "working"}>
        {state === "working" ? "Please wait…" : "Allow bus alerts"}</button>}

      {state === "blocked" && <p className={styles.text}>Alerts are blocked for this site. Allow notifications for NEXUS in your browser or phone settings, then reload this page.</p>}

      {state === "on" && <div className={styles.on}>
        <p className={styles.status}><span className={styles.dot} aria-hidden="true" />Bus alerts are on for this phone.</p>
        <ul className={styles.list}>
          <li className={styles.item}>Notices from the transport office: delays, breakdowns, route changes, cancelled trips and replacement buses.</li>
          <li className={styles.item}>A heads-up when the bus is about 15, 10, 5 and 2 minutes from {stop}, once each, while the driver shares its live position.</li>
        </ul>
        <button type="button" className={styles.off} onClick={turnOff}>Turn off bus alerts</button>
      </div>}

      {error && <p role="alert" className={styles.error}>{error}</p>}
    </div>
  </section>;
}

function ShareIcon() {
  return <svg className={styles.icon} viewBox="0 0 48 48" aria-hidden="true">
    <rect className={styles.iconFrame} x="1" y="1" width="46" height="46" rx="12" />
    <path className={styles.iconLine} d="M17 22h-3v16h20V22h-3M24 9v20M18 15l6-6 6 6" />
  </svg>;
}
function AddIcon() {
  return <svg className={styles.icon} viewBox="0 0 48 48" aria-hidden="true">
    <rect className={styles.iconFrame} x="1" y="1" width="46" height="46" rx="12" />
    <rect className={styles.iconLine} x="13" y="13" width="22" height="22" rx="5" />
    <path className={styles.iconLine} d="M24 18v12M18 24h12" />
  </svg>;
}
function HomeIcon() {
  return <svg className={styles.icon} viewBox="0 0 48 48" aria-hidden="true">
    <rect className={styles.iconFrame} x="1" y="1" width="46" height="46" rx="12" />
    <rect className={styles.iconTile} x="10" y="10" width="11" height="11" rx="3" />
    <rect className={styles.iconTile} x="27" y="10" width="11" height="11" rx="3" />
    <rect className={styles.iconTile} x="10" y="27" width="11" height="11" rx="3" />
    <rect className={styles.iconApp} x="27" y="27" width="11" height="11" rx="3" />
  </svg>;
}
