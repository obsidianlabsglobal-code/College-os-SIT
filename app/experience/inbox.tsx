import Link from "next/link";
import type { Scope } from "../../lib/scope";
import { ActionForm } from "../forms";
import { automation } from "../actions/automation";
import styles from "./inbox.module.css";
import { formats } from "../../lib/locale-format";
import { preferences } from "../../lib/preferences";
import { notificationLink } from "../../lib/notification-link";

export { notificationLink };
type Item = { id: string; kind: string; entity_id: string; title: string; created_at: Date; read_at: Date | null; place?: string | null };
/** Automation inbox shared by every role. Items are already access-checked by `notifications()`. */
export async function Inbox({ items, current, query, title, timezone, className }: {
  items: Item[]; current: Scope; query: string; title: string; timezone: string; className?: string;
}) {
  if (!items.length) return null;
  const { locale } = await preferences(current);
  const unread = items.filter(item => !item.read_at).length;
  const format = { format: formats(locale, timezone).dayMonth };
  return <section className={`${styles.inbox} ${className ?? ""}`} aria-labelledby="inbox-title">
    <div className={styles.head}>
      <h2 id="inbox-title">{title}</h2>
      <p>{unread ? `${unread} unread` : "All read"} · prepared automatically from current records</p>
    </div>
    <ul>{items.slice(0, 6).map(item => <li key={item.id} data-unread={!item.read_at || undefined}>
      <div>
        <Link href={notificationLink(item, query)}>{item.title}</Link>
        <p><time dateTime={item.created_at.toISOString()}>{format.format(item.created_at)}</time>{item.read_at ? " · Read" : ""}</p>
      </div>
      {!item.read_at && <ActionForm action={automation} context={current} operation="read-notification" label="Mark read" secondary>
        <input type="hidden" name="id" value={item.id} />
      </ActionForm>}
    </li>)}</ul>
  </section>;
}
