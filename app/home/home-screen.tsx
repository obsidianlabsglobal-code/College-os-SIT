import Link from "next/link";
import type { ReactNode } from "react";
import type { HomeItem } from "../../lib/home-prompts";
import type { HomeView } from "../../lib/home-view";
import type { Role } from "../../lib/scope";
import type { MenuItem } from "../../lib/workspace-menu";
import { Icon, type IconName } from "../experience/workspace-icon";
import { PageSkeleton } from "../skeleton";
import styles from "./home.module.css";

type Groups = { name: string; items: MenuItem[] }[];
export const HomeLoading = () => <div className={styles.home}><PageSkeleton label="Loading your day" /></div>;

// Colour with a meaning, from the app's own families: classes and buses blue, work to do orange, exams and marks violet, people and notices
// rose, attendance and done things green. The words always say the same thing.
const look: Record<string, [icon: IconName, family: string]> = { class: ["calendar", "sky"], bus: ["bus", "sky"], stop: ["bus", "sky"], riders: ["bus", "sky"], timetable: ["calendar", "sky"],
  exam: ["exam", "lavender"], feedback: ["grade", "lavender"], grading: ["grade", "apricot"], attendance: ["check", "mint"], unmarked: ["check", "mint"], notices: ["notice", "rose"],
  students: ["usercheck", "rose"], staff: ["usercheck", "rose"], work: ["inbox", "apricot"], overdue: ["alert", "apricot"], late: ["alert", "apricot"], problems: ["alert", "apricot"], leave: ["clock", "apricot"] };

const tag: Record<HomeItem["tone"], string> = { danger: "tag tag-danger", attention: "tag tag-attention", info: "tag tag-info", neutral: "tag" };

/** The lines that need the person: each one is a single link, as tall as a finger, with why it is there. */
export function HomeList({ items }: { items: readonly HomeItem[] }) {
  return <ol className={styles.list}>{items.map(item => <li key={item.key} data-tone={item.tone}>
    <Link href={item.href}>
      {(([icon, family]) => <span className={styles.mark} data-family={family}><Icon name={icon} size={18} /></span>)(look[item.key.split(":")[0]] ?? look.work)}
      <span className={styles.text}><strong>{item.what}</strong><span className={styles.why}>{item.why}</span></span>
      {item.when && <span className={`${tag[item.tone]} ${styles.when}`}>{item.when}</span>}
      <Icon name="chevron" size={18} />
    </Link>
  </li>)}</ol>;
}

/** Every role's home: one main thing, at most five lines that need the person, then the menu's groups. `children` is a role's own work
 * that belongs right under the list (a teacher's attendance, the first steps of someone new). */
export function HomeScreen({ role, query, name, date, view, groups, children }: { role: Role; query: string; name: string; date: string; view: HomeView; groups: Groups; children?: ReactNode }) {
  const { main, items, more } = view;
  return <div className={styles.home}>
    <header className={styles.head}>
      <h1>{name ? <><span className="nx-serif">Good to see you,</span> {name}.</> : "Welcome back."}</h1>
      <p>{date}</p>
    </header>
    <div className={styles.top}>
      <section className={`nx-slab ${styles.main}`} aria-labelledby="home-main">
        <p className={styles.eyebrow}>{main.live && <span className="nx-live" aria-hidden="true" />}{main.eyebrow}</p>
        <h2 id="home-main">{main.title}</h2>
        <p className={styles.detail}>{main.detail}</p>
        {main.note && <p className={styles.note}>{main.note}</p>}
        {(main.action || main.second) && <p className={styles.actions}>
          {main.action && <Link className="button" href={main.action.href}>{main.action.label}</Link>}
          {main.second && <Link className="button secondary" href={main.second.href}>{main.second.label}</Link>}
        </p>}
      </section>
      {(items.length > 0 || view.calm) && <section className={styles.needs} aria-labelledby="home-needs">
        <h2 id="home-needs">What needs you</h2>
        {items.length ? <HomeList items={items} /> : <p className={styles.calm}><Icon name="check" size={20} />{view.calm}</p>}
        {more && <Link className={styles.more} href={more.href}>See {more.count} more</Link>}
      </section>}
    </div>
    {children}
    <HomeGroups groups={groups} query={query} role={role} />
  </div>;
}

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
      <summary><span><strong>{group.name}</strong><span>{group.items.slice(0, 3).map(i => i.plain ?? i.label).join(", ")}</span></span><Icon name="chevron" size={18} /></summary>
      <ul>{group.items.map(item => <li key={item.path}><Link href={item.href}><Icon name={item.icon} size={18} /><span><strong>{item.label}</strong><span>{item.hint}</span></span></Link></li>)}</ul>
    </details>)}</div>
  </section>;
}
