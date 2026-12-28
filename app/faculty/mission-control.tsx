import { Fold } from "../overview/fold";
import { clockTime } from "../../lib/time-format";
import { notifications } from "../../lib/automation";
import { Inbox } from "../experience/inbox";
import { facultyAttendanceWork, timetable } from "../../lib/academic-day";
import { weeklyTimetablePublished } from "../../lib/timetable-grid";
import { StatusBreakdown } from "../experience/status-breakdown";
import { QuickLookup } from "../aura/quick-lookup";
import { ClassTimeline } from "../experience/class-timeline";
import Link from "next/link";
import { CourseMicro, WorkloadBars } from "../experience/design-charts";
import { busyWeek, subjectProgress } from "../../lib/visual-insights";
import { assignmentProgress, evaluationTotals } from "../../lib/faculty";
import { facultyWorkload } from "../../lib/department";
import { rollSheetHref } from "../../lib/roll-entry";
import { offerings } from "../../lib/assignments";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { ActionForm } from "../forms";
import { workflow } from "../actions/workflow";
import { recordHeldClassAction } from "../actions/onboarding";
import { assignmentStatus, formatDate, href, plural } from "./format";
import { ProgressLine } from "./progress-line";
import { Icon } from "../experience/workspace-icon";
import styles from "./mission-control.module.css";
import { TeacherAttendance } from "../attendance/teacher-attendance";
import { AttendanceCharts } from "../attendance/attendance-charts";
import { documentAccept, documentHint } from "../../lib/files";
import { ReportPreviewTable } from "../experience/teaching-charts";
import { teachingReportPreview } from "../../lib/teaching-visuals";
import { Provenance } from "../experience/ui-kit";

