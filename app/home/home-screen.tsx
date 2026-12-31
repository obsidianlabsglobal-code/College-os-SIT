import Link from "next/link";
import type { ReactNode } from "react";
import type { HomeItem } from "../../lib/home-prompts";
import type { HomeFact, HomeView } from "../../lib/home-view";
import { ShortName } from "../experience/short-name";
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
      <span className={styles.text}><strong><ShortName short={item.what} full={item.full} /></strong>{item.why && <span className={styles.why}><ShortName short={item.why} full={item.fullWhy} /></span>}</span>
      {item.when && <span className={`${tag[item.tone]} ${styles.when}`}>{item.when}</span>}
      <Icon name="chevron" size={18} />
    </Link>
  </li>)}</ol>;
}

const factIcon: Record<HomeFact["key"], IconName> = { bus: "bus", fees: "wallet", mark: "grade", request: "send" };
/** A student's own facts as one quiet strip: two by two on a phone, side by side on a laptop. The answer is large, what it is about stands under it. */
function HomeFacts({ facts }: { facts: readonly HomeFact[] }) {
  return <ul className={styles.facts} aria-label="Also yours">{facts.map(f => <li key={f.key}><Link href={f.href} data-soon={f.soon || undefined}>
    <span className={styles.mark} data-area={areaOfLink(f.href)}><Icon name={factIcon[f.key]} size={18} /></span>
    <span className={styles.text}>{(f.key === "mark" || f.key === "request") && <span className="sr-only">{f.key === "mark" ? "Latest mark: " : "Your last request: "}</span>}<strong>{f.value}</strong><span className={styles.why}><ShortName short={f.what} full={f.full} /></span></span>
  </Link></li>)}</ul>;
}

const verdictIcon = { ok: "check", warn: "alert", plain: "chart" } as const;
/** Whether the next class can be missed. One tap on it answers the same for every subject (My academics, "Can I miss a class?"). */
function Verdict({ text, tone, href }: NonNullable<HomeView["main"]["verdict"]> & { href?: string }) {
  const words = <><Icon name={verdictIcon[tone]} size={16} />{text}</>;
  return href ? <Link className={styles.verdict} data-tone={tone} href={href}>{words}<span className="sr-only">. See every subject</span><Icon name="chevron" size={16} /></Link>
    : <p className={styles.verdict} data-tone={tone}>{words}</p>;
}

/** Every role's home: one main thing with the line (or the figures) of the day, a short list of what needs the person, and nothing twice: every
 * other page is in the menu and in Ask or search. `children` is a role's own work that belongs right under the list (a teacher's attendance, the first steps of someone new). */
export function HomeScreen({ name, date, view, children }: { name: string; date: string; view: HomeView; children?: ReactNode }) {
  const { main, items, more, day, figures, facts } = view, numbers = Boolean(figures?.length);
  return <div className={styles.home}>
    <header className={styles.head}>
      <h1>{name ? <><span className="nx-serif">Good to see you,</span> {name}{name.endsWith(".") ? "" : "."}</> : "Welcome back."}</h1>
      <p>{date}</p>
    </header>
    <div className={styles.top} data-wide={day || numbers ? "" : undefined} data-figures={!day && numbers ? "" : undefined}>
      <section className={`nx-slab ${styles.main}`} aria-labelledby="home-main" data-hue={main.subject ? subjectHue(main.subject) : undefined}>
        <div className={styles.say}>
          <p className={styles.eyebrow}>{main.live && <span className="nx-live" aria-hidden="true" />}{main.eyebrow}</p>
          <h2 id="home-main">{main.title}</h2>
          <p className={styles.detail}>{main.detail}</p>
          {main.verdict && <Verdict {...main.verdict} href={main.verdictHref} />}
          {main.then && <p className={`${styles.note} ${styles.then}`} data-words="phone">{main.then}</p>}
          {main.note && <p className={styles.note}><ShortName short={main.note} full={main.fullNote} /></p>}
        </div>
        {(main.action || main.second) && <p className={styles.actions}>
          {main.action && <Link className="button" href={main.action.href}>{main.action.label}</Link>}
          {main.second && <Link className="button secondary" href={main.second.href}>{main.second.label}</Link>}
        </p>}
        {day ? <DayLine line={day} said={main.subject} /> : figures && numbers && <DayFigures figures={figures} title={view.figuresTitle} />}
      </section>
      {Boolean(items.length || view.calm || view.missing?.length) && <section className={styles.needs} aria-labelledby="home-needs">
        <h2 id="home-needs">What needs you</h2>
        {items.length ? <HomeList items={items} /> : view.calm && !view.missing?.length && <p className={styles.calm}><Icon name="check" size={20} />{view.calm}</p>}
        {more && <Link className={styles.more} href={more.href}>See the rest</Link>}
        {view.missing && <PartMissing what={view.missing} />}
      </section>}
      {Boolean(facts?.length) && <HomeFacts facts={facts!} />}
    </div>
    {children}
  </div>;
}
