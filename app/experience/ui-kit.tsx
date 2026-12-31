"use client";

// Shared shell kit (Design Bible p6-p9, 11 Dec): small progressive enhancements. Every native control stays native and
// works without JavaScript; these only add to it once the page is running.
import { twelveHourFormat } from "../../lib/time-format";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import styles from "./ui-kit.module.css";

/* ---------- Row 377: provenance line on a home card ---------- */

/** "From <source> · updated <time>": where a card's numbers come from and how fresh they are. Pass already-formatted text. */
export function Provenance({ source, time, word = "updated", className }: { source: string; time?: string; word?: "updated" | "as of"; className?: string }) {
  return <p className={className ? `${styles.provenance} ${className}` : styles.provenance}>From {source}{time && <> · {word} {time}</>}</p>;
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
  const time = twelveHourFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(savedAt);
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
  // The choices exist only while the menu is open, so a column's name never doubles as a second label on the page.
  const [open, setOpen] = useState(false);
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
    <details className={styles.columnMenu} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Columns{hidden.length > 0 && ` · ${columns.length - hidden.length} of ${columns.length} shown`}</summary>
      {open && <fieldset disabled={!loaded}>
        <legend className={styles.columnLegend}>Show these columns</legend>
        {columns.map((name, index) => <label key={name} className={styles.columnChoice}>
          <input type="checkbox" checked={!hidden.includes(index)} disabled={index === 0} onChange={() => toggle(index)} />{name}</label>)}
      </fieldset>}
      {!open && !loaded && <p className={styles.columnNote}>Choosing columns works once the page has finished loading.</p>}
    </details>
    {children}
  </div>;
}

/* ---------- Row 376: chips with a count under a list where several choices can be ticked ---------- */

const CHIPS_SHOWN = 6;

/** Under every group of ticked choices in the form (two or more checkboxes sharing a name, or a list that takes several
 * choices), a quiet line says how many are chosen and shows the chosen ones as chips. The boxes and lists stay native and
 * are the only controls; the chips are a summary, hidden from screen readers, which hear the count instead. */
export function useChoiceChips(form: RefObject<HTMLFormElement | null>, ready: boolean) {
  const added = useRef(new Map<Element, { strip: HTMLElement; update: () => void }>());
  useEffect(() => {
    const element = form.current;
    if (!ready || !element) return;
    for (const [group, entry] of added.current) if (!group.isConnected || !element.contains(group)) { entry.strip.remove(); added.current.delete(group); }
    const groups: { group: Element; choices: () => { text: string; chosen: boolean }[]; anchor: (strip: HTMLElement) => void }[] = [];
    const labelText = (input: HTMLInputElement) => {
      const label = input.closest("label") ?? (input.id ? element.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null);
      if (!label) return input.value;
      const copy = label.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("input, .meta, .sr-only").forEach(node => node.remove());
      return copy.textContent?.replace(/\s+/g, " ").trim() || input.value;
    };
    for (const fieldset of Array.from(element.querySelectorAll("fieldset"))) {
      if (fieldset === element.querySelector(".form-fields") || fieldset.closest("dialog")) continue;
      const boxes = Array.from(fieldset.querySelectorAll<HTMLInputElement>("input[type=checkbox][name]"));
      const names = new Set(boxes.map(box => box.name));
      if (boxes.length < 2 || names.size !== 1 || boxes.every(box => box.disabled)) continue;
      groups.push({ group: fieldset, choices: () => Array.from(fieldset.querySelectorAll<HTMLInputElement>("input[type=checkbox][name]"))
        .map(box => ({ text: labelText(box), chosen: box.checked })),
        anchor: strip => { const legend = fieldset.querySelector(":scope > legend"); if (legend) legend.after(strip); else fieldset.prepend(strip); } });
    }
    for (const select of Array.from(element.querySelectorAll("select[multiple]"))) {
      if (select.closest("dialog")) continue;
      const list = select as HTMLSelectElement;
      groups.push({ group: list, choices: () => Array.from(list.options).filter(option => option.value !== "").map(option => ({ text: option.text, chosen: option.selected })),
        anchor: strip => { const label = list.closest("label"); (label && element.contains(label) ? label : list).after(strip); } });
    }
    for (const { group, choices, anchor } of groups) {
      const existing = added.current.get(group);
      if (existing) { existing.update(); continue; }
      const strip = document.createElement("div");
      strip.className = styles.chips;
      const count = document.createElement("span");
      count.className = styles.chipCount;
      count.setAttribute("aria-live", "polite");
      const list = document.createElement("span");
      list.className = styles.chipList;
      list.setAttribute("aria-hidden", "true");
      const update = () => {
        const all = choices(), chosen = all.filter(choice => choice.chosen);
        count.textContent = `${chosen.length} of ${all.length} chosen`;
        strip.dataset.empty = chosen.length ? "false" : "true";
        // The chip words are drawn from an attribute, so the page's text (and anything that searches it) is unchanged.
        list.replaceChildren(...chosen.slice(0, CHIPS_SHOWN).map(choice => {
          const chip = document.createElement("span");
          chip.className = styles.chip;
          chip.dataset.chip = choice.text;
          return chip;
        }), ...(chosen.length > CHIPS_SHOWN ? [Object.assign(document.createElement("span"), { className: `${styles.chip} ${styles.chipMore}` })] : []));
        const more = list.querySelector(`.${styles.chipMore}`) as HTMLElement | null;
        if (more) more.dataset.chip = `+${chosen.length - CHIPS_SHOWN} more`;
      };
      strip.append(count, list);
      anchor(strip);
      group.addEventListener("change", update);
      element.addEventListener("reset", () => queueMicrotask(update));
      update();
      added.current.set(group, { strip, update });
    }
  });
  useEffect(() => { const strips = added.current; return () => { strips.forEach(entry => entry.strip.remove()); strips.clear(); }; }, []);
}

