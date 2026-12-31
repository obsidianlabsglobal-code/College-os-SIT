import Link from "next/link";
import type { ReactNode } from "react";
import type { Formats } from "../../lib/locale-format";
import { shortWords } from "../../lib/short-subject";
import type { StudentAction } from "../../lib/student-actions";
import { ShortName } from "../experience/short-name";
import { Icon } from "../experience/workspace-icon";
import styles from "./needs-you.module.css";

/** The "What needs you" items (lib/student-actions.ts), in order: the first one large, the rest as short rows. */
export function NeedsYou({ items, fmt, lead, compact, courses = [] }: { items: readonly StudentAction[]; /** The subjects they may name: long ones are shown short, the whole name is one look away. */ courses?: readonly string[]; fmt: Formats; /** Shown under the first item. */ lead?: ReactNode; /** Every item as a short row (the rest of a list already begun). */ compact?: boolean }) {
  return <ol className={styles.list} data-lead={compact ? undefined : true}>{items.map((item, i) => <li key={item.key} data-band={item.band}>
    <Link className={styles.what} href={item.href}><ShortName short={shortWords(item.what, courses)} full={item.what} /><Icon name="chevron" size={16} /></Link>
    <p className={styles.why}><ShortName short={shortWords(item.why, courses)} full={item.why} /></p>
    <p className={styles.when}><span className={item.band === "overdue" ? "tag tag-danger" : item.band === "feedback" || item.band === "reply" ? "tag tag-info" : "tag tag-attention"}>{item.when}</span>
      {item.at && <time dateTime={item.at.toISOString()}>{fmt.dayMonth(item.at)}</time>}</p>
    {i === 0 && lead}
  </li>)}</ol>;
}
