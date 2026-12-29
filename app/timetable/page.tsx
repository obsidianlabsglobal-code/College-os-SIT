import { Framed, PageFrame } from "../skeleton";
import { OpenAtHash } from "../experience/open-at-hash";
import { HeatGrid } from "../experience/design-charts";
import { weekDensity } from "../../lib/visual-insights";
import { recordTransition } from "../experience/record-transition";
import Link from "next/link";
import { studentAttendancePlans } from "../../lib/attendance-insights";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { account,scope,workspaceQuery,workspaces , type Scope } from "../../lib/scope";
import { attendancePercentage } from "../../lib/attendance-math";
import { attendanceSummary,campusChangeAlternatives,nextClass,sessionDetail,timetable,timetableOptions,upcomingRoomChanges } from "../../lib/academic-day";
import { ActionForm } from "../forms";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { subjectHue } from "../../lib/areas";
import { SemesterNote } from "../semester-note";
import { attendanceGroupDraft } from "../../lib/attendance-group-draft";
import { roomChangeMessage } from "../../lib/prepared-message";
import { PreparedMessage } from "../experience/prepared-message";
import { AttendanceGroupCopy } from "./attendance-group-copy";
import { RollSheet } from "../attendance/roll-sheet";
import { nextWaiting } from "../attendance/next-waiting";
import { inRollOrder, rollSheetHref } from "../../lib/roll-entry";
import { waitingClasses } from "../../lib/roll-sheet";
import { busDelayReview } from "../../lib/bus-delay-decisions";
import { departmentDrafts } from "../../lib/timetable-planning";
import { planningOptions } from "../../lib/attendance-planning";
import { AttendanceForecast } from "./forecast";
import { classProposals } from "../../lib/class-proposals";
import { timetableAction } from "./actions";
import styles from "./timetable.module.css";
import { ProgressRing } from "../experience/progress-ring";
import { corrections } from "../../lib/corrections";
import { prefill } from "../../lib/ask/prefill";
import { attendanceEligibility } from "../../lib/policies";
import { sectionBatches } from "../../lib/lab-batches";
import { LabBatches } from "./lab-batches";
import { ClassChanges, DutyChanges, TeachingLimits, wall as wallTime } from "./class-changes";
import { classChangeRequests, dutyChangeRequests } from "../../lib/class-change-requests";
import { hasDuty } from "../../lib/delegation";
import { teachingLimits } from "../../lib/teaching-limits";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";
import { ConflictGrid, DayCalendar } from "../experience/teaching-charts";
import { FreeTime, GroupHeader, ListRow, RowNote, SlotList, SlotRow, TimeSlot, supersede } from "../experience/list-kit";
import { dayGaps, mondayOf } from "../../lib/day-gaps";
import { shortNames } from "../../lib/short-subject";

// Timetable blocks by type (design PDF): the subject's name says whether it is a lab, mentoring, the library hour or an exam.
type SessionKind = "class" | "lab" | "mentoring" | "library" | "exam";
const sessionKind = (course: string): SessionKind => /\blabs?\b/i.test(course) ? "lab" : /mentor/i.test(course) ? "mentoring"
  : /library/i.test(course) ? "library" : /\b(exam|test|cie|see)\b/i.test(course) ? "exam" : "class";
const kindLabel: Record<SessionKind, string> = { class: "Class", lab: "Lab", mentoring: "Mentoring", library: "Library", exam: "Exam" };

export const metadata = { title: "Timetable" };

export default async function Timetable({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}) {
  const params = await searchParams;
  const [user,current] = await Promise.all([account(),scope(params.institution,params.role)]);
  // The principal sets up weekly timetables (like the office) but takes no attendance, so their Timetable is the weekly grid.
  if (current.role==="principal") redirect(`/timetable/grid?${workspaceQuery(current)}`);
  if (!["student","faculty","admin","hod"].includes(current.role)) notFound();
  const mine = await workspaces(user.id);
  const workspace = mine.find(option=>option.id===current.institution && option.role===current.role);
  if (!workspace) notFound();
  const timezone = workspace.timezone;
  const selectedID = z.uuid().safeParse(params.session);
  if (params.session && !selectedID.success) notFound();
  const shown = <Shown params={params} user={user} current={current} mine={mine} timezone={timezone} />;
  // One class (?session=) is checked before anything is sent, so a class that is not theirs still answers "not found".
  return <Chrome user={user} current={current} section="/timetable">{params.session ? <>{shown}<OpenAtHash /></>
    : <Framed fallback={<PageFrame label="Loading your timetable" shape="week" />}>{shown}</Framed>}</Chrome>;
}

