import { Fold } from "../overview/fold";
import { PageSkeleton } from "../skeleton";
import { recordTransition } from "../experience/record-transition";
import { QuickLookup } from "../aura/quick-lookup";
import { ClassTimeline } from "../experience/class-timeline";
import { openOpportunityCount } from "../../lib/opportunities";
import { attendancePercentage } from "../../lib/attendance-math";
import { nextClasses, changedClasses, upcomingRoomChanges } from "../../lib/academic-day";
import Link from "next/link";
import { CourseMicro } from "../experience/design-charts";
import { subjectProgress } from "../../lib/visual-insights";
import { offerings, studentAssignmentSummaries } from "../../lib/assignments";
import { notices } from "../../lib/connected";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { Icon } from "../experience/workspace-icon";
import styles from "./home.module.css";
import { StudentHomeFocus } from "./home-focus";
import { isBelow, studentAttendancePlans, studentInsights } from "../../lib/attendance-insights";
import { attendanceStand } from "../../lib/attendance-math";
import { studentFollowUps } from "../../lib/academic-snapshot";
import { exams } from "../../lib/exams";
import { studentActions, visibleActions } from "../../lib/student-actions";
import { NeedsYou } from "./needs-you";
import { StudentAttendance } from "../attendance/student-attendance";
import { notifications } from "../../lib/automation";
import { Inbox } from "../experience/inbox";
import { preferences } from "../../lib/preferences";
import { formats } from "../../lib/locale-format";
import { parentMeetings } from "../../lib/parent-teacher";
import { weeklyTimetablePublished } from "../../lib/timetable-grid";
import { AttendanceCharts } from "../attendance/attendance-charts";
import { fileKind, studyMaterials } from "../../lib/study-materials";
import { Provenance } from "../experience/ui-kit";
import { Unfold, UnfoldFacts } from "../experience/learn-tutor";
import unfold from "../experience/learn-tutor.module.css";

export function StudentHomeLoading() {
  return <div className={styles.home}><PageSkeleton label="Loading your campus overview…" /></div>;
}

// Deadline stack priority (design PDF): a coloured dot and a word from the due date alone; nothing for submitted work.
function duePriority(deadline: Date, submitted: boolean, accepting: boolean) {
  if (submitted || !accepting) return null;
  const hours = (deadline.getTime() - Date.now()) / 3_600_000;
  return hours <= 24 ? { tone: "today", label: "Due within a day" } : hours <= 72 ? { tone: "soon", label: "Due soon" }
    : hours <= 168 ? { tone: "week", label: "This week" } : { tone: "later", label: "Later" };
}

