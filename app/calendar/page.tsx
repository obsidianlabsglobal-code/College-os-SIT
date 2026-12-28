import { twelveHourFormat } from "../../lib/time-format";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { calendar, calendarEntries, parseCalendarFilter } from "../../lib/calendar";
import { hasDuty } from "../../lib/delegation";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { offerings } from "../../lib/assignments";
import { viewerLocale } from "../../lib/locale-format";
import { MonthGrid } from "../experience/design-charts";
import { subjectHue } from "../../lib/areas";
import { GroupedList, ListGroup, ListRow, RowNote, SlotRow, TimeSlot, supersede, type ListTone } from "../experience/list-kit";

const kindLabel = { deadline: "Deadline", class: "Class", event: "Campus event", exam: "Examination", institution: "Institution", opportunity: "Apply by" } as const;
// Colour families as in the month grid: class sky, deadline apricot, exam rose, event lavender, institution date mint.
const tone: Record<keyof typeof kindLabel, ListTone> = { class: "sky", deadline: "apricot", opportunity: "apricot", exam: "rose", event: "lavender", institution: "mint" };
const stateLabel: Record<string, string> = { cancelled: "Cancelled", conducted: "Attendance recorded", completed: "Completed", term: "Term dates", holiday: "Holiday" };

export const metadata = { title: "Academic calendar" };

