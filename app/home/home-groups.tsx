"use client";

import Link from "next/link";
import type { Role } from "../../lib/scope";
import type { MenuItem } from "../../lib/workspace-menu";
import { Icon } from "../experience/workspace-icon";
import styles from "./home.module.css";

export type Groups = { name: string; items: MenuItem[] }[];

// Drawn from the menu's own short list: as a server component the same twenty links travelled twice, once as HTML and once more as a
// drawing of each icon. It is still plain HTML that works before any script.
/** Everything else, in the menu's own groups, closed until one is opened; and the search that finds all of it. */
export function HomeGroups({ groups, role, query }: { groups: Groups; role: Role; query: string }) {
  return <section className={styles.rest} aria-labelledby="home-rest">
    <h2 id="home-rest">Everything else</h2>
    <form method="get" action="/search" role="search" className={styles.find}>
      <input type="hidden" name="institution" value={new URLSearchParams(query).get("institution") ?? ""} /><input type="hidden" name="role" value={role} />
      <input type="search" name="q" minLength={2} maxLength={120} required aria-label="Find a person, subject or page" placeholder="Find a person, subject or page" />
      <button className="button secondary">Find</button>
    </form>
    <div className={styles.groups}>{groups.map(group => <details key={group.name} className={styles.group}>
      <summary><span><strong>{group.name}</strong><span>{group.items.slice(0, 3).map(i => i.label).join(", ")}</span></span><Icon name="chevron" size={18} /></summary>
      <ul>{group.items.map(item => <li key={item.path}><Link href={item.href}><Icon name={item.icon} size={18} /><span><strong>{item.label}</strong><span>{item.hint}</span></span></Link></li>)}</ul>
    </details>)}</div>
  </section>;
}
