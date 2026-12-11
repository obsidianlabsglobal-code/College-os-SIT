"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** Shares the page link (no extra parameters) with the phone's share sheet, or copies it. */
export function ShareButton({ title, className }: { title: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className={className} onClick={async () => {
    const url = window.location.origin + window.location.pathname + window.location.search;
    try {
      if (navigator.share) await navigator.share({ title, url });
      else { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    } catch { /* the person closed the share sheet */ }
  }}>{copied ? "Link copied" : "Share"}</button>;
}

/** Loads the latest bus position and times again. */
export function RefreshButton({ className }: { className?: string }) {
  const router = useRouter();
  return <button type="button" className={className} aria-label="Refresh bus times" onClick={() => router.refresh()}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>
  </button>;
}

/** Remembers the Stops or Map choice for next time. */
export function RememberBusView({ view }: { view: "stops" | "map" }) {
  useEffect(() => { document.cookie = `nexus_bus_view=${view}; path=/; max-age=31536000; samesite=lax`; }, [view]);
  return null;
}