// Faculty home. Every count below is read from PostgreSQL for the caller's current teaching roster.
export async function MissionControl({ current, timezone, all }: { current: Scope; timezone: string; all: boolean }) {
  // Each section has its own query so a row limit in one cannot hide work in another.
  const day = new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeZone:timezone});
  const [totals, active, unpublished, upcoming, courses, attendanceWork, inbox, load, today, scheduled] = await Promise.all([
    evaluationTotals(current),
    assignmentProgress(current, { view: "active", limit: 100 }),
    assignmentProgress(current, { view: "unpublished", limit: 20 }),
    assignmentProgress(current, { view: "open", limit: 5 }),
    offerings(current),
    facultyAttendanceWork(current,day.format(new Date())),
    notifications(current),
    facultyWorkload(current),
    timetable(current, day.format(new Date()), 1),
    weeklyTimetablePublished(current.institution),
  ]);
  const [busy, report] = await Promise.all([busyWeek(current), courses.length ? teachingReportPreview(current) : null]);
  const weekday = new Intl.DateTimeFormat("en-IN", { timeZone: timezone, weekday: "short", day: "numeric" });
  const weekLoad = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${day.format(new Date())}T12:00:00Z`) + i * 86_400_000)).map(d => {
    const iso = d.toISOString().slice(0, 10), hours = busy.filter(c => c.day === iso);
    return { key: iso, name: weekday.format(d), parts: [
      { label: "Class hours", value: hours.filter(c => c.busy === "class").length, family: "sky" as const },
      { label: "Meeting hours", value: hours.filter(c => c.busy === "meeting").length, family: "lavender" as const }] };
  });
  const query = workspaceQuery(current);
  // Row 377: each card says where its figures come from; they are read live for this page, so "as of" is this moment.
  const readAt = clockTime(new Date(), timezone);
  // Default times for a class just held: the hour ending at the last 5-minute mark, in the college's time zone.
  const rightNow = new Date();
  const now = new Date(rightNow.getTime() - rightNow.getTime() % 300_000);
  const clock = (minutes: number) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone })
    .format(new Date(now.getTime() + minutes * 60_000));
  const waiting = attendanceWork.filter(item=>item.state==="published");
  const progress = new Map((await subjectProgress(current)).map(p => [p.offering, p]));
  const teaching = courses.filter(c => !c.retired && c.phase === "current");
  // Count subjects and classes, not offerings (10 Dec): ten subjects across four classes is "10 subjects in 4 classes", not 40.
  const subjectCount = new Set(teaching.map(c => c.course)).size, classCount = new Set(teaching.map(c => c.section)).size;
  // The "class you held" form opens by itself only when nothing is queued and nothing is on today's published timetable.
  const nothingScheduled = waiting.length === 0 && !today.some(session => session.state !== "cancelled");  // retired subjects keep their records but take no new attendance

  return <div className={styles.workspace}>
    <div className={styles.lead}>
      <section className={`panel nx-slab ${styles.hero}`} aria-labelledby="faculty-priority">
        <p className={styles.eyebrow}>Start here</p>
        <h2 id="faculty-priority">What to do today</h2>
        <p className="meta">{totals.pending > 0 ? `${plural(totals.pending, "submission")} to check.` :
          totals.awaiting > 0 ? `${plural(totals.awaiting, "feedback draft")} written but not yet sent to students.` :
          courses.length ? "Nothing to check right now. Take attendance for a class, or give your class an assignment." :
          "You are set up as a teacher here. Your subjects appear here once your head of department or the college office gives them to you."}</p>
        {load && <p className="meta" aria-label="Your workload">Your week · {plural(subjectCount, "subject")} in {plural(classCount, "class", "classes")} · {plural(load.upcoming, "class", "classes")} coming up · {load.unrecorded} still need attendance · {plural(load.mentees, "mentee")}</p>}
        <div className={styles.actions}>
          {/* One main button (8 Dec): attendance is the job a teacher opens the app for. */}
          {teaching.length>0 && <a className="button" href="#attendance-workbench">Take attendance</a>}
          {totals.pending > 0 || totals.awaiting > 0
          ? <Link className={courses.length ? "button secondary" : "button"} href={href("/grading", query, { status: totals.pending > 0 ? "pending" : "awaiting" })}>
            {totals.pending > 0 ? `Check ${plural(totals.pending, "submission")}` : "Send feedback"}</Link>
          : null}
          <Link className={courses.length || totals.pending || totals.awaiting ? "button secondary" : "button"}
            href={href("/timetable", query, { view: "day" })}>Today’s timetable</Link>
          {courses.length>0 && <a className="button secondary" href="#create-assignment">Give an assignment</a>}
          {courses.length>0 && <a className="button secondary" href={`/records/export?${query}`} download>Download teaching report</a>}
        </div>
        <Provenance className={styles.slabSource} source="your submissions, grades, classes and timetable" word="as of" time={readAt} />
      </section>
      <div className={styles.timeline}><ClassTimeline current={current} timezone={timezone} /></div>
    </div>
    <nav className="stat-tiles" aria-label="Teaching overview">
      <Link className="stat-tile" data-tone={totals.pending ? "warning" : "success"} href={href("/grading", query, { status: "pending" })}><Icon name="check" /><strong>{totals.pending}</strong><span>Pending evaluations · to check</span></Link>
      <Link className="stat-tile" href={href("/grading", query, { status: "awaiting" })}><Icon name="book" /><strong>{totals.awaiting}</strong><span>Private feedback drafts · not sent yet</span></Link>
      <a className="stat-tile" data-tone={waiting.length ? "warning" : scheduled ? "success" : undefined} href="#attendance-workbench"><Icon name="calendar" /><strong>{waiting.length}</strong><span>Classes needing attendance</span></a>
      <a className="stat-tile" href="#my-courses"><Icon name="people" /><strong>{subjectCount}</strong><span>{subjectCount === 1 ? "Subject" : "Subjects"} you teach in {plural(classCount, "class", "classes")}</span></a>
    </nav>
    <Fold title="Take attendance" hint="Classes that still need attendance, and one you held that is not listed" open={all}>
    <section className={`panel ${styles.attendanceWork}`} id="attendance-workbench" tabIndex={-1} aria-labelledby="attendance-work-title">
      <div><p className="app-kicker">Attendance</p><h2 id="attendance-work-title">Take attendance</h2>
        <p className="meta">Classes that have started, today or in the last 7 days, that still need attendance. Tap Open roll sheet, tap who is absent, then save.</p></div>
      <StatusBreakdown label="Class attendance records" segments={[
        {label:"To record",count:waiting.length,tone:"attention"},
        {label:"Recorded",count:attendanceWork.length-waiting.length,tone:"primary"},
      ]} />
      <Provenance source="your published timetable and the attendance you recorded" word="as of" time={readAt} />
      {waiting.length ? <ul className={styles.attendanceList}>{waiting.map(item=><li key={item.id}>
        <div><h3>{item.course} · {item.section}</h3><p className="meta">{formatDate(item.start,timezone)} · {item.room}</p></div>
        <a href={rollSheetHref(current, item.id)}
          aria-label={`Open roll sheet for ${item.course}, ${item.section}, ${formatDate(item.start,timezone)}`}>Open roll sheet</a>
      </li>)}</ul> : <p className="empty-state">All done. No class is waiting for attendance. Taught a class that is not listed? Use the form just below.</p>}
      {teaching.length > 0 && <details className={styles.heldClass} open={nothingScheduled}>
        <summary>Class not listed? Record attendance for a class you held</summary>
        <ActionForm action={recordHeldClassAction} context={current} label="Open roll sheet">
          <label>Subject<select name="offering" required defaultValue={teaching.length === 1 ? teaching[0].id : ""}>
            <option value="" disabled>Choose the subject you taught</option>{teaching.map(c => <option key={c.id} value={c.id}>{c.course} · {c.section}</option>)}</select></label>
          <label>Date<input type="date" name="date" required defaultValue={day.format(new Date())} max={day.format(new Date())} /></label>
          <label>Started at<input type="time" name="start" required defaultValue={clock(-60)} /></label>
          <label>Ended at<input type="time" name="end" required defaultValue={clock(0)} /></label>
        </ActionForm>
      </details>}
    </section>
    </Fold>
    <Fold title="How your classes attend" hint="Charts, and students who are short" open={all}>
    <AttendanceCharts current={current} timezone={timezone} heading="Your classes' attendance at a glance" />
    <TeacherAttendance current={current} timezone={timezone} />
    </Fold>
    <Fold title="Work to check, and your assignments" hint="What to mark, what is not sent yet, and next deadlines" open={all}>
      <section className={`panel ${styles.priority}`} aria-labelledby="next-work">
        <p className={styles.eyebrow}>Evaluation and publishing</p>
        <h2 id="next-work" tabIndex={-1}>What needs your attention</h2>
        {!courses.length ? <div className="empty-state stack" role="note"><p><strong>No subjects assigned to you yet.</strong></p>
          <p>Your head of department or the college office assigns each teacher to the subjects they teach, on the Class subjects page. Once they do, your
            classes, attendance and assignments appear here. If it has been more than a day, ask your head of department.</p></div> :
          <ul className="work-list">
            <li>
              <p className="work-count">{totals.pending ? <Link href={href("/grading", query, { status: "pending" })}>{plural(totals.pending, "submission")} awaiting evaluation</Link> : "No submissions are awaiting evaluation"}</p>
              {totals.oldest_pending && <p className="meta">Oldest submitted {formatDate(totals.oldest_pending, timezone)}</p>}
            </li>
            <li>
              <p className="work-count">{totals.awaiting ? <Link href={href("/grading", query, { status: "awaiting" })}>{plural(totals.awaiting, "feedback draft")} awaiting publication</Link> : "No feedback drafts are awaiting publication"}</p>
              {totals.awaiting > 0 && <p className="meta">Students see marks and feedback only after you publish them.</p>}
            </li>
            <li>
              <p className="work-count">{unpublished.total ? `${plural(unpublished.total, "assignment")} not published` : "Every assignment is published"}</p>
              {unpublished.total > 0 && <ul className="items">{unpublished.rows.map(row => {
                const status = assignmentStatus(row);
                return <li key={row.id}>
                  <div className="row"><Link href={href(`/assignments/${row.id}`, query)}>{row.title}</Link><span className={status.tone === "attention" ? "tag tag-attention" : "tag"}>{status.label}</span></div>
                  <p className="meta">{row.course} · {row.section} · Due {formatDate(row.deadline, row.timezone)}</p>
                  <p className="meta">{status.detail}</p>
                </li>;
              })}</ul>}
              {unpublished.truncated && <p className="meta">Showing the {unpublished.rows.length} earliest deadlines. Open a course to see the rest.</p>}
            </li>
          </ul>}
        {courses.length > 0 && <Provenance source="your students' submissions and your feedback drafts" word="as of" time={readAt} />}
      </section>

      {courses.length > 0 && <section className="panel" aria-labelledby="assignment-progress">
        <div className="row spread"><h2 id="assignment-progress">Assignment progress</h2><Link href={href("/grading", query, { status: "all" })}>All submissions</Link></div>
        <p className="meta">Assignments that are unpublished, still open, or have unfinished evaluation. Closed assignments with every result published are listed on each course page.</p>
        {active.rows.length ? <ul className="items">{active.rows.map(row => {
          const status = assignmentStatus(row);
          return <li key={row.id}>
            <div className="row"><Link href={href(`/assignments/${row.id}`, query)}>{row.title}</Link><span className={status.tone === "attention" ? "tag tag-attention" : "tag"}>{status.label}</span></div>
            <p className="meta">{row.course} · {row.section} · Due {formatDate(row.deadline, row.timezone)}</p>
            {row.published_at && <ProgressLine row={row} query={query} />}
          </li>;
        })}</ul> : <p className="empty-state">No assignments need attention. Create one below or open a course.</p>}
        {active.truncated && <p className="meta">Showing the first {active.rows.length} assignments. Open a course to see the rest.</p>}
        <Provenance source="your assignments and their submissions" word="as of" time={readAt} />
      </section>}

      {upcoming.rows.length > 0 && <section className="panel" aria-labelledby="upcoming">
        <h2 id="upcoming">Next deadlines</h2>
        <ul className="items">{upcoming.rows.map(row => <li key={row.id}>
          <div className="row"><Link href={href(`/assignments/${row.id}`, query)}>{row.title}</Link></div>
          <p className="meta">{formatDate(row.deadline, row.timezone)} · {row.course} · {row.section} · {row.submitted_enrolled} of {row.enrolled} enrolled submitted</p>
        </li>)}</ul>
      </section>}
      <section className="panel" aria-labelledby="create-assignment">
        <h2 id="create-assignment" tabIndex={-1}>Create assignment</h2>
        {courses.length ? <ActionForm action={workflow} context={current} operation="create" once label="Create draft">
          <label>Subject and class<select name="offering" required>{teaching.map(course => <option key={course.id} value={course.id}>{course.label}</option>)}</select></label>
          <label>Title<input name="title" required maxLength={160} /></label>
          <label>Instructions<textarea name="description" required maxLength={10000} /></label>
          <label>Deadline ({timezone})<input name="deadline" type="datetime-local" required /></label>
          <label>Maximum marks<input name="marks" type="number" min={1} max={10000} required /></label>
          <label>Rubric (optional)<textarea name="rubric" maxLength={8000} /></label>
          <label>Attachment (optional: {documentHint})<input name="file" type="file" accept={documentAccept} /></label>
        </ActionForm> : <p className="empty-state">No courses are currently assigned to you.</p>}
      </section>
    </Fold>
    <Fold title="Your subjects and your week" hint="Each subject you teach, the next 7 days, and your report" open={all}>
    {courses.length > 0 && <section className="panel" aria-label="Your week ahead"><WorkloadBars rows={weekLoad} title="Your next 7 days: hours of classes and meetings" /></section>}
    <Inbox items={inbox} current={current} query={query} title="Prepared for you" timezone={timezone} className="panel" />
      <section className={`panel ${styles.aura}`} aria-labelledby="faculty-aura">
        <h2 id="faculty-aura">AURA assistant</h2>
        <p className="meta">Ask about your classes or the work you still have to check.</p>
        <QuickLookup current={current} />
      </section>
      <section className="panel" aria-labelledby="my-courses">
        <h2 id="my-courses" tabIndex={-1}>My courses</h2>
        {courses.length ? <ul className="items">{courses.map(course => {
          const work = totals.byOffering.get(course.id);
          return <li key={course.id}>
            <Link href={href(`/courses/${course.id}`, query)}>{course.label}</Link>
            {progress.get(course.id) && (p => <CourseMicro held={p.held} marked={p.marked} scheduled={p.scheduled}
              next={p.next ? new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: timezone }).format(p.next) : undefined} />)(progress.get(course.id)!)}
            {work && (work.pending > 0 || work.awaiting > 0) && <p className="meta">
              <Link href={href("/grading", query, { status: work.pending ? "pending" : "awaiting", offering: course.id })}>
                {[work.pending && `${work.pending} awaiting evaluation`, work.awaiting && `${work.awaiting} awaiting publication`].filter(Boolean).join(" · ")}
              </Link></p>}
          </li>;
        })}</ul> : <p className="empty-state">No subjects are assigned to you yet. Your HOD or the college office adds you on Class subjects.</p>}
      </section>
      {report && report.rows.length > 0 && <section className="panel stack" aria-labelledby="report-preview">
        {/* Bible p17 report preview: the first rows of the teaching report CSV, before downloading it. */}
        <h2 id="report-preview">Teaching report preview</h2>
        <ReportPreviewTable preview={report} download={`/records/export?${query}`} />
      </section>}
    </Fold>
  </div>;
}
