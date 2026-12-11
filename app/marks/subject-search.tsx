"use client";

import { useState } from "react";
import { useClientReady } from "../experience/use-client-ready";
import styles from "../experience/marks-kit.module.css";

// Filters the subject cards of one chooser by name or code as you type. Without JavaScript the box is not shown and every card stays.
export function SubjectSearch({ target, total }: { target: string; total: number }) {
  const ready = useClientReady();
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(total);
  if (!ready || total < 2) return null;
  const filter = (text: string) => {
    setQuery(text);
    const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found = new Set<string>();
    for (const card of document.getElementById(target)?.querySelectorAll<HTMLElement>("[data-subject]") ?? []) {
      const match = words.every(w => card.dataset.subject!.includes(w));
      card.toggleAttribute("data-filtered", !match);
      if (match) found.add(card.dataset.subject!);
    }
    setShown(found.size);
  };
  return <div className={styles.search}>
    <label>Find a subject<input type="search" value={query} onChange={e => filter(e.target.value)} autoComplete="off" enterKeyHint="search" /></label>
    <span className={styles.searchCount} aria-live="polite">{shown} of {total} subjects</span>
    {shown === 0 && <p className={styles.none}>No subject matches “{query.trim()}”.</p>}
  </div>;
}
