import Link from "next/link";
import type { ReactNode } from "react";
import { Meter } from "./design-charts";
import styles from "./marks-kit.module.css";

// The /marks class chooser (Krishna, 11 Dec: "make this more organized ... easy to understand"): one card per subject with a
// stable colour, its classes as small chips with real status, a class switcher that works without JavaScript, and an
// optional search box (client, added by the page) that filters subjects by name.

export type Family = "sky" | "mint" | "apricot" | "lavender" | "rose";
const FAMILIES: readonly Family[] = ["sky", "mint", "apricot", "lavender", "rose"];

/** The same subject always gets the same colour family. */
export function familyFor(key: string): Family {
  let h = 0;
  for (const ch of key.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FAMILIES[h % FAMILIES.length];
}

export type ChipTag = { text: string; tone: "done" | "draft" | "plain" };
export type ClassChip = {
  key: string; href: string;
  /** Accessible name of the link: the old pill's full text ("Course · Section"), kept for screen readers and tests. */
  name: string;
  section: string; current?: boolean; retired?: boolean;
  progress?: { done: number; total: number; label: string };
  lines?: string[]; tags?: ChipTag[];
};
export type SubjectCard = { key: string; name: string; code?: string | null; chips: ClassChip[] };
export type SubjectGroup = { title?: string; note?: string; subjects: SubjectCard[] };

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

export function SubjectChooser({ id, groups, search }: { id: string; groups: SubjectGroup[]; search?: ReactNode }) {
  const live = groups.filter(g => g.subjects.length);
  const sections = [...new Set(live.flatMap(g => g.subjects.flatMap(s => s.chips.map(c => c.section))))].sort(natural);
  const index = new Map(sections.map((s, i) => [s, i]));
  const titled = live.some(g => g.title);
  const Card = titled ? "h4" : "h3";
  // The class switcher is CSS only: each radio, when checked, hides the chips (and subjects) of every other class.
  const css = sections.map((_, i) => {
    const on = `#${id}:has(#${id}-s-${i}:checked)`;
    return `${on} .${styles.chip}:not([data-s="${i}"]),${on} .${styles.card}:not([data-s~="${i}"]),`
      + `${on} .${styles.group}:not(:has(.${styles.card}[data-s~="${i}"]:not([data-filtered]))){display:none}`;
  }).join("");
  return <div id={id} className={styles.chooser}>
    {(search || sections.length > 1) && <div className={styles.tools}>
      {search}
      {sections.length > 1 && <fieldset className={styles.switcher}>
        <legend className={styles.legend}>Class</legend>
        <label className={styles.switch}><input type="radio" name={`${id}-class`} id={`${id}-s-all`} defaultChecked />All</label>
        {sections.map((s, i) => <label key={s} className={styles.switch}><input type="radio" name={`${id}-class`} id={`${id}-s-${i}`} />{s}</label>)}
      </fieldset>}
    </div>}
    {css && <style dangerouslySetInnerHTML={{ __html: css }} />}
    {live.map((g, gi) => <div key={g.title ?? gi} className={styles.group}>
      {g.title && <div className={styles.groupHead}><h3>{g.title}</h3>{g.note && <p className="meta">{g.note}</p>}</div>}
      <ul className={styles.cards}>{g.subjects.map(s => {
        const family = familyFor(s.name);
        const chips = [...s.chips].sort((a, b) => natural(a.section, b.section));
        return <li key={s.key} className={styles.card} data-family={family} data-subject={`${s.name} ${s.code ?? ""}`.trim().toLowerCase()}
          data-s={[...new Set(chips.map(c => index.get(c.section)))].join(" ")}>
          <div className={styles.cardHead}>
            <span className={styles.mark} aria-hidden="true" />
            <div className={styles.titles}>
              {s.code && <span className={styles.code}>{s.code}</span>}
              <Card className={styles.subject}>{s.name}</Card>
            </div>
            <span className={styles.count}>{chips.length} {chips.length === 1 ? "class" : "classes"}</span>
          </div>
          <ul className={styles.chips}>{chips.map(c => <li key={c.key} className={styles.chip} data-s={index.get(c.section)} data-current={c.current ? "" : undefined}>
            <span className={styles.chipTop}>
              <Link className={styles.link} href={c.href} aria-label={c.name} aria-current={c.current ? "page" : undefined}>{c.section}</Link>
              {c.current && <span className={styles.open}>Open</span>}
              {c.retired && <span className={styles.retired}>Retired</span>}
            </span>
            {c.progress && <span className={styles.progress}>
              <Meter value={c.progress.done} max={c.progress.total} label={c.progress.label} family={family} decorative />
              <span className={styles.line}>{c.progress.label}</span>
            </span>}
            {c.tags && c.tags.length > 0 && <span className={styles.tags}>{c.tags.map((t, i) => <span key={i} className={styles.tag} data-tone={t.tone}>{t.text}</span>)}</span>}
            {c.lines?.map(l => <span key={l} className={styles.line}>{l}</span>)}
          </li>)}</ul>
        </li>;
      })}</ul>
    </div>)}
  </div>;
}

/** Up to three assessment names as small tags, with a count for the rest. */
export function assessmentTags(items: readonly { name: string; published: boolean }[], publishedWord = "published"): ChipTag[] {
  const shown: ChipTag[] = items.slice(-3).map(a => ({ text: [a.name, a.published ? publishedWord : "draft"].filter(Boolean).join(" "), tone: a.published ? "done" : "draft" }));
  return items.length > 3 ? [{ text: `+${items.length - 3} earlier`, tone: "plain" }, ...shown] : shown;
}

type Row = { own?: boolean; course: string; code?: string | null; chip: ClassChip };

/** One card per subject (same name and code), subjects in name order. */
export function bySubject(rows: readonly Row[]): SubjectCard[] {
  const cards = new Map<string, SubjectCard>();
  for (const r of rows) {
    const key = `${r.code ?? ""}|${r.course}`;
    const card = cards.get(key) ?? { key, name: r.course, code: r.code, chips: [] };
    card.chips.push(r.chip);
    cards.set(key, card);
  }
  return [...cards.values()].sort((a, b) => natural(a.name, b.name));
}

/** The reader's own classes (taught or covered on the timetable) first, then the rest; one untitled group when there is no split. */
export function ownFirst(rows: readonly Row[]): { groups: SubjectGroup[]; subjects: number; own: number } {
  const own = bySubject(rows.filter(r => r.own)), rest = bySubject(rows.filter(r => !r.own));
  const split = own.length > 0 && rest.length > 0;
  return {
    groups: split ? [{ title: "Your classes", note: "You teach or cover these on the timetable.", subjects: own }, { title: "Other classes on your list", subjects: rest }]
      : [{ subjects: [...own, ...rest] }],
    subjects: new Set(rows.map(r => `${r.code ?? ""}|${r.course}`)).size,
    own: split ? rows.filter(r => r.own).length : 0,
  };
}