/* ---------- Row 425: a status tag that changes after a form is sent morphs into its new state ---------- */

const TAG = ".tag";
const tagKeys = (container: Element) => Array.from(container.querySelectorAll(TAG)).map(tag => `${tag.className}|${tag.textContent}`);

/** When a form on the page is sent, watches the record it belongs to (its article, list item, row or region) for a short
 * while. A status tag there that comes back with a new state is marked once, and the CSS plays a short morph (none with
 * reduced motion). Nothing changes without JavaScript, and no tag's text or colour is decided here. */
export function StatusMorph() {
  useEffect(() => {
    const watching = new Map<Element, MutationObserver>();
    const onSubmit = (event: SubmitEvent) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.matches("[data-sign-out]") || form.getAttribute("method")?.toLowerCase() === "get") return;
      const container = form.closest("article, li, tr, [role=region], section");
      if (!container || !container.closest(".app-main")) return;
      watching.get(container)?.disconnect();
      let before = tagKeys(container), frame = 0;
      const observer = new MutationObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (!container.isConnected) { observer.disconnect(); watching.delete(container); return; }
          const tags = Array.from(container.querySelectorAll<HTMLElement>(TAG)), now = tags.map(tag => `${tag.className}|${tag.textContent}`);
          tags.forEach((tag, index) => {
            if (now[index] === before[index] || before.includes(now[index])) return;
            tag.dataset.nxMorph = "";
            const done = () => { delete tag.dataset.nxMorph; tag.removeEventListener("animationend", done); };
            tag.addEventListener("animationend", done);
            setTimeout(done, 1200);
          });
          before = now;
        });
      });
      observer.observe(container, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "data-tone"] });
      watching.set(container, observer);
      setTimeout(() => { observer.disconnect(); if (watching.get(container) === observer) watching.delete(container); }, 20_000);
    };
    document.addEventListener("submit", onSubmit, true);
    return () => { document.removeEventListener("submit", onSubmit, true); watching.forEach(observer => observer.disconnect()); watching.clear(); };
  }, []);
  return null;
}

/* ---------- Rows 378, 389, 423: the tab underline glides between choices that switch without opening a page ---------- */

const GLIDE_GROUP = ".segmented, [role=tablist]";
const chosenIn = (group: Element) => group.querySelector<HTMLElement>(':scope > button[aria-pressed="true"], :scope > [role=tab][aria-selected="true"]');

/** For in-page choices (a segmented group of pressed buttons, or tabs): on the first tap the underline is drawn by the group
 * itself, then glides to the new choice. Links that open another page keep their own underline (no cross-page glide). */
export function TabGlide() {
  useEffect(() => {
    const enhanced = new WeakSet<Element>();
    const place = (group: HTMLElement) => {
      const chosen = chosenIn(group);
      if (!chosen) { delete group.dataset.glide; return; }
      group.style.setProperty("--glide-x", `${chosen.offsetLeft}px`);
      group.style.setProperty("--glide-y", `${chosen.offsetTop + chosen.offsetHeight - 2}px`);
      group.style.setProperty("--glide-w", `${chosen.offsetWidth}px`);
    };
    const resize = new ResizeObserver(entries => entries.forEach(entry => {
      const group = entry.target.closest(GLIDE_GROUP);
      if (group instanceof HTMLElement && group.dataset.glide) place(group);
    }));
    const pressed = new MutationObserver(records => records.forEach(record => {
      const group = (record.target as Element).closest(GLIDE_GROUP);
      if (group instanceof HTMLElement && group.dataset.glide) place(group);
    }));
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest("button, [role=tab]") : null;
      const group = target?.parentElement;
      if (!(group instanceof HTMLElement) || !group.matches(GLIDE_GROUP) || target?.closest("a")) return;
      const from = chosenIn(group);
      if (!from) return;
      if (!enhanced.has(group)) {
        enhanced.add(group);
        group.dataset.glide = "still";
        place(group);
        void group.offsetWidth;  // draw the underline where it is before it starts to move
        resize.observe(group);
        Array.from(group.children).forEach(child => resize.observe(child));
        pressed.observe(group, { subtree: true, attributes: true, attributeFilter: ["aria-pressed", "aria-selected"] });
      }
      group.dataset.glide = "on";
      requestAnimationFrame(() => place(group));
    };
    document.addEventListener("click", onClick, true);
    return () => { document.removeEventListener("click", onClick, true); resize.disconnect(); pressed.disconnect(); };
  }, []);
  return null;
}
