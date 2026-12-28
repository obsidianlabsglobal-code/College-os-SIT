"use client";

import { useEffect } from "react";

/** A link such as /overview#compare-title points inside a closed part: open what holds it, then go there. */
export function OpenAtHash() {
  useEffect(() => {
    const go = () => {
      const target = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
      if (!target) return;
      for (let at = target.closest("details"); at; at = at.parentElement?.closest("details") ?? null) at.open = true;
      target.scrollIntoView({ block: "start" });
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);
  return null;
}