/** The student part of the full overview. */
export async function StudentHome({current, timezone, all}:{current:Scope;timezone:string;all:boolean}) {
  const [assignments, courses, updates, next, attendance, opportunityCount, inbox, roomChanges, chosen, ptms, scheduled, materials, subjects,
    changes, sittings, plans, followUps] = await Promise.all([
    studentAssignmentSummaries(current), offerings(current), notices(current,"published",3), nextClasses(current),
    studentInsights(current).then(own => own?.subjects ?? []), openOpportunityCount(current), notifications(current), upcomingRoomChanges(current), preferences(current),
    parentMeetings(current), weeklyTimetablePublished(current.institution),
    studyMaterials(current, { limit: 4 }), subjectProgress(current),
    changedClasses(current), exams(current), studentAttendancePlans(current), studentFollowUps(current),
  ]);
  const upcoming = next[0];
  const progress = new Map(subjects.map(p => [p.offering, p]));
  const nextLabel = (d: Date | null) => d ? new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: timezone }).format(d) : undefined;
  const now = new Date();
  const query = workspaceQuery(current);
  const fmt = formats(chosen.locale, timezone);
  const open = assignments.filter(item=>item.accepting && !item.submitted);
  const recorded = attendance.reduce((sum,row) => sum + row.recorded, 0);
  const present = attendance.reduce((sum,row) => sum + row.present, 0);
  // Against the exam rule, as on My attendance and My academics; the planning target or college minimum only where no rule is set.
  const planOf = new Map(plans.map(p => [p.offering_id, p]));
  const below = attendance.filter(row => { const p = planOf.get(row.offering);
    return p && p.minimum !== null ? attendanceStand(p.present, p.counted, p.remaining, p.minimum) === "below" : isBelow(row.present, row.recorded, row.target); }).length;
  const published = assignments.flatMap(item => item.result_published_at
    ? [{ id: item.id, title: item.title, course: item.course, publishedAt: item.result_published_at }]
    : []);
  const latestFeedback = published.sort((a,b) => b.publishedAt.getTime() - a.publishedAt.getTime())[0];
  const coursework = open[0] ?? latestFeedback;
  // One ordered list (lib/student-actions.ts). Room changes already have their own panel right above it, so they are not repeated here;
  // My academics lists everything.
  const inPanel = new Set(roomChanges.map(change=>change.id)), taught = new Set(courses.filter(c=>!c.retired).map(c=>c.id));
  const needs = visibleActions(studentActions({ now, timezone, query, changes: changes.filter(c=>!inPanel.has(c.id)), assignments, exams: sittings,
    plans: plans.filter(p=>taught.has(p.offering_id)), next, followUps }), 4);
  const lead = needs.shown[0], leadWork = lead?.key.startsWith("work:") ? assignments.find(item=>`work:${item.id}`===lead.key) : undefined;
  const classHref = (id:string,start:Date) =>
    `/timetable?${query}&day=${new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeZone:timezone}).format(start)}&view=day&session=${id}#class-details`;
  // Bible p6 bento provenance: each home card says where its numbers come from, and when they last changed (a record's own
  // time) or when they were read (this page's time).
  const readAt = fmt.time(now);
  const assignmentList = (items:typeof assignments) => <ul className={styles.list}>{items.map(item=>{
    const status = item.result_published_at ? "Result published" : item.submitted ? "Submitted" : item.accepting ? "Ready to submit" : "Deadline passed";
    return <li key={item.id} id={`student-assignment-${item.id}`} tabIndex={-1}>
      <div>
        <Link className={styles.record} href={`/assignments/${item.id}?${query}`}>{item.title}</Link>
        <p>{item.course} · {item.section}</p>
        <p>{(() => { const p = duePriority(item.deadline, item.submitted, item.accepting); return p &&
          <span className={styles.dueDot} data-priority={p.tone}>{p.label} · </span>; })()}Due <time dateTime={item.deadline.toISOString()}>{fmt.dayMonth(item.deadline)}</time></p>
      </div>
      <span className={styles.status} data-tone={item.submitted ? "complete" : item.accepting ? "open" : "neutral"}>{status}</span>
    </li>;
  })}</ul>;
  const overdue = assignments.filter(item=>!item.accepting && !item.submitted && !item.before_joining).length;
  const history = assignments.filter(item=>!item.accepting || item.submitted);
  const live = upcoming && upcoming.start <= now;
  const nowCard = <section className={styles.now} style={upcoming ? recordTransition(current,"session",upcoming.id) : undefined} aria-label="Next class">
    <h2>{upcoming && <span className="nx-live" aria-hidden="true" />}{live ? "Class in progress" : "Next class"}</h2>
    {upcoming ? <>
      <a className={styles.nowLink} href={classHref(upcoming.id,upcoming.start)}>{upcoming.course}<Icon name="arrow" /></a>
      <p className={styles.nowMeta}><time dateTime={upcoming.start.toISOString()}>{fmt.dayMonth(upcoming.start)}</time> <b className="nx-chip"><Icon name="pin" size={14} />{upcoming.room}</b></p>
      {/* Bible row 293: the card unfolds in place with the rest of the class's published details (the room is already above). */}
      <Unfold summary="Class details" tone="slab" overlay>
        <UnfoldFacts rows={[
          { label: "When", value: <>{fmt.weekday(upcoming.start)} · <time dateTime={upcoming.start.toISOString()}>{fmt.time(upcoming.start)}</time> to <time dateTime={upcoming.finish.toISOString()}>{fmt.time(upcoming.finish)}</time></> },
          { label: "Teacher", value: upcoming.substitute ? `${upcoming.substitute}, covering for ${upcoming.teacher}` : upcoming.teacher },
          { label: "Section", value: upcoming.section },
          ...(upcoming.change_reason ? [{ label: "Change", value: upcoming.change_reason }] : []),
        ]} />
        <a className={unfold.unfoldLink} href={classHref(upcoming.id,upcoming.start)}>Open the full class page <span aria-hidden="true">→</span></a>
      </Unfold>
    </> : courses.length && scheduled ? <><strong className={styles.nowLink}>No upcoming classes</strong><p className={styles.nowMeta}>Open My timetable to check the rest of the week.</p></>
      : <><strong className={styles.nowLink}>Timetable not set up yet</strong><p className={styles.nowMeta}>Your classes appear when your HOD or the office publishes the timetable.</p></>}
  </section>;
  return <StudentHomeFocus timetableHref={`/timetable?${query}`} now={nowCard} heading={<p className={styles.date}>{fmt.weekday(now)}</p>}>

    {!courses.length && !assignments.length && !recorded && <section className={styles.panel} aria-labelledby="student-welcome">
      <div className={styles.sectionHead}><h2 id="student-welcome"><Icon name="spark" />Welcome to NEXUS</h2>
        <p>You are signed in as a student. Here is what happens next.</p></div>
      <ol className="first-steps-list">
        <li><span className="first-steps-n" aria-hidden="true">1</span><div><strong>Your HOD or the college office will publish your timetable</strong>
          <p className="meta">Your subjects, classes and rooms then appear here and in Timetable.</p></div></li>
        <li><span className="first-steps-n" aria-hidden="true">2</span><div><strong>Read notices</strong>
          <p className="meta">Teachers, your department and the principal post them. A badge on Notices shows what is new.</p></div>
          <Link className="button secondary" href={`/notices?${query}`}>Notices</Link></li>
        <li><span className="first-steps-n" aria-hidden="true">3</span><div><strong>Turn on phone alerts</strong>
          <p className="meta">So a new notice reaches you even when NEXUS is closed.</p></div>
          <Link className="button secondary" href={`/settings?${query}#phone-alerts`}>Phone alerts</Link></li>
      </ol>
    </section>}
    {roomChanges.length>0&&<section className={`${styles.panel} ${styles.roomBrief}`} aria-labelledby="student-room-updates">
      <h2 id="student-room-updates"><Icon name="notice" />Confirmed room changes</h2>
      <ul className={styles.list}>{roomChanges.map(change=><li key={change.id}><div>
        <a className={styles.record} href={classHref(change.id,change.start)}>{change.course}: moved to {change.current_room}</a>
        <p>{fmt.dayMonth(change.start)} · Previously {change.from_room_name} · Published timetable</p>
      </div></li>)}</ul>
    </section>}
    <div className={styles.bento}>
      <section className={`${styles.priority} ${styles.coursework}`} data-span="due" style={leadWork ? recordTransition(current,"assignment",leadWork.id) : undefined} aria-labelledby="next-coursework">
        <h2><Icon name="check" />What needs you</h2>
        {/* The region keeps the name it has always had for its assignments; people see "What needs you". */}
        <span id="next-coursework" className="sr-only">{open[0] ? "Due next" : latestFeedback ? "Feedback is ready" : overdue ? "Deadline passed" : "Assignments"}</span>
        {lead ? <>
          <NeedsYou items={needs.shown} fmt={fmt} courses={plans.map(p=>p.course)} lead={leadWork && <Unfold summary="Assignment details">
            {/* Bible row 293: unfold in place for the full due or return time and the section. */}
            <UnfoldFacts rows={[
              leadWork.result_published_at ? { label: "Returned", value: <time dateTime={leadWork.result_published_at.toISOString()}>{fmt.dateTime(leadWork.result_published_at)}</time> }
                : { label: "Due", value: <time dateTime={leadWork.deadline.toISOString()}>{fmt.weekday(leadWork.deadline)}, {fmt.time(leadWork.deadline)}</time> },
              { label: "Section", value: leadWork.section },
            ]} />
          </Unfold>} />
          {needs.more > 0 && <Link className={styles.secondary} href={`/academics?${query}#needs-you`}>and {needs.more} more <span aria-hidden="true">→</span></Link>}
        </> : coursework ? <>
          <strong>Nothing needs you right now</strong>
          <p>{open[0] ? "Next work due" : "Latest feedback"}: <Link className={styles.record} href={`/assignments/${coursework.id}?${query}`}>{coursework.title}</Link></p>
          <p className={styles.deadline}>{coursework.course} · {open[0] ? "due" : "returned"} <time dateTime={(open[0]?.deadline ?? latestFeedback.publishedAt).toISOString()}>{fmt.dayMonth(open[0]?.deadline ?? latestFeedback.publishedAt)}</time></p>
        </> : assignments.length ? <><strong>You’re caught up</strong><p>No assignments awaiting submission.</p><a className={styles.secondary} href="#student-courses">See my courses</a></>
          : <><strong>No assignments yet</strong><p>When a teacher posts one, it appears here with its due date.</p><a className={styles.secondary} href="#student-courses">See my courses</a></>}
        {overdue > 0 && <Link className={styles.missed} href={`/assignments?${query}#todo-overdue`}>
          <Icon name="notice" /> Review {overdue} missed {overdue === 1 ? "assignment" : "assignments"} <Icon name="arrow" />
        </Link>}
        <Provenance source="your college records" word="as of" time={readAt} />
      </section>
    <div className={`stat-tiles ${styles.attendanceTiles}`} role="group" aria-label="Attendance this semester">
      <Link className="stat-tile" href={`/timetable?${query}#attendance`}><Icon name="calendar" /><strong data-kind={recorded ? undefined : "word"}>{recorded ? `${attendancePercentage(present,recorded)}%` : "None yet"}</strong><span>Attendance this semester</span></Link>
      {/* No false green: until a class is marked there is nothing to be on track with. */}
      {recorded ? <Link className="stat-tile" data-tone={below ? "warning" : "success"} href={`/timetable?${query}#attendance`}><Icon name={below ? "notice" : "check"} /><strong>{below}</strong><span>{below === 1 ? "Subject" : "Subjects"} below the minimum</span></Link>
        : <Link className="stat-tile" href={`/timetable?${query}#attendance`}><Icon name="clock" /><strong data-kind="word">Not started</strong><span>Attendance begins when your teachers mark a class</span></Link>}
      {recorded > 0 && <Provenance source={`${recorded} classes your teachers marked`} word="as of" time={readAt} />}
    </div>
    <div className={styles.timeline} data-focus-secondary><ClassTimeline current={current} timezone={timezone} hasNext={next.length > 0} /></div>
      <nav className={`stat-tiles ${styles.summary}`} aria-label="Academic summary" data-focus-secondary>
        <h2 className={styles.tilesTitle}>At a glance</h2>
        <a className="stat-tile" href="#student-assignments"><Icon name="book" /><strong>{open.length}</strong><span>Assignments to do</span></a>
        <a className="stat-tile" data-tone={published.length ? "success" : undefined} href={latestFeedback ? `/assignments/${latestFeedback.id}?${query}` : "#student-assignments"}><Icon name="check" /><strong>{published.length}</strong><span>Marked and returned</span></a>
        <Link className="stat-tile" href={`/opportunities?${query}`}><Icon name="spark" /><strong>{opportunityCount}</strong><span>Events and opportunities</span></Link>
      </nav>
    </div>

    {recorded > 0 && <div data-focus-secondary><Fold title="Attendance charts" hint="Day by day, by subject and week by week" open={all}>
      <AttendanceCharts current={current} timezone={timezone} heading="Your attendance at a glance" /></Fold></div>}

    <Fold title="Assignments, subjects, notices and materials" hint="Everything else about your semester" open={all}>
    <div className={styles.content}>
      <div className={styles.column}>
        <section id="student-assignments" tabIndex={-1} className={styles.panel} aria-labelledby="student-actions-title">
          <div className={styles.sectionHead}>
            <h2 id="student-actions-title"><Icon name="check" />My assignments</h2>
            <p>{open.length ? `${open.length} open, ordered by deadline.` : "Open assignments are ordered by deadline."}{overdue > 0 && <strong className={styles.overdue}> {overdue} overdue.</strong>}</p>
            <Link className={styles.secondary} href={`/assignments?${query}`}>Open To-do <span aria-hidden="true">→</span></Link>
          </div>
          {assignments.length ? <>
            {open.length ? assignmentList(open) : <p className="empty-state">No assignments awaiting submission.</p>}
            {history.length>0 && <details className={styles.history}><summary>Submitted and past assignments ({history.length})</summary>{assignmentList(history)}<Link href={`/history?${query}`}>Full assessment history</Link></details>}
          </> : <p className="empty-state">No assignments have been published for your courses yet.</p>}
        </section>

        <section className={styles.panel} aria-labelledby="student-materials-title">
          <div className={styles.sectionHead}><h2 id="student-materials-title"><Icon name="library" />Study materials</h2>
            <p>Notes, slides and question papers your teachers shared.</p></div>
          {materials.length ? <ul className={styles.list}>{materials.map(item => <li key={item.id}><div>
            <a className={styles.record} href={`/resources/${item.id}?${query}`} download>{item.title}</a>
            <p>{item.subject} · {fileKind(item.mime, item.filename)} · {fmt.dayMonth(item.uploaded_at)}</p>
          </div></li>)}</ul> : <p className="empty-state">Nothing shared yet. Files your teachers share for your subjects appear here.</p>}
          <Link className={styles.secondary} href={`/materials?${query}`}>All study materials <span aria-hidden="true">→</span></Link>
        </section>

        <section id="student-courses" tabIndex={-1} className={styles.panel} aria-labelledby="student-courses-title">
          <div className={styles.sectionHead}><h2 id="student-courses-title"><Icon name="book" />My courses</h2></div>
          {courses.length ? <ul className={styles.list}>{courses.map(course=>{ const p = progress.get(course.id); return <li key={course.id}><div>
            <Link className={styles.record} href={`/courses/${course.id}?${query}`}>{course.label}</Link>
            {p && <CourseMicro held={p.held} marked={p.marked} scheduled={p.scheduled} next={nextLabel(next.find(n => n.offering_id === course.id)?.start ?? null)} />}
          </div></li>; })}</ul> : <p className="empty-state">You don’t have any active course enrollments.</p>}
          {courses.length > 0 && <Link className={styles.secondary} href={`/academics?${query}`}>Attendance, marks and exams by subject <span aria-hidden="true">→</span></Link>}
        </section>
      </div>

      <div className={styles.column} data-focus-secondary>
        {ptms.length>0&&<section className={styles.panel} aria-labelledby="student-ptm-title">
          <div className={styles.sectionHead}><h2 id="student-ptm-title"><Icon name="calendar" />Parent–teacher meeting</h2>
            <p>Please let your parents know.</p></div>
          <ul className={styles.list}>{ptms.map(m=><li key={m.id}><div>
            <Link className={styles.record} href={`/mentoring/ptm?${query}`}>{m.cancelled ? "Cancelled: " : m.changed ? "Time changed: " : ""}{fmt.dayMonth(m.starts_at)} · {m.place}</Link>
            <p>{m.section} · {m.agenda}</p>
          </div></li>)}</ul>
        </section>}
        <section className={styles.panel} aria-labelledby="student-notices-title">
          <div className={styles.sectionHead}><h2 id="student-notices-title"><Icon name="notice" />Campus notices</h2></div>
          {updates.length ? <ul className={styles.list}>{updates.map(notice=><li key={notice.id}>
            <div>
              <Link className={styles.record} href={`/notices?${query}&filter=published#notice-${notice.id}`}>{notice.title}</Link>
              <p>{notice.audience}</p>
            </div>
          </li>)}</ul> : <p className="empty-state">No notices yet. When your teachers or the college post one, it appears here.</p>}
          {updates[0]?.published_at && <Provenance source="published notices" time={fmt.dayMonth(updates[0].published_at)} />}
          <Link className={styles.secondary} href={`/notices?${query}`}>View all campus notices <span aria-hidden="true">→</span></Link>
        </section>
        <section className={styles.panel} aria-labelledby="student-attendance-title">
          <div className={styles.sectionHead}>
            <h2 id="student-attendance-title"><Icon name="calendar" />Attendance</h2>
            <p>Present marks divided by classes with a recorded mark, against the college minimum unless a subject has its own target. Official eligibility follows institutional policy.</p>
          </div>
          <StudentAttendance current={current} />
          <Link className={styles.secondary} href={`/timetable?${query}#attendance`}>Attendance details and what-if <span aria-hidden="true">→</span></Link>
        </section>
        <section className={`${styles.panel} ${styles.aura}`} aria-labelledby="student-aura-title">
          <div className={styles.sectionHead}>
            <h2 id="student-aura-title"><Icon name="spark" />AURA assistant</h2>
            <p>Ask about your timetable, attendance or published feedback. Answers use your college records.</p>
          </div>
          <div className={styles.auraInset}><QuickLookup current={current} /></div>
          <Link className={styles.secondary} href={`/aura?${query}`}>Open AURA activity <span aria-hidden="true">→</span></Link>
        </section>
        <Inbox items={inbox} current={current} query={query} title="For you" timezone={timezone} className={styles.panel} />

        <nav aria-label="Campus services" className={styles.quick}>
          <Link href={`/requests?${query}`}><Icon name="service" />Ask for a bonafide certificate <span aria-hidden="true">→</span></Link>
        </nav>
      </div>
    </div>
    </Fold>
  </StudentHomeFocus>;
}
