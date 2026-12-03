"use client";

import { useEffect } from "react";

/** Registers the offline-page service worker. Installing is offered by the install banner (install-banner.tsx). */
export function InstallApp() {
  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  return null;
}
