"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { aheadWait } from "../../lib/open-ahead";

/**
 * The next page starts loading when a finger or the mouse goes down on its link, not when it comes up again: about a tenth of a second
 * sooner on every link in the app. Nothing is asked for before that, so looking at a page costs no extra request, and the page that is
 * asked for is the one that opens (the router waits for this request instead of sending a second one). Whether and when: lib/open-ahead.ts.
 */
export function OpenAhead() {
  const router = useRouter();
  useEffect(() => {
    let timer = 0;
    const forget = () => window.clearTimeout(timer);
    const down = (event: PointerEvent) => {
      forget();
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
      // A link that opens a window on this page (Ask or search) goes nowhere.
      if (!link || link.hasAttribute("aria-haspopup")) return;
      const wait = aheadWait({ here: location, to: new URL(link.href, location.href), target: link.target, download: link.hasAttribute("download"), touch: event.pointerType === "touch",
        still: Boolean(link.closest(".app-sidebar nav")), plain: event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey,
        online: navigator.onLine, connection: (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection });
      if (wait === null) return;
      const go = () => router.prefetch(link.href, { kind: PrefetchKind.FULL });
      if (wait) timer = window.setTimeout(go, wait); else go();
    };
    window.addEventListener("pointerdown", down, { capture: true, passive: true });
    // The finger was scrolling, not pressing.
    window.addEventListener("pointercancel", forget, true);
    return () => { forget(); window.removeEventListener("pointerdown", down, true); window.removeEventListener("pointercancel", forget, true); };
  }, [router]);
  return null;
}
