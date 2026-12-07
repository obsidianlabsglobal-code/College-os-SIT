"use client";

import { useEffect } from "react";

/** Registers the offline service worker (public/sw.js); "none" makes the browser check it and its imported script on every update check. Installing is offered by the install banner (install-banner.tsx). */
export function InstallApp() {
  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => undefined);
  }, []);
  return null;
}