export default async function Calendar({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const manages = await hasDuty(current, "calendar");
  if (current.role !== "student" && current.role !== "faculty" && !manages) notFound();
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short" }).format(new Date());
  const selection = parseCalendarFilter(params, today.slice(0, 7));
  if (!selection) notFound();
  const [items, courses, dates] = await Promise.all([calendar(current, selection), offerings(current), manages ? calendarEntries(current) : []]);
  // SL-010: scope() recorded the viewer's saved format for this request.
  const locale = viewerLocale();
  const query = workspaceQuery(current);
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short" });
  const dayLabel = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: timezone });
  const time = twelveHourFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: timezone });
  const [year, month] = selection.month.split("-").map(Number);
  const shift = (n: number) => { const d = new Date(Date.UTC(year, month - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  const link = (m: string) => `/calendar?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(query)), month: m,
    ...(selection.offering ? { offering: selection.offering } : {}), ...(selection.kind ? { kind: selection.kind } : {}) })}`;
  const title = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
  const href = (item: (typeof items)[number]) => item.kind === "deadline" ? `/assignments/${item.id}?${query}`
      : item.kind === "exam" ? `/exams?${query}`
    : item.kind === "class" ? `/timetable?${query}&day=${day.format(item.at)}&view=day&session=${item.id}#class-details`
    : item.kind === "event" && item.ref ? `/clubverse/${item.ref}?${query}`
    : item.kind === "opportunity" ? `/opportunities?${query}&query=${encodeURIComponent(item.title.split(" · ")[0].slice(0, 120))}#listing-${item.id}` : null;
  type Item = (typeof items)[number];
  type Entry = { item: Item; replaces: boolean };
  // A subject's class once per time: a live class covers a cancelled twin at the same time (an old cancelled class left under a newly
  // published one), and identical cancelled twins show once. Nothing is deleted; the cancelled record stays on the class page.
  const visible = supersede(items, item => item.kind === "class" ? `class|${item.title}|${item.at.getTime()}|${item.finish?.getTime()}` : `${item.kind}|${item.id}`,
    item => item.kind === "class" && item.state === "cancelled");
  const groups = [...Map.groupBy(visible, ({ item }) => day.format(item.at))];
  const allDay = (item: Item) => item.kind === "institution" || item.kind === "opportunity";
  // Entries arrive in time order, so slots keep it; all-day dates come first.
  const slots = (entries: Entry[]) => [...Map.groupBy(entries, ({ item }) => allDay(item) ? "all-day" : time.format(item.at))]
    .sort(([a], [b]) => Number(b === "all-day") - Number(a === "all-day"));
  const section = (item: Item) => item.course && item.title.startsWith(`${item.course} · `) ? item.title.slice(item.course.length + 3) : item.title;
  // One row per subject in a time slot: the same course for several classes shares a row with a chip per class.
  const rows = (slot: Entry[]) => [...Map.groupBy(slot, ({ item }) => item.kind === "class" && item.course
    ? `class|${item.course}|${item.finish?.getTime()}` : `${item.kind}|${item.id}`).values()];
  const entry = ({ item, replaces }: Entry) => <ListRow key={`${item.kind}:${item.id}`} href={href(item) ?? undefined} tone={item.kind === "class" && item.course ? subjectHue(item.course) : tone[item.kind]}
    cancelled={item.state === "cancelled"} title={item.kind === "class" && item.course ? item.course : item.title}
    subtitle={item.kind === "opportunity" ? "Last day to apply, at the official source"
      : [kindLabel[item.kind], item.kind === "class" ? section(item) : item.course].filter(Boolean).join(" · ")}
    meta={stateLabel[item.state]} notes={replaces && <RowNote>Replaces a cancelled class</RowNote>} />;
  return <Chrome user={user} current={current} section="/calendar">
    <PageHeader title="Academic calendar" parent={{ href: `/?${query}`, label: "Today" }}
      context={`Deadlines and classes from your current courses, and campus events you registered for`} />
    {manages && current.role !== "admin" && <section className="panel stack" aria-labelledby="manage-dates">
      <h2 id="manage-dates">Institution dates (delegated)</h2>
      <p className="meta">You hold the institution-calendar duty. Dates you publish appear in every student’s and teacher’s calendar. A holiday cancels that day’s classes that have no attendance yet.</p>
      <ActionForm action={planningAction} context={current} operation="calendar-add" label="Publish date">
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Type<select name="kind" defaultValue="event"><option value="term">Term dates</option><option value="holiday">Holiday</option><option value="event">Event</option><option value="deadline">Deadline</option></select></label>
        <label>From<input name="from" type="date" required /></label><label>To<input name="to" type="date" required /></label>
      </ActionForm>
      {dates.length > 0 && <ul className="items">{dates.map(d => <li key={d.id} className="meta">{d.title} · {d.starts_on}{d.ends_on !== d.starts_on && ` to ${d.ends_on}`}</li>)}</ul>}
    </section>}
    <section className="panel stack" aria-labelledby="calendar-month">
      <div className="row spread">
        <h2 id="calendar-month">{title}</h2>
        <nav aria-label="Month" className="row"><Link href={link(shift(-1))}>Previous month</Link><Link href={link(today.slice(0, 7))}>This month</Link><Link href={link(shift(1))}>Next month</Link></nav>
      </div>
      <form method="get" className="row" aria-label="Filter calendar">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="month" value={selection.month} />
        <label>Course<select name="offering" defaultValue={selection.offering ?? ""}>
          <option value="">All courses</option>{courses.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
        <label>Type<select name="kind" defaultValue={selection.kind ?? ""}>
          <option value="">Everything</option><option value="deadline">Deadlines</option><option value="class">Classes</option><option value="exam">Examinations</option><option value="institution">Institution dates</option><option value="event">Campus events</option>{current.role === "student" && <option value="opportunity">Apply-by dates</option>}</select></label>
        <button className="button secondary">Apply</button>
      </form>
      <p className="meta">Campus events include those of clubs you are an active member of.{current.role === "student" && " Apply-by dates are the last application day of open opportunities you can see."}</p>
      <MonthGrid month={selection.month} today={today} label={`${title} at a glance`} days={Object.fromEntries(groups.map(([date, entries]) => [date, entries.map(({ item: e }) => e.kind === "opportunity" ? "deadline" : e.kind)]))} />
      {groups.length ? <GroupedList label="Calendar entries">{groups.map(([date, entries]) => <ListGroup key={date} id={`day-${date}`}
        title={<><time dateTime={date}>{dayLabel.format(entries[0].item.at)}</time>{date === today && " · Today"}</>}>
        {slots(entries).map(([key, slot]) => { const whole = key === "all-day";
          const ends = new Set(slot.map(({ item }) => item.finish?.getTime() ?? null));
          const end = !whole && ends.size === 1 && slot[0].item.finish ? time.format(slot[0].item.finish) : undefined;
          return <TimeSlot key={key} start={whole ? "All day" : time.format(slot[0].item.at)} end={end} dateTime={whole ? undefined : slot[0].item.at.toISOString()}>
            {rows(slot).map(row => row.length > 1
              ? <SlotRow key={row[0].item.id} id={`subject-${row[0].item.id}`} tone={subjectHue(row[0].item.course!)} title={row[0].item.course}
                  subtitle={["Class", new Set(row.map(r => section(r.item))).size > 1 && `${new Set(row.map(r => section(r.item))).size} sections`].filter(Boolean).join(" · ")}
                  chips={row.map(({ item }) => ({ key: item.id, href: href(item)!, label: section(item), cancelled: item.state === "cancelled" }))
                    .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }))}
                  notes={row.some(r => r.replaces) && <RowNote>{[...new Set(row.filter(r => r.replaces).map(r => section(r.item)))].join(", ")} replaces a cancelled class</RowNote>} />
              : entry(row[0]))}
          </TimeSlot>; })}
      </ListGroup>)}</GroupedList> : <p className="empty-state">Nothing scheduled in {title} for this filter.</p>}
    </section>
  </Chrome>;
}
