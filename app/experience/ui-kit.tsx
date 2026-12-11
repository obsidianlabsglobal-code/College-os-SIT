"use client";

// Shared shell kit (Design Bible p6-p9, 11 Dec): small progressive enhancements. Every native control stays native and
// works without JavaScript; these only add to it once the page is running.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import styles from "./ui-kit.module.css";

/* ---------- Row 377: provenance line on a home card ---------- */

/** "From <source> · updated <time>": where a card's numbers come from and how fresh they are. Pass already-formatted text. */
export function Provenance({ source, time, word = "updated" }: { source: string; time?: string; word?: "updated" | "as of" }) {
  return <p className={styles.provenance}>From {source}{time && <> · {word} {time}</>}</p>;
}

/* ---------- Row 291: the 6-digit code drawn as cells, with the next cell marked ---------- */

/** One real input (paste, SMS and email autofill, screen readers and tests keep working). The CSS draws six cells and
 * marks the next one to fill from --filled. */
export function CodeInput({ defaultValue, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> & { defaultValue?: string }) {
  const mark = (input: HTMLInputElement) => input.style.setProperty("--filled", String(Math.min(6, input.value.length)));
  return <input {...props} defaultValue={defaultValue} style={{ ["--filled" as string]: Math.min(6, defaultValue?.length ?? 0) }}
    onInput={event => mark(event.currentTarget)} onFocus={event => mark(event.currentTarget)} />;
}

/* ---------- Row 382: a long form's typed words kept on this phone until it is sent ---------- */

type Draft = { at: number; values: Record<string, string> };
const DRAFT_PREFIX = "nexus-draft-v1:";
const DRAFT_DAYS = 7;

function draftFields(form: HTMLFormElement) {
  return Array.from(form.elements).filter((field): field is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement => {
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) return false;
    if (!field.name || field.closest("dialog")) return false;
    if (field instanceof HTMLSelectElement) return !field.multiple;
    if (field instanceof HTMLInputElement) return ["text", "email", "number", "date", "time", "url", "tel", "search", "datetime-local"].includes(field.type);
    return true;
  });
}
const isDefault = (field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => field instanceof HTMLSelectElement
  ? Array.from(field.options).every(option => option.selected === option.defaultSelected) : field.value === field.defaultValue;

/** Keeps what was typed into a long form in this browser's storage, restores it on the next visit, and forgets it once the
 * form is sent (call clear) or the person discards it. Off when key is null. */
export function useFormDraft(form: RefObject<HTMLFormElement | null>, key: string | null) {
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const clear = useCallback(() => {
    if (key) { try { localStorage.removeItem(key); } catch { /* storage blocked: nothing kept */ } }
    setSavedAt(null);
  }, [key]);
  useEffect(() => {
    const element = form.current;
    if (!key || !element) return;
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? "null") as Draft | null;
      if (stored && Date.now() - stored.at < DRAFT_DAYS * 86_400_000) {
        let restored = false;
        for (const field of draftFields(element)) {
          const value = stored.values[field.name];
          if (value === undefined || !isDefault(field)) continue;
          if (field instanceof HTMLSelectElement && !Array.from(field.options).some(option => option.value === value)) continue;
          field.value = value;
          restored = true;
        }
        // Restoring a draft is not a change of mind: no state is set while the effect runs, only after it.
        if (restored) queueMicrotask(() => setSavedAt(new Date(stored.at)));
      } else if (stored) localStorage.removeItem(key);
    } catch { /* storage blocked or a broken entry: start empty */ }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const fields = draftFields(element);
        try {
          if (fields.every(isDefault)) { localStorage.removeItem(key); setSavedAt(null); return; }
          const draft: Draft = { at: Date.now(), values: Object.fromEntries(fields.map(field => [field.name, field.value])) };
          localStorage.setItem(key, JSON.stringify(draft));
          setSavedAt(new Date(draft.at));
        } catch { /* storage full or blocked: the form still works */ }
      }, 500);
    };
    element.addEventListener("input", save);
    element.addEventListener("change", save);
    return () => { clearTimeout(timer); element.removeEventListener("input", save); element.removeEventListener("change", save); };
  }, [form, key]);
  return { savedAt, clear };
}

export function DraftStatus({ savedAt, onDiscard }: { savedAt: Date | null; onDiscard: () => void }) {
  if (!savedAt) return null;
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(savedAt);
  return <p className={styles.draft}><span className={styles.draftDot} aria-hidden="true" />Draft saved on this phone at {time}
    <button type="button" className={styles.linkButton} onClick={onDiscard}>Discard draft</button></p>;
}

/** Signing out forgets every unsent draft, so the next person on a shared phone never sees them. */
export function ForgetDraftsOnSignOut() {
  useEffect(() => {
    const onSubmit = (event: SubmitEvent) => {
      if (!(event.target instanceof HTMLFormElement) || !event.target.matches("[data-sign-out]")) return;
      try { Object.keys(localStorage).filter(key => key.startsWith(DRAFT_PREFIX)).forEach(key => localStorage.removeItem(key)); } catch { /* blocked */ }
    };
    document.addEventListener("submit", onSubmit, true);
    return () => document.removeEventListener("submit", onSubmit, true);
  }, []);
  return null;
}

