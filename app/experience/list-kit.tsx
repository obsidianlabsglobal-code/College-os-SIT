import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import type { Hue } from "../../lib/areas";
import styles from "./list-kit.module.css";

// List kit (11 Dec, /mnt/project-files/college-os-design-review/list-design-rules.md): grouped lists with pinned headers, a time column,
// rows that are tappable end to end with no underline, a coloured type bar instead of a badge, and one row per subject per time slot.
// A class carries its subject's own colour (subjectHue in lib/areas.ts); other dates match the month grid: deadline apricot, exam rose, event lavender.
export type ListTone = Hue | "rose" | "neutral";

/** An ordered list of groups (days), each with a header that stays pinned while its rows scroll. */
export function GroupedList({ label, children }: { label: string; children: ReactNode }) {
  return <ol className={styles.groups} aria-label={label}>{children}</ol>;
}

/** One group: a pinned header, then its time slots or rows. */
export function ListGroup({ title, id, children }: { title: ReactNode; id?: string; children: ReactNode }) {
  return <li id={id} className={styles.group}>
    <GroupHeader>{title}</GroupHeader>
    <SlotList>{children}</SlotList>
  </li>;
}

/** The pinned group header on its own, for lists that build their own groups. */
export function GroupHeader({ children }: { children: ReactNode }) {
  return <h3 className={styles.head}>{children}</h3>;
}

/** The time slots of one group. `line`: one day drawn as a line, each class a block in its subject's colour, as tall as it is long. */
export function SlotList({ line, children }: { line?: boolean; children: ReactNode }) {
  return <ol className={styles.slots} data-line={line || undefined}>{children}</ol>;
}

/** Free time between two classes on a day's line. */
export function FreeTime({ now, children }: { now?: boolean; children: ReactNode }) {
  return <li className={styles.free} data-now={now || undefined}><span>{children}</span></li>;
}

/** One time slot: the start time (and the end time under it) in a fixed left column, the rows on the right. */
export function TimeSlot({ start, end, dateTime, hours, over, children }: { start: ReactNode; end?: ReactNode; dateTime?: string; /** On a day's line: how long it lasts. */ hours?: number; over?: boolean; children: ReactNode }) {
  return <li className={styles.slot} data-over={over || undefined} style={hours ? { "--long": Math.min(3, hours) } as CSSProperties : undefined}>
    <p className={styles.time}>{dateTime ? <time dateTime={dateTime}>{start}</time> : <span>{start}</span>}{end && <span className={styles.end}>{end}</span>}</p>
    <ul className={styles.rows}>{children}</ul>
  </li>;
}

type RowProps = {
  /** Opens the record; the whole row is the target. */
  href?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Short trailing status, quiet unless metaTone says otherwise. */
  meta?: ReactNode;
  metaTone?: "live" | "danger" | "success" | "attention";
  tone?: ListTone;
  cancelled?: boolean;
  /** Extra small lines under the subtitle (a clash, a change reason). */
  notes?: ReactNode;
  emphasis?: "live" | "clash";
};

/** A row: coloured type bar, title over subtitle, trailing status. Cancelled rows are dimmed and struck through. */
export function ListRow({ href, title, subtitle, meta, metaTone, tone = "sky", cancelled, notes, emphasis }: RowProps) {
  return <li className={styles.row} data-tone={tone} data-hue={tone} data-cancelled={cancelled || undefined} data-emphasis={emphasis}>
    <div className={styles.body}>
      <p className={styles.titleLine}>{href ? <Link className={styles.title} href={href}>{title}</Link> : <span className={styles.title}>{title}</span>}</p>
      {subtitle && <p className={styles.sub}>{subtitle}</p>}
      {notes}
    </div>
    {meta && <span className={styles.meta} data-tone={metaTone}>{meta}</span>}
  </li>;
}

/** status is a short word after the class name (Draft, Now); a cancelled chip says Cancelled and is struck through. */
export type SlotChip = { key: string; href: string; label: string; cancelled?: boolean; status?: string };

/** One subject at one time for several classes: the subject once, each class as a chip that opens its own record. */
export function SlotRow({ id, title, subtitle, chips, meta, tone = "sky", notes }: { id: string; title: ReactNode; subtitle?: ReactNode; chips: readonly SlotChip[];
  meta?: ReactNode; tone?: ListTone; notes?: ReactNode }) {
  const all = chips.every(c => c.cancelled);
  return <li className={styles.row} data-tone={tone} data-hue={tone} data-cancelled={all || undefined} data-slot="">
    <div className={styles.body}>
      <p className={styles.titleLine}><span className={styles.title} id={id}>{title}</span></p>
      {subtitle && <p className={styles.sub}>{subtitle}</p>}
      <ul className={styles.chips}>{chips.map(c => <li key={c.key}>
        <Link className={styles.chip} href={c.href} aria-describedby={id} data-cancelled={c.cancelled || undefined}>
          <span>{c.label}{(c.cancelled || c.status) && <small> · {c.cancelled ? "Cancelled" : c.status}</small>}</span>
        </Link>
      </li>)}</ul>
      {notes}
    </div>
    {meta && <span className={styles.meta}>{meta}</span>}
  </li>;
}

/** A small extra line inside a row. */
export function RowNote({ children, tone }: { children: ReactNode; tone?: "danger" }) {
  return <p className={styles.note} data-tone={tone}>{children}</p>;
}

/**
 * Same subject, same class, same time: a live session replaces a cancelled one (an old cancelled class left under a newly published
 * one). Keeps every other item, drops cancelled ones that a live twin covers (marking that twin), and keeps one of identical cancelled twins.
 * `counts` says which items can stand in for a cancelled twin (by default any that is not cancelled; a draft should not).
 */
export function supersede<T>(items: readonly T[], key: (item: T) => string, cancelled: (item: T) => boolean, counts: (item: T) => boolean = i => !cancelled(i)) {
  const live = new Set(items.filter(counts).map(key));
  const replaced = new Set<string>(), seen = new Set<string>(), out: { item: T; replaces: boolean }[] = [];
  for (const item of items) if (cancelled(item) && live.has(key(item))) replaced.add(key(item));
  for (const item of items) {
    const k = key(item);
    if (cancelled(item)) { if (live.has(k) || seen.has(`x${k}`)) continue; seen.add(`x${k}`); }
    out.push({ item, replaces: counts(item) && replaced.has(k) });
  }
  return out;
}