async function Shown({ params, user, current, mine, timezone }: { params: Record<string,string|undefined>; user: Awaited<ReturnType<typeof account>>; current: Scope; mine: Awaited<ReturnType<typeof workspaces>>; timezone: string }) {
  const editor = current.role==="faculty" ? ["admin","hod","principal"].map(role=>mine.find(o=>o.id===current.institution && o.role===role)).find(Boolean) : undefined;
  const date = new Intl.DateTimeFormat("sv-SE",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit"});
  const time = localeDateFormat({timeZone:timezone,hour:"numeric",minute:"2-digit"});
  const today = date.format(new Date());
  const day = z.iso.date().safeParse(params.day).data ?? today;
  const days = params.view==="week" ? 7 : 1;
  const selectedID = z.uuid().safeParse(params.session);
  const [sessions,upcoming,summary,options,detail,targets,requests] = await Promise.all([
    timetable(current,day,days),current.role==="faculty" || current.role==="student" ? nextClass(current) : null,
    attendanceSummary(current),timetableOptions(current),selectedID.success ? sessionDetail(current,selectedID.data) : null,planningOptions(current),
    corrections(current),
  ]);
  const [plans, density] = await Promise.all([studentAttendancePlans(current), weekDensity(current)]);
  // Shades of how many classes stand at one time say nothing about one person's week; that week gets the whole width instead.
  const crowded = density.some(cell => cell.classes > 1);
  const planFor = (offering:string) => plans.find(plan=>plan.offering_id===offering);
  const unrecorded = plans.filter(plan=>!summary.some(row=>row.offering_id===plan.offering_id));
  const [eligibility,busDelays,drafts,batches,changeRequests,limits,dutyRequests,examCell] = await Promise.all([attendanceEligibility(current),
    detail ? busDelayReview(current,detail.row.id) : Promise.resolve([]), departmentDrafts(current), sectionBatches(current),
    classChangeRequests(current), teachingLimits(current), dutyChangeRequests(current), hasDuty(current,"exam_cell")]);
  if (selectedID.success && !detail) notFound();
  const [alternatives,changes] = detail ? await Promise.all([campusChangeAlternatives(current,detail.row.id),upcomingRoomChanges(current,detail.row.id)]) : [[],[]];
  const proposals = detail ? await classProposals(current,detail.row.id) : [];
  const query = workspaceQuery(current), correcting = prefill(params,"correction").asked;  // opened from the ask box: "I was present but marked absent"
  const rollOpen = current.role==="faculty" && detail && (detail.row.state==="published" || detail.row.state==="conducted") && detail.row.start<=new Date() &&
    detail.learners.length>0 && (!detail.row.substitute_id || detail.row.substitute_id===current.account);
  const work = rollOpen ? await waitingClasses(current) : null;
  const clashes = (d:{section_clash:boolean;teacher_clash:boolean;room_clash:boolean;booking_clash:boolean}) =>
    [d.section_clash && "section busy", d.teacher_clash && "teacher busy", d.room_clash && "room busy", d.booking_clash && "room booked"].filter(Boolean) as string[];
  const base = `/timetable?${query}`;
  const period = `${base}&day=${day}&view=${days===1 ? "day" : "week"}`;
  const offset = (amount:number) => new Date(Date.parse(day)+amount*86400000).toISOString().slice(0,10);
  const sessionLink = (id:string) => `${period}&session=${id}#class-details`;
  const wall = (instant:Date) => {
    const clock = new Intl.DateTimeFormat("en-GB",{timeZone:timezone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
    return `${date.format(instant)}T${clock.format(instant)}`;
  };
  const selectedOn = (localDay:string) => detail && date.format(detail.row.start) <= localDay &&
    date.format(new Date(detail.row.finish.getTime()-1)) >= localDay;
  const switchDay = days===7 && detail && !selectedOn(day) ? date.format(detail.row.start) : day;
  const switchView = `${base}&day=${switchDay}&view=${days===1?"week":"day"}` +
    (detail ? `&session=${detail.row.id}` : "");
  // The next class has a card of its own only while the days on the screen do not hold it; there it stands in the line of the day.
  const nextElsewhere = upcoming && !sessions.some(item => item.id === upcoming.id) ? upcoming : null;
  const upcomingLink = upcoming ? `${base}&day=${date.format(upcoming.start)}&view=day&session=${upcoming.id}#class-details` : "";
  const periodLabel = new Intl.DateTimeFormat(viewerLocale(), {weekday:"short",day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
  // Named drafts are a test-only mode. No institutional group authorization is inferred.
  const fictionalPractice = process.env.NEXUS_FICTIONAL_PILOT==="true" &&
    process.env.NEXUS_FICTIONAL_ATTENDANCE_GROUP_NAMES==="true";
  const groupDraft = current.role==="faculty" && detail?.row.state==="conducted" ? attendanceGroupDraft({
    course:detail.row.course,section:detail.row.section,
    date:periodLabel.format(new Date(date.format(detail.row.start))),
    time:`${time.format(detail.row.start)} – ${time.format(detail.row.finish)}`,
    timezone,faculty:detail.row.teacher,roster:detail.learners.map(({ name, status })=>({name,status: status==="late" || status==="late-manual" ? "present" as const : status})),
    fictionalPractice,
  }) : null;
  const stateLabel = {draft:"Draft",published:"Scheduled",cancelled:"Cancelled",conducted:"Attendance recorded"};
  const label = (localDay:string) => new Intl.DateTimeFormat(viewerLocale(),{weekday:"short",day:"numeric",month:"short",timeZone:"UTC"}).format(new Date(localDay));
  const now = new Date();
  const groups = [...Map.groupBy(sessions, session => date.format(session.start))];
  // Bible p7: collision markers. Two of the person's own classes at the same time (parallel lab batches excepted for students).
  // A teacher's clash counts only classes they really take: their own (not a stand-in for a teacher who hasn't joined) or ones they cover.
  const ownClass = (x: (typeof sessions)[number]) => x.substitute_id === current.account || (x.faculty_id === current.account && x.teacher === user.name && !x.substitute);
  const clashFor = (item: (typeof sessions)[number], items: readonly (typeof sessions)[number][]) => {
    const kind = sessionKind(item.course);
    return (current.role === "faculty" ? ownClass(item) : current.role === "student") && item.state !== "cancelled" && items.some(other => other.id !== item.id
      && other.state !== "cancelled" && other.start < item.finish && item.start < other.finish && (current.role !== "faculty" || ownClass(other))
      && !(current.role === "student" && kind === "lab" && sessionKind(other.course) === "lab"));
  };
  // Board 03 academic day: the same timetable rows placed on a day or week grid of hours.
  const short = shortNames(sessions);
  const calendarEntries = (current.role === "student" || current.role === "faculty") ? sessions.map(item => ({ id: item.id, title: item.course, short: short(item.course),
    lines: [current.role === "faculty" ? item.section : "", item.room.split(",")[0]].filter(Boolean), start: item.start, finish: item.finish, kind: sessionKind(item.course), cancelled: item.state === "cancelled",
    clash: clashFor(item, groups.find(([d]) => d === date.format(item.start))?.[1] ?? []), href: sessionLink(item.id),
    group: item.section, who: item.substitute ?? item.teacher })) : [];
  // List under the hour grid (list-design-rules.md): grouped by time slot, one row per subject, classes as chips, no badges or underlines.
  // A live class covers a cancelled twin of the same subject, class and time (a class removed and added again), which shows once.
  const isLive = (item: (typeof sessions)[number]) => item.state === "published" && item.start <= now && now < item.finish;
  const slotsOf = (items: readonly (typeof sessions)[number][]) => [...Map.groupBy(supersede(items,
    item => `${item.course}|${item.section}|${item.start.getTime()}|${item.finish.getTime()}`, item => item.state === "cancelled",
    item => item.state === "published" || item.state === "conducted"),
  ({ item }) => `${time.format(item.start)}|${time.format(item.finish)}`)];
  const whoOf = (item: (typeof sessions)[number]) => item.substitute
    ? (item.substitute_id === current.account ? `You are covering for ${item.teacher}` : `Taken by ${item.substitute}`) : item.teacher;
  const attendanceWord = {"present":"Present","absent":"Absent","late":"Arrived late","bus delay excuse":"Bus delay excuse"} as const;
  const sessionRow = ({ item, replaces }: { item: (typeof sessions)[number]; replaces: boolean }, items: readonly (typeof sessions)[number][]) => {
    const live = isLive(item), kind = sessionKind(item.course), clash = clashFor(item, items);
    const status = [live ? "Now" : item.state === "published" ? days === 1 && item.id === upcoming?.id ? "Next" : "" : stateLabel[item.state], item.attendance ? attendanceWord[item.attendance] : ""].filter(Boolean).join(" · ");
    return <ListRow key={item.id} href={sessionLink(item.id)} title={item.course} tone={subjectHue(item.course)} cancelled={item.state === "cancelled"}
      emphasis={live ? "live" : clash ? "clash" : undefined} meta={status || undefined} metaTone={live ? "live" : undefined}
      subtitle={[kind !== "class" && kindLabel[kind], item.section, item.room, whoOf(item)].filter(Boolean).join(" · ")}
      notes={<>{clash && <RowNote tone="danger">Clash: another of your classes is at this time</RowNote>}
        {item.change_reason && <RowNote>Change: {item.change_reason}</RowNote>}
        {replaces && <RowNote>Replaces a cancelled class</RowNote>}</>} />;
  };
  const grid = days === 7 && calendarEntries.length > 0;
  const gaps = days === 1 && (current.role === "student" || current.role === "faculty") ? dayGaps(slotsOf(sessions).map(([, slot]) => slot[0].item), now) : [];
  const preferSection = current.role === "faculty" ? sessions.find(ownClass)?.section : sessions[0]?.section;
  return <div className={styles.page}>
    <PageHeader title="Timetable" actions={<>
      {(current.role==="admin" || current.role==="hod") && <Link className="button secondary" href={`/timetable/grid?${query}`}>Set up weekly timetables</Link>}
      {current.role==="faculty" && <Link className="button secondary" href={`/timetable/upload?${query}`}>Upload a timetable</Link>}
      {current.role==="student" && <a className="button secondary" href="#attendance">My attendance</a>}
      {editor && <Link className="button secondary" href={`/timetable/grid?${new URLSearchParams({institution:current.institution,role:editor.role})}`}>Edit class timetables</Link>}
    </>} />
    {(current.role==="student" || current.role==="faculty") && <SemesterNote current={current} />}
    {nextElsewhere && <section className={`panel nx-slab ${styles.next}`} aria-labelledby="next-class">
      <h2 id="next-class">{nextElsewhere.start<=now ? "Class in progress" : "Next class"}</h2>
      <Link href={upcomingLink}>{nextElsewhere.course}</Link>
      <p className="meta">{label(date.format(nextElsewhere.start))} · {time.format(nextElsewhere.start)} · {nextElsewhere.room}</p>
    </section>}

    <div className={styles.planner} data-student={current.role==="student" ? "true" : undefined} data-alone={current.role==="student" && !crowded || undefined}>
      <section className={`panel ${styles.schedule}`} data-line={days === 1 || undefined} data-grid={grid || undefined} aria-labelledby="class-schedule">
        <div className={styles.scheduleHead}>
          <h2 id="class-schedule">Class schedule</h2>
          <nav className={styles.segmented} aria-label="Timetable view">
            <Link href={days===1 ? `${base}&day=${day}&view=day` : switchView} aria-label="Day view" aria-current={days===1 ? "page" : undefined}>Day</Link>
            <Link href={days===7 ? `${base}&day=${day}&view=week` : switchView} aria-label="Week view" aria-current={days===7 ? "page" : undefined}>Week</Link>
          </nav>
        </div>
        <nav className={styles.period} aria-label="Timetable period">
          <Link href={`${base}&day=${offset(-days)}&view=${days===1?"day":"week"}`} aria-label={`Previous ${days===1?"day":"week"}`}><span aria-hidden="true">‹</span></Link>
          <p><time dateTime={day}>{label(day)}</time>{days===7 && <> – <time dateTime={offset(6)}>{label(offset(6))}</time></>}</p>
          <Link href={`${base}&day=${offset(days)}&view=${days===1?"day":"week"}`} aria-label={`Next ${days===1?"day":"week"}`}><span aria-hidden="true">›</span></Link>
          {day !== today && <Link className={styles.today} href={`${base}&day=${today}&view=day`}>Today</Link>}
        </nav>
        <ol className={styles.strip} aria-label={days === 7 ? "Week calendar by day" : "Days of this week"}>
          {Array.from({length:7}, (_, index) => {
            const localDay = days === 7 ? offset(index) : new Date(Date.parse(mondayOf(day)) + index*86400000).toISOString().slice(0,10);
            const count = sessions.filter(session => date.format(session.start) === localDay && session.state !== "cancelled").length;
            const parts = new Intl.DateTimeFormat(viewerLocale(),{weekday:"short",day:"numeric",timeZone:"UTC"}).formatToParts(new Date(localDay));
            return <li key={localDay}>
              <Link href={`${base}&day=${localDay}&view=day` + (detail && selectedOn(localDay) ? `&session=${detail.row.id}` : "")} aria-current={localDay===(days===7 ? today : day) ? "date" : undefined}
                aria-label={days===7 ? `${label(localDay)}: ${count ? `${count} class${count===1?"":"es"}` : "no classes"}` : `${label(localDay)}${localDay===today ? ", today" : ""}`}>
                <span>{parts.find(part=>part.type==="weekday")?.value}</span><strong>{parts.find(part=>part.type==="day")?.value}</strong>
                <i data-count={days===7 ? Math.min(count,3) : Number(localDay===today)} aria-hidden="true" />
              </Link>
            </li>;
          })}
        </ol>
        {/* A class is shown once: a day is a line, a week is a grid of hours where there is room for one and a list on a phone. */}
        {grid && <div className="only-laptop"><DayCalendar days={Array.from({ length: days }, (_, i) => offset(i))} entries={calendarEntries} timezone={timezone} prefer={preferSection}
          label="Classes laid out by day and hour" /></div>}
        {sessions.length ? <div className={grid ? "only-phone" : undefined}><div className={styles.days}>{groups.map(([localDay, items]) => <section key={localDay} aria-label={label(localDay)}>
          {days === 7 && <GroupHeader>{label(localDay)}{localDay === today ? " · Today" : ""}</GroupHeader>}
          <SlotList line={days === 1}>{slotsOf(items).flatMap(([key, slot], index) => [days === 1 && gaps[index] && <FreeTime key={`free ${key}`} now={gaps[index]!.now}>{gaps[index]!.text}</FreeTime>, <TimeSlot key={key} start={time.format(slot[0].item.start)} end={time.format(slot[0].item.finish)}
            dateTime={slot[0].item.start.toISOString()} hours={days === 1 ? (slot[0].item.finish.getTime() - slot[0].item.start.getTime()) / 3600000 : undefined} over={slot.every(({ item }) => item.finish <= now)}>
            {[...Map.groupBy(slot, ({ item }) => `${item.course}|${sessionKind(item.course)}`).values()].map(row => row.length > 1
              ? <SlotRow key={row[0].item.id} id={`subject-${row[0].item.id}`} title={row[0].item.course} tone={subjectHue(row[0].item.course)}
                  subtitle={[sessionKind(row[0].item.course) !== "class" && kindLabel[sessionKind(row[0].item.course)], new Set(row.map(r => r.item.section)).size > 1 && `${new Set(row.map(r => r.item.section)).size} sections`,
                    new Set(row.map(r => r.item.room)).size === 1 && row[0].item.room,
                    new Set(row.map(r => whoOf(r.item))).size === 1 && whoOf(row[0].item)].filter(Boolean).join(" · ")}
                  chips={row.map(({ item }) => ({ key: item.id, href: sessionLink(item.id), label: item.section, cancelled: item.state === "cancelled",
                    status: isLive(item) ? "Now" : item.state === "draft" || item.state === "conducted" ? stateLabel[item.state] : undefined }))
                    .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }))}
                  meta={row.some(({ item }) => isLive(item)) ? "Now" : undefined}
                  notes={<>{row.some(({ item }) => clashFor(item, items)) && <RowNote tone="danger">Clash: another of your classes is at this time</RowNote>}
                    {row.some(r => r.replaces) && <RowNote>{[...new Set(row.filter(r => r.replaces).map(r => r.item.section))].join(", ")} replaces a cancelled class</RowNote>}</>} />
              : sessionRow(row[0], items))}
          </TimeSlot>])}</SlotList>
        </section>)}</div></div> : <div className="empty-state"><p>{days === 1 ? "No classes on this day." : "No classes in this period."}{upcoming && <> The next one is <Link href={upcomingLink}>{label(date.format(upcoming.start))}</Link>.</>}</p>
          {current.role==="faculty" && <p>Held a class that isn’t on the timetable? <Link href={`/attendance?institution=${current.institution}`}>Take attendance for it</Link>.</p>}</div>}
      </section>
    {crowded && <section className="panel" aria-labelledby="week-heat"><h2 id="week-heat" className="sr-only">This week at a glance</h2>
      <HeatGrid title="This week at a glance: classes at each time" cells={density} /></section>}
    {current.role==="hod" && <section id="planning" className="panel stack" tabIndex={-1} aria-labelledby="planning-title">
      <h2 id="planning-title">Draft classes for your department</h2>
      <p className="meta">Drafts that are not published yet, checked against published classes and confirmed room bookings. Build and publish each class’s week on the weekly timetable.</p>
      {drafts.length ? <>
        <ConflictGrid timezone={timezone} drafts={drafts.map(d => ({ id: d.id, start: d.starts_at, finish: d.ends_at, label: `${d.course} · ${d.section} · ${d.teacher} · ${d.room}`, clashes: clashes(d) }))} />
        <ul className="items only-phone">{drafts.map(d=><li key={d.id} className="stack">
          <strong>{d.course} · {d.section}</strong>
          <span className="meta">{label(date.format(d.starts_at))}, {time.format(d.starts_at)}–{time.format(d.ends_at)} · {d.teacher} · {d.room}</span>
          <span className={clashes(d).length ? "tag tag-attention" : "tag"}>{clashes(d).length ? `Clash: ${clashes(d).join(", ")}` : "No clash"}</span>
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Draft classes and clashes">
          <thead><tr><th scope="col">When</th><th scope="col">Class</th><th scope="col">Teacher</th><th scope="col">Room</th><th scope="col">Check</th></tr></thead>
          <tbody>{drafts.map(d=><tr key={d.id}><td>{label(date.format(d.starts_at))}, {time.format(d.starts_at)}–{time.format(d.ends_at)}</td>
            <td>{d.course} · {d.section}</td><td>{d.teacher}</td><td>{d.room}</td>
            <td><span className={clashes(d).length ? "tag tag-attention" : "tag"}>{clashes(d).length ? `Clash: ${clashes(d).join(", ")}` : "No clash"}</span></td></tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No draft classes for your department.</p>}
    </section>}
    {current.role==="student" && <section id="attendance" className={`panel ${styles.attendance}`} tabIndex={-1} aria-labelledby="attendance-title">
      <h2 id="attendance-title">My attendance</h2>
      <p className="meta">Counted from the classes marked for you, as for your exams: excused absences are left out.</p>
      {summary.length || unrecorded.length ? <ul className="items">{summary.map(row=>{ const plan = planFor(row.offering_id);
        const present = plan ? plan.present : row.present, total = plan ? plan.counted : row.recorded; return <li key={row.offering_id}>
        <div className={styles.attendanceRow}>
          <ProgressRing value={present} total={total} target={plan?.minimum ?? row.target} label={`${row.course} attendance`} size={96} />
          <div><h3>{row.course} · {row.term}</h3>
            {plan ? <p>Official so far: {total ? `${present} of ${total} class${total === 1 ? "" : "es"} attended · ${attendancePercentage(present,total)}%` : "no classes counted yet"}
              {plan.excused > 0 && <span className="meta"> · {plan.excused} excused absence{plan.excused === 1 ? "" : "s"} not counted</span>}</p>
              : <p>{row.present} of {row.recorded} recorded classes attended · {attendancePercentage(row.present,row.recorded)}%</p>}
            {row.target != null && row.source !== "College attendance minimum" && <p className="meta">Planning target {row.target}%{row.source && ` · ${row.source}`} (a goal, not the exam rule)</p>}
            {eligibility && (() => { const e = eligibility.rows.find(r => r.course === row.course && r.term === row.term); return e && <p className="meta">
              {e.eligible ? "Meets" : <strong>Below</strong>} the {e.threshold}% minimum{e.scheme_rule && ` for the ${e.scheme}`} in {eligibility.policy.title} (version {eligibility.policy.version}) on recorded classes so far
              {e.excused > 0 && <>, with {e.excused} absence{e.excused === 1 ? "" : "s"} excused by an approved exception ({e.percent ?? "no counted classes"}{e.percent ? "%" : ""})</>}</p>; })()}</div>
        </div>
        {plan && <AttendanceForecast plan={plan} official={false} />}
      </li>; })}{unrecorded.map(plan=><li key={plan.offering_id}><h3>{plan.course}</h3><AttendanceForecast plan={plan} /></li>)}</ul>
        : <p className="empty-state">No attendance recorded yet.</p>}
      <p><Link href={`/attendance-exceptions?${query}`}>Ask for medical leave or official duty to be excused</Link></p>
    </section>}
      {(current.role==="student" || (current.role==="faculty" && requests.length>0)) && <section id="corrections" className="panel" tabIndex={-1} aria-labelledby="corrections-title">
        <h2 id="corrections-title">{current.role==="student" ? "Attendance corrections" : "Attendance correction requests"}</h2>
        <p className="meta">{current.role==="student" ? "Open a recorded class where you are marked absent to request a correction. Your teacher records the decision and reason."
          : "Accepting saves the attendance again with the student present. Both decisions are recorded with your reason and sent to the student."}</p>
        {requests.length ? <ul className="items nx-timeline">{requests.map(row=><li key={row.id} id={`item-${row.id}`}>
          <div className="row spread"><h3>{row.course} · {row.section} · {label(date.format(row.start))}, {time.format(row.start)}</h3>
            <span className={row.status==="submitted" ? "tag tag-attention" : "tag"}>{{submitted:"Awaiting decision",accepted:"Accepted",declined:"Declined"}[row.status]}</span></div>
          <p className="meta">{current.role==="faculty" && `${row.student} · `}Requested {label(date.format(row.created_at))}</p>
          <p>{row.reason}</p>
          {row.decision_reason && <p className="meta">Decision: {row.decision_reason}</p>}
          {current.role==="faculty" && <ActionForm action={timetableAction} context={current} operation="correction-decide" label="Record decision">
            <input type="hidden" name="correction" value={row.id} />
            <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
              <option value="accept">Accept and mark present</option><option value="decline">Decline</option></select></label>
            <label>Reason<input name="reason" maxLength={500} required /></label>
          </ActionForm>}
        </li>)}</ul> : <p className="empty-state">No correction requests.</p>}
      </section>}
      {(current.role==="admin" || changeRequests.length>0) && <ClassChanges requests={changeRequests} current={current} timezone={timezone} chosen={params.change} />}
      {(examCell || dutyRequests.length>0) && <DutyChanges requests={dutyRequests} current={current} timezone={timezone} office={examCell} chosen={params.change} />}
      {current.role==="admin" && <TeachingLimits limits={limits} current={current} />}
      {current.role==="admin" && <LabBatches sections={batches} current={current} />}
      {current.role==="admin" && <section className="panel stack">
        <h2>Weekly timetable</h2>
        <p>Build and publish each class’s week on the weekly timetable. A room is optional there.</p>
        <p><Link className="button" href={`/timetable/grid?${query}`}>Open weekly timetable</Link></p>
      </section>}
      {current.role==="admin" && options.staff.length > 0 && options.rooms.length > 0 && <section className="panel">
        <h2>Draft a weekly series in a room</h2>
        {options.staff.length && options.rooms.length ? <ActionForm action={timetableAction} context={current} operation="draft" label="Create class draft">
          <label>Course and instructor<select name="teaching" required>{options.staff.map(item=><option key={`${item.offering}|${item.faculty}`} value={`${item.offering}|${item.faculty}`}>{item.label}</option>)}</select></label>
          <label>Room<select name="room" required>{options.rooms.map(room=><option key={room.id} value={room.id}>{room.label}</option>)}</select></label>
          <label>First start<input type="datetime-local" name="start" required /></label>
          <label>First end<input type="datetime-local" name="end" required /></label>
          <label>Weekly occurrences<input type="number" min={1} max={16} name="weeks" defaultValue={1} required /></label>
          <label>Who attends<select name="batch" defaultValue=""><option value="">Whole section</option>
            {batches.flatMap(sec=>sec.batches.map(b=><option key={b.id} value={b.id}>{sec.name} · {b.name}</option>))}</select></label>
        </ActionForm> : <p>Assign an active instructor and <Link href={`/clubverse/booking?${query}`}>add a campus room</Link> before drafting.</p>}
      </section>}
      {targets.length > 0 && <section className="panel">
        <h2>Attendance planning targets</h2>
        <p className="meta">Choose a course to set its advisory percentage. Students see the source alongside their forecast.</p>
        {targets.map(item=><details key={item.id}>
          <summary>{item.label} · {item.percent === null ? "No target" : item.percent+"%"}</summary>
          <ActionForm key={item.revision} action={timetableAction} context={current} operation="target" label="Save planning target">
            <input type="hidden" name="offering" value={item.id} />
            <input type="hidden" name="revision" value={item.revision} />
            <label>Target percentage (clear to withdraw)<input type="number" name="percent" min="1" max="100" step="1" defaultValue={item.percent ?? ""} /></label>
            <label>Policy reference or withdrawal reason<input name="source" maxLength={200} required defaultValue={item.source ?? ""} /></label>
          </ActionForm>
        </details>)}
      </section>}
      {detail && <section className={`panel ${styles.classDetail}`} style={recordTransition(current,"session",detail.row.id)} id="class-details" tabIndex={-1} aria-labelledby="class-detail-title">
        <h2 id="class-detail-title">{detail.row.course} class</h2>
        <p><time dateTime={detail.row.start.toISOString()}>{periodLabel.format(new Date(date.format(detail.row.start)))} · {time.format(detail.row.start)}</time> – {time.format(detail.row.finish)} · <strong>{detail.row.room}</strong></p>
        <p className="meta">{stateLabel[detail.row.state]}{detail.row.change_reason ? ` · ${detail.row.change_reason}` : ""}</p>
        {detail.row.substitute && <p>{detail.row.substitute_id === current.account ? `You are covering this class for ${detail.row.teacher}.` : `Taken by ${detail.row.substitute}, covering for ${detail.row.teacher}.`}</p>}
        {changes[0]&&<aside aria-label="Verified room change">
          <h3>Verified room change</h3>
          <p>Moved from {changes[0].from_room_name} to {changes[0].to_room_name}. Go to {changes[0].current_room} at the displayed time.</p>
          <p className="meta">Timetable version {changes[0].revision} · Published {date.format(changes[0].published_at)} at {time.format(changes[0].published_at)} · {changes[0].reason}</p>
          {current.role==="admin"&&<PreparedMessage title="Room-change announcement" buttonLabel="Copy room-change update"
            description="The published timetable is the source. Paste this only to the affected class or the staff group of this college."
            message={roomChangeMessage({course:detail.row.course,section:detail.row.section,
              date:periodLabel.format(new Date(date.format(detail.row.start))),time:`${time.format(detail.row.start)} (${timezone})`,
              oldRoom:changes[0].from_room_name,newRoom:changes[0].to_room_name})}/>}
        </aside>}
        {current.role==="admin"&&detail.row.state==="published"&&detail.row.start>new Date()&&<details>
          <summary>Campus Change Brief: replace the room</summary>
          <p className="meta">Time and teacher stay the same. Choices are preapproved room alternatives with sufficient recorded seats and no current schedule or confirmed-booking conflict.</p>
          {alternatives.length?<ActionForm action={timetableAction} context={current} operation="move-room" label="Review room change"
            confirmationTitle="Review room change" confirmationLabel="Publish room change"
            confirmation={`${detail.row.course} · ${date.format(detail.row.start)}, ${time.format(detail.row.start)}. The timetable will change from ${detail.row.room} to the selected room for ${alternatives[0].affected} active students. The class time and teacher stay the same. No external message is sent.`}>
            <input type="hidden" name="session" value={detail.row.id}/>
            <input type="hidden" name="revision" value={detail.row.revision}/>
            <p>Active students affected: {alternatives[0].affected}. The assigned teacher is unchanged.</p>
            <label>Replacement room<select name="room" required defaultValue="">
              <option value="" disabled>Choose an approved room</option>
              {alternatives.map(room=><option key={room.id} value={room.id}>{room.name} · {room.location} · {room.capacity} seats</option>)}
            </select></label>
            <label>Public reason for room change<input name="reason" maxLength={500} required /></label>
          </ActionForm>:<p className="empty-state">No approved alternative with sufficient recorded capacity is currently available.</p>}
        </details>}
        {groupDraft && <AttendanceGroupCopy key={detail?.row.revision} draft={groupDraft} fictionalPractice={fictionalPractice} />}
        {current.role==="student" && detail.row.attendance && <p>Your attendance: {detail.row.attendance}</p>}
        {current.role==="student" && detail.row.state==="conducted" && detail.row.attendance==="absent"
          && !requests.some(row=>row.session_id===detail.row.id && row.status==="submitted") && <details open={correcting}>
          <summary>Request an attendance correction</summary>
          <ActionForm action={timetableAction} context={current} operation="correction-request" once label="Send correction request">
            <input type="hidden" name="session" value={detail.row.id} />
            <label>Why should this mark change?<textarea name="reason" maxLength={500} required defaultValue={correcting ? "I was present in this class." : undefined} /></label>
          </ActionForm>
        </details>}
        {busDelays.length>0 && <section aria-label="Bus delays" className="stack">
          <p><strong>Bus delayed this morning</strong> · boarding recorded on a delayed college bus before this, their first class today.</p>
          <ul className="items">{busDelays.map(note=>{
            const choice = note.accepted ? null : note.mark==="late" ? "excused_late" : note.mark==="absent" ? "excused_absence" : null;
            return <li key={note.student_id} className="stack">
              <span>{note.name}<span className="meta"> · delay reported {localeDateFormat({timeStyle:"short",timeZone:timezone}).format(note.reported_at)}</span></span>
              <span className={note.accepted ? "tag" : "tag tag-attention"}>{note.accepted==="excused_late" ? "Accepted: excused late" : note.accepted==="excused_absence" ? "Accepted: excused absence"
                : note.mark===null ? "Attendance not recorded yet" : "Not accepted"}</span>
              {(choice || note.accepted) && <ActionForm action={timetableAction} context={current} operation="bus-delay" secondary={Boolean(note.accepted)}
                label={note.accepted ? `Withdraw acceptance for ${note.name}` : choice==="excused_late" ? `Accept as excused late for ${note.name}` : `Accept as excused absence for ${note.name}`}>
                <input type="hidden" name="session" value={detail.row.id} /><input type="hidden" name="student" value={note.student_id} />
                <input type="hidden" name="outcome" value={choice ?? "withdrawn"} />
                <label>Reason for {note.name}<input name="reason" maxLength={500} required /></label>
              </ActionForm>}
            </li>;
          })}</ul>
          <p className="meta">Record what you observed. Nothing changes until the teacher or the office accepts a delay for a recorded late arrival or absence; an accepted absence is left out of attendance like an approved exception. The original mark is kept.</p>
        </section>}
        {detail && rollOpen && work && <RollSheet key={detail.row.id} current={{institution:current.institution,account:current.account}} session={detail.row.id}
          revision={detail.row.revision} learners={inRollOrder(detail.learners)} correction={detail.row.state==="conducted"} headingLevel={3}
          title={`${detail.row.course} · ${detail.row.section}`} when={`${periodLabel.format(new Date(date.format(detail.row.start)))}, ${time.format(detail.row.start)}`}
          next={nextWaiting(current,work.waiting,detail.row.id,work.now,timezone)} selfHref={rollSheetHref(current,detail.row.id)} homeHref={`/?${query}`} />}
        {current.role==="faculty" && detail.row.state==="published" && (detail.row.start>new Date() || !detail.learners.length)
          && <p className="meta">{detail.row.start>new Date() ? "Attendance opens when the class starts." : "No active students are rostered for this class."}</p>}
        {current.role==="faculty" && detail.row.state==="published" && detail.row.start>new Date() && !proposals.some(p=>p.status==="pending") && <details>
          <summary>Propose a time change</summary>
          <ActionForm action={timetableAction} context={current} operation="propose-time" label="Send time proposal">
            <input type="hidden" name="session" value={detail.row.id} /><input type="hidden" name="revision" value={detail.row.revision} />
            <label>Proposed start<input type="datetime-local" name="start" required /></label>
            <label>Proposed end<input type="datetime-local" name="end" required /></label>
            <label>Reason<input name="reason" maxLength={500} required /></label>
          </ActionForm>
        </details>}
        {proposals.length>0 && <section aria-label="Time change proposals"><h3>Time change proposals</h3><ul className="items">{proposals.map(p=><li key={p.id}>
          <strong>{p.status==="pending" ? "Awaiting office review" : p.status==="approved" ? "Approved" : "Declined"}</strong>
          {p.start && p.end && <p>{wallTime(p.start)} – {wallTime(p.end)}</p>}<p>{p.reason}</p>
          {p.decision_reason && <p>Office decision · {p.decision_reason}</p>}
          {current.role==="admin" && p.status==="pending" && <p className="meta">The office decides this in Class-change requests on this page.</p>}
        </li>)}</ul></section>}
        {current.role==="admin" && (detail.row.state==="draft" || (detail.row.state==="published" && detail.row.start>new Date())) &&
          (detail.row.state==="draft" ? ["publish"] as const : ["move","cancel"] as const).map(operation=><details key={operation} open={operation==="publish"}>
            <summary>{operation==="publish" ? "Publish weekly series" : operation==="move" ? "Move this class" : "Cancel this class"}</summary>
            <ActionForm action={timetableAction} context={current} operation={operation}
              label={operation==="publish" ? "Publish series" : operation==="move" ? "Save new time" : "Cancel class"}>
              <input type="hidden" name="session" value={detail.row.id} /><input type="hidden" name="revision" value={detail.row.revision} />
              {operation==="move" && <><label>New start<input name="start" type="datetime-local" defaultValue={wall(detail.row.start)} required /></label>
                <label>New end<input name="end" type="datetime-local" defaultValue={wall(detail.row.finish)} required /></label></>}
              {operation!=="publish" && <label>Reason<input name="reason" maxLength={500} required /></label>}
            </ActionForm>
          </details>)}
      </section>}
    </div>
  </div>;
}
