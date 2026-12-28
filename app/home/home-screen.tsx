import Link from "next/link";
import type { ReactNode } from "react";
import type { HomeItem } from "../../lib/home-prompts";
import type { HomeView } from "../../lib/home-view";
import { Icon, type IconName } from "../experience/workspace-icon";
import { areaOf, subjectHue } from "../../lib/areas";
import type { PagePath } from "../../lib/workspace-menu";
import { PartMissing } from "../part";
import { DayFigures, DayLine } from "./day-line";
import styles from "./home.module.css";


const icons: Record<string, IconName> = { class: "calendar", stop: "bus", riders: "bus", timetable: "calendar", exam: "exam", feedback: "grade", grading: "grade", attendance: "check", unmarked: "check",
  notices: "notice", students: "usercheck", staff: "usercheck", work: "inbox", overdue: "alert", late: "alert", problems: "alert", leave: "clock" };
/** A line has the colour of the page it opens (lib/areas.ts), so the bus is orange here, in the menu and on its own page. */
export const areaOfLink = (href: string) => areaOf(href.split(/[?#]/)[0] as PagePath);

const tag: Record<HomeItem["tone"], string> = { danger: "tag tag-danger", attention: "tag tag-attention", info: "tag tag-info", neutral: "tag" };

/** The lines that need the person: each one is a single link, as tall as a finger, with why it is there. */
export function HomeList({ items }: { items: readonly HomeItem[] }) {
  return <ol className={styles.list}>{items.map(item => <li key={item.key} data-tone={item.tone}>
    <Link href={item.href}>
      <span className={styles.mark} data-area={areaOfLink(item.href)}><Icon name={icons[item.key.split(":")[0]] ?? "inbox"} size={18} /></span>
      <span className={styles.text}><strong>{item.what}</strong><span className={styles.why}>{item.why}</span></span>
      {item.when && <span className={`${tag[item.tone]} ${styles.when}`}>{item.when}</span>}
      <Icon name="chevron" size={18} />
    </Link>
  </li>)}</ol>;
}

const verdictIcon = { ok: "check", warn: "alert", plain: "chart" } as const;

/** Every role's home: one main thing with the line (or the figures) of the day, a short list of what needs the person, and nothing twice: every
 * other page is in the menu and in Ask or search. `children` is a role's own work that belongs right under the list (a teacher's attendance, the first steps of someone new). */
export function HomeScreen({ name, date, view, children }: { name: string; date: string; view: HomeView; children?: ReactNode }) {
  const { main, items, more, day, figures, bus } = view, numbers = Boolean(figures?.length);
  return <div className={styles.home}>
    <header className={styles.head}>
      <h1>{name ? <><span className="nx-serif">Good to see you,</span> {name}.</> : "Welcome back."}</h1>
      <p>{date}</p>
    </header>
    <div className={styles.top} data-wide={day || numbers ? "" : undefined} data-figures={!day && numbers ? "" : undefined}>
      <section className={`nx-slab ${styles.main}`} aria-labelledby="home-main" data-hue={main.subject ? subjectHue(main.subject) : undefined}>
        <div className={styles.say}>
          <p className={styles.eyebrow}>{main.live && <span className="nx-live" aria-hidden="true" />}{main.eyebrow}</p>
          <h2 id="home-main">{main.title}</h2>
          <p className={styles.detail}>{main.detail}</p>
          {main.verdict && <p className={styles.verdict} data-tone={main.verdict.tone}><Icon name={verdictIcon[main.verdict.tone]} size={16} />{main.verdict.text}</p>}
          {main.then && <p className={`${styles.note} ${styles.then}`} data-words="phone">{main.then}</p>}
          {main.note && <p className={styles.note}>{main.note}</p>}
        </div>
        {(main.action || main.second) && <p className={styles.actions}>
          {main.action && <Link className="button" href={main.action.href}>{main.action.label}</Link>}
          {main.second && <Link className="button secondary" href={main.second.href}>{main.second.label}</Link>}
        </p>}
        {day ? <DayLine line={day} /> : figures && numbers && <DayFigures figures={figures} title={view.figuresTitle} />}
      </section>
      {bus && <Link className={styles.bus} href={bus.href}>
        <span className={styles.mark} data-area="bus"><Icon name="bus" size={18} /></span>
        <span className={styles.text}><strong>{bus.what}</strong><span className={styles.time}>{bus.when}</span></span>
        <Icon name="chevron" size={18} />
      </Link>}
      {Boolean(items.length || view.calm || view.missing?.length) && <section className={styles.needs} aria-labelledby="home-needs">
        <h2 id="home-needs">What needs you</h2>
        {items.length ? <HomeList items={items} /> : view.calm && !view.missing?.length && <p className={styles.calm}><Icon name="check" size={20} />{view.calm}</p>}
        {more && <Link className={styles.more} href={more.href}>See the rest</Link>}
        {view.missing && <PartMissing what={view.missing} />}
      </section>}
    </div>
    {children}
  </div>;
}
