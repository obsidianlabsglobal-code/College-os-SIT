import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { account, scope, workspaceQuery, workspaces } from "../../../lib/scope";
import { timetable } from "../../../lib/academic-day";
import { gridSections, periodPlan, sectionGrid } from "../../../lib/timetable-grid";
import { termEnds } from "../../../lib/term-end";
import { defaultPeriods, placeSlot, weekdays, type Period } from "../../../lib/timetable-periods";
import { Chrome } from "../../chrome";
import { viewerLocale, wallClock, localeDateFormat } from "../../../lib/locale-format";
import { ActionForm } from "../../forms";
import { timetableGridAction } from "./actions";
import { GridEditor, PeriodsForm } from "./grid-editor";
import styles from "./grid.module.css";

export const metadata = { title: "Weekly timetable" };

export default async function TimetableGrid({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const [user, current] = await Promise.all([account(), scope(params.institution, params.role)]);
  if (!["student", "faculty", "admin", "hod", "principal"].includes(current.role)) notFound();
  const options = await workspaces(user.id);
  const workspace = options.find(option => option.id === current.institution && option.role === current.role);
  if (!workspace) notFound();
  // A teacher who is also office staff, HOD or principal here edits class timetables from that role: link straight to it.
  const editor = ["admin", "hod", "principal"].map(role => options.find(o => o.id === current.institution && o.role === role)).find(Boolean);
  const query = workspaceQuery(current);
  const plan = await periodPlan(current);
  const planner = current.role === "admin" || current.role === "hod" || current.role === "principal";
  return <Chrome user={user} current={current} section="/timetable"><div className={styles.page}>
    <header className={styles.hero}>
      <p className={styles.eyebrow}>Campus and academics</p>
      <h1>{planner ? "Weekly timetable" : "My week"}</h1>
      <p className="meta">{planner ? "Set each class's week once. Students and teachers see it after you publish."
        : current.role === "faculty" ? "Your classes this week across every class you teach." : "Your classes this week."}
        {" "}{current.role !== "principal" && <Link href={`/timetable?${query}`}>Day and attendance view</Link>}</p>
      {current.role !== "student" && <p><Link className="button secondary" href={`/timetable/upload?${query}${params.section ? `&section=${encodeURIComponent(params.section)}` : ""}`}>
        {planner ? "Upload a timetable file" : "Upload your class's timetable"}</Link>
        {!planner && editor && <> <Link className="button" href={`/timetable/grid?${new URLSearchParams({ institution: current.institution, role: editor.role })}`}>Edit class timetables</Link></>}</p>}
    </header>
    {planner ? <Planner current={current} params={params} plan={plan} query={query} />
      : <MyWeek current={current} periods={plan.periods} timezone={workspace.timezone} query={query} />}
  </div></Chrome>;
}

async function Planner({ current, params, plan, query }: { current: Awaited<ReturnType<typeof scope>>; params: Record<string, string | undefined>;
  plan: { periods: Period[]; revision: number; saved: boolean }; query: string }) {
  const [sections, terms] = await Promise.all([gridSections(current), termEnds(current)]);
  const chosen = z.uuid().safeParse(params.section).data;
  if (params.section && !chosen) notFound();
  const selected = sections.find(s => s.id === chosen) ?? sections[0];
  const grid = selected ? await sectionGrid(current, selected.id) : null;
  const drafts = grid?.slots.filter(s => s.state === "draft").length ?? 0;
  const live = grid?.slots.filter(s => s.state === "published").length ?? 0;
  const context = { institution: current.institution, role: current.role };
  return <>
    {!sections.length ? <section className="panel"><h2>No classes to set up yet</h2>
      <p className="empty-state">{current.role === "hod" ? "None of your department's classes have subjects yet. Add each class's subjects and teachers on Class subjects (in your menu), then set up each class's week here."
        : "No class has subjects yet. Add subjects and teachers on Class subjects (in your menu), then set up each class's week here."}</p></section> : <>
      <nav className={styles.sections} aria-label="Choose a class">{sections.map(s => <Link key={s.id} href={`/timetable/grid?${query}&section=${s.id}`}
        aria-current={s.id === selected.id ? "page" : undefined}>{s.name}{s.drafts > 0 && <span className={styles.badge}>{s.drafts} draft{s.drafts === 1 ? "" : "s"}</span>}</Link>)}</nav>
      {grid && <section className={`panel ${styles.board}`} aria-labelledby="grid-title">
        <div className={styles.boardHead}>
          <div><h2 id="grid-title">{grid.name}</h2>
            <p className="meta">{live} published · {drafts} draft{drafts === 1 ? "" : "s"} not published yet · Tap a period to add or change a class.</p></div>
          {/* Kept on the page with nothing to publish, so the result of publishing stays visible. */}
          {grid.slots.length > 0 && <ActionForm action={timetableGridAction} context={current} operation="publish" label="Publish week" submissionDisabled={drafts === 0}
            confirmation={`Publish ${drafts} draft weekly class${drafts === 1 ? "" : "es"} for ${grid.name}? Students and teachers see them on their timetable straight away. Clashes are checked again first.`}
            confirmationTitle={`Publish ${grid.name}'s week`} confirmationLabel="Publish now">
            <input type="hidden" name="section" value={grid.id} />
          </ActionForm>}
        </div>
        {!grid.offerings.length && <p className="empty-state">{grid.name} has no subjects yet. Add them with their teachers on Class subjects (in your menu).</p>}
        <GridEditor key={grid.id} context={context} grid={grid} periods={plan.periods} />
      </section>}
    </>}
    {terms.length > 0 && <details className={`panel ${styles.periods}`} open={terms.some(t => !t.ends_on)}>
      <summary><h2>Term end</h2><span className="meta">{terms.every(t => t.ends_on) ? "Weekly classes stop on each term's last day" : "Not set for every term — weekly classes run 16 weeks until it is"}</span></summary>
      <p className="meta">Weekly classes stop on this day and skip the holidays in the college calendar. Saving cancels classes after it that have no attendance yet; held classes are kept.{current.role !== "principal" && <> A class that starts a new semester: <Link href={`/admin/semester?${query}`}>Move to the next semester</Link>.</>}</p>
      {terms.map(t => <ActionForm key={t.id} action={timetableGridAction} context={context} operation="term-end" label={`Save ${t.name} end`} secondary>
        <input type="hidden" name="term" value={t.id} />
        <label>{t.name}: last teaching day<input name="ends" type="date" required defaultValue={t.ends_on ?? ""} /></label>
      </ActionForm>)}
    </details>}
    <PeriodsForm className={`panel ${styles.periods}`} context={context} periods={plan.periods} revision={plan.revision} suggested={defaultPeriods} saved={plan.saved} />
  </>;
}

async function MyWeek({ current, periods, timezone, query }: { current: Awaited<ReturnType<typeof scope>>; periods: Period[]; timezone: string; query: string }) {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); // for placeSlot only
  // Displayed times match Today: 12-hour with AM/PM ("9:00 AM").
  const shown = localeDateFormat({ timeZone: timezone, timeStyle: "short" });
  const today = day.format(new Date());
  const dow = new Date(Date.parse(today)).getUTCDay(); // 0 Sunday
  const monday = iso0(today, dow === 0 ? 1 : 1 - dow); // on Sunday, show the coming week
  const sessions = (await timetable(current, monday, 7)).map(s => {
    const date = day.format(s.start);
    return { ...s, date, weekday: (Date.parse(date) - Date.parse(monday)) / 86400000 + 1, place: placeSlot(periods, clock.format(s.start), clock.format(s.finish)) };
  }).filter(s => s.weekday >= 1 && s.weekday <= 6);
  const link = (s: (typeof sessions)[number]) => `/timetable?${query}&day=${s.date}&view=day&session=${s.id}#class-details`;
  const at = (weekday: number, period: number) => sessions.filter(s => s.weekday === weekday && s.place?.period === period);
  const covered = (weekday: number, period: number) => sessions.some(s => s.weekday === weekday && s.place && s.place.period < period && period < s.place.period + s.place.span);
  const span = (weekday: number, period: number) => Math.max(1, ...at(weekday, period).map(s => s.place!.span));
  const offGrid = sessions.filter(s => !s.place);
  const detail = (s: (typeof sessions)[number]) => current.role === "faculty" ? `${s.section} · ${s.room}` : `${s.teacher} · ${s.room}`;
  const item = (s: (typeof sessions)[number]) => <Link key={s.id} href={link(s)} className={styles.slot} data-state={s.state}>
    <strong>{s.course}</strong><span>{detail(s)}</span>{s.state === "cancelled" && <em>Cancelled</em>}{s.date === today && s.state !== "cancelled" && <em>Today</em>}</Link>;
  const dateLabel = (weekday: number) => new Intl.DateTimeFormat(viewerLocale(), { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso0(monday, weekday - 1)));
  if (!sessions.length) return <section className="panel"><h2>No classes this week</h2>
    <p className="empty-state">Your class timetable hasn&apos;t been set up yet, or it has no classes this week. Your HOD or the college office sets up and publishes each class&apos;s week.</p></section>;
  return <section className={`panel ${styles.board}`} aria-labelledby="week-title">
    <h2 id="week-title">Week of {dateLabel(1)}</h2>
    <div className="only-phone">{[1, 2, 3, 4, 5, 6].map(weekday => {
      const list = sessions.filter(s => s.weekday === weekday);
      return <section key={weekday} className={styles.dayCard} aria-label={weekdays[weekday]}>
        <h3>{weekdays[weekday]} <span className="meta">{dateLabel(weekday)}{iso0(monday, weekday - 1) === today ? " · Today" : ""}</span></h3>
        {list.length ? <ol className={styles.periodList}>{list.map(s => <li key={s.id}>
          <span className={styles.periodName}>{s.place ? periods[s.place.period].label + " · " : ""}{shown.format(s.start)}–{shown.format(s.finish)}</span>
          <div className={styles.cellStack}>{item(s)}</div></li>)}</ol> : <p className="meta">No classes.</p>}
      </section>;
    })}</div>
    <div className={`table-scroll only-laptop ${styles.tableWrap}`}>
      <table className={styles.grid} aria-label="My week">
        <thead><tr><th scope="col">Day</th>{periods.map((p, i) => <th scope="col" key={i} data-break={p.kind === "break" || undefined}><span>{p.label}</span><small>{wallClock(p.start)}–{wallClock(p.end)}</small></th>)}</tr></thead>
        <tbody>{[1, 2, 3, 4, 5, 6].map(weekday => <tr key={weekday} data-today={iso0(monday, weekday - 1) === today || undefined}>
          <th scope="row">{weekdays[weekday]}<small>{dateLabel(weekday)}</small></th>
          {periods.map((p, index) => p.kind === "break" ? <td key={index} data-break><span className="sr-only">{p.label}</span></td>
            : covered(weekday, index) ? null
            : <td key={index} colSpan={span(weekday, index)}><div className={styles.cellStack}>{at(weekday, index).map(item)}</div></td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {offGrid.length > 0 && <section className={`only-laptop ${styles.offGrid}`} aria-label="Other classes this week">
      <h3>Other classes this week</h3>
      <ul className="items">{offGrid.map(s => <li key={s.id}>{weekdays[s.weekday]} {shown.format(s.start)}–{shown.format(s.finish)} · {item(s)}</li>)}</ul>
    </section>}
  </section>;
}

const iso0 = (monday: string, offset: number) => new Date(Date.parse(monday) + offset * 86400000).toISOString().slice(0, 10);