export const draftKey = (parts: (string | undefined)[]) => parts.every(Boolean) ? DRAFT_PREFIX + parts.join(":") : null;

/* ---------- Row 376: a filter box above long lists of choices ---------- */

const LONG_LIST = 12;

/** Adds a small "Narrow these choices" box above every single-choice list in the form with more than 12 choices. The native
 * list keeps its own label and value; matching choices stay, the rest hide, and the box says how many are shown. */
export function useChoiceFilters(form: RefObject<HTMLFormElement | null>, ready: boolean) {
  const added = useRef(new Map<HTMLSelectElement, HTMLElement>());
  useEffect(() => {
    const element = form.current;
    if (!ready || !element) return;
    for (const [select, box] of added.current) if (!select.isConnected || !element.contains(select)) { box.remove(); added.current.delete(select); }
    for (const select of Array.from(element.querySelectorAll("select"))) {
      if (select.multiple || select.closest("dialog")) continue;
      const choices = Array.from(select.options).filter(option => option.value !== "");
      const anchor: Element = select.closest("label") && element.contains(select.closest("label")) ? select.closest("label")! : select;
      const existing = added.current.get(select);
      if (existing) { if (existing.nextElementSibling !== anchor) anchor.before(existing); continue; }
      if (choices.length <= LONG_LIST) continue;
      const box = document.createElement("div");
      box.className = styles.filter;
      const input = document.createElement("input");
      input.type = "search";
      input.autocomplete = "off";
      input.placeholder = "Type a few letters";
      input.setAttribute("aria-label", "Narrow these choices");
      const count = document.createElement("span");
      count.className = styles.filterCount;
      count.setAttribute("aria-live", "polite");
      const total = () => Array.from(select.options).filter(option => option.value !== "").length;
      count.textContent = `${total()} choices`;
      const apply = () => {
        const words = input.value.trim().toLowerCase();
        let shown = 0;
        for (const option of Array.from(select.options)) {
          if (option.value === "") continue;
          const match = !words || option.text.toLowerCase().includes(words);
          option.hidden = !match && !option.selected;
          if (match) shown += 1;
        }
        count.textContent = words ? `${shown} of ${total()}` : `${total()} choices`;
      };
      input.addEventListener("input", apply);
      input.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        const words = input.value.trim().toLowerCase();
        const first = Array.from(select.options).find(option => option.value !== "" && !option.disabled && option.text.toLowerCase().includes(words));
        if (first && words && select.value !== first.value) { select.value = first.value; select.dispatchEvent(new Event("change", { bubbles: true })); }
        select.focus();
      });
      element.addEventListener("reset", () => { input.value = ""; queueMicrotask(apply); });
      box.append(input, count);
      anchor.before(box);
      added.current.set(select, box);
    }
  });
  useEffect(() => { const boxes = added.current; return () => { boxes.forEach(box => box.remove()); boxes.clear(); }; }, []);
}

/* ---------- Row 380: show or hide columns of a long staff table ---------- */

/** Wrap one long table: a small "Columns" menu hides and shows its columns (the first column always stays). Without
 * JavaScript every column shows. The choice is kept on this phone when storageKey is given. */
export function ColumnPicker({ columns, children, storageKey }: { columns: string[]; children: ReactNode; storageKey?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [hidden, setHidden] = useState<number[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    queueMicrotask(() => {
      try { if (storageKey) setHidden((JSON.parse(localStorage.getItem(`nexus-columns-v1:${storageKey}`) ?? "[]") as number[]).filter(n => n > 0 && n < columns.length)); }
      catch { /* start with every column */ }
      setLoaded(true);
    });
  }, [storageKey, columns.length]);
  const toggle = (index: number) => setHidden(current => {
    const next = current.includes(index) ? current.filter(n => n !== index) : [...current, index];
    try { if (storageKey) localStorage.setItem(`nexus-columns-v1:${storageKey}`, JSON.stringify(next)); } catch { /* not kept */ }
    return next;
  });
  const rule = hidden.map(index => `[data-column-picker="${id}"] tr > :nth-child(${index + 1})`).join(",");
  return <div className={styles.columns} data-column-picker={id}>
    {rule && <style>{`${rule}{display:none}`}</style>}
    <details className={styles.columnMenu}>
      <summary>Columns{hidden.length > 0 && ` · ${columns.length - hidden.length} of ${columns.length} shown`}</summary>
      <fieldset disabled={!loaded}>
        <legend className={styles.columnLegend}>Show these columns</legend>
        {columns.map((name, index) => <label key={name} className={styles.columnChoice}>
          <input type="checkbox" checked={!hidden.includes(index)} disabled={index === 0} onChange={() => toggle(index)} />{name}</label>)}
      </fieldset>
    </details>
    {children}
  </div>;
}
