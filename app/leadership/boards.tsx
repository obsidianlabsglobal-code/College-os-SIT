import { DepartmentTree, Meter, RequestAgeing, WorkloadBars } from "../experience/design-charts";
import { departmentTree } from "../../lib/visual-insights";
import { attendanceExceptions } from "../../lib/attendance-exceptions";
import { attendancePercentage } from "../../lib/attendance-math";
import Link from "next/link";
import { sectionCompliance, departmentComparison, departmentEvaluation, departmentFaculty, departmentSections, escalatedRequests } from "../../lib/department";
import { adminRequestSummary, campusOperations, departmentSummary, institutionSummary, latestDigest, operationsReport, qualityIndicators, requestAgeing, resourcePlanning, type Digest } from "../../lib/reporting";
import { notifications } from "../../lib/automation";
import { coursePlan, departmentDelivery } from "../../lib/course-delivery";
import { allocationOptions, allocationProposals, departmentSchemes } from "../../lib/allocation";
import { cases } from "../../lib/cases";
import { departmentClubs } from "../../lib/club-departments";
import { planningAction } from "../actions/planning";
import { ActionForm } from "../forms";
import { courseAction } from "../actions/courses";
import { workspaceQuery, workspaces, type Scope } from "../../lib/scope";
import { ColumnPicker, Provenance } from "../experience/ui-kit";
import { SegmentedBar } from "../experience/segmented-bar";
import { Inbox } from "../experience/inbox";
import { plural } from "../faculty/format";
import styles from "./boards.module.css";
import { NeedsYou } from "./needs-you";
import { Fold } from "../overview/fold";
import { weeklyTimetablePublished } from "../../lib/timetable-grid";
import { pendingNameCorrections } from "../../lib/student-records";
import type { ReactNode } from "react";
import { alertsRightAway } from "../../lib/automation";
import { cohortIndicators, indicatorDirection } from "../../lib/indicators";
import { localeDateFormat } from "../../lib/locale-format";

/** Row 377: the clock time these figures were read, in the college's time zone ("as of" on each card's provenance line). */
const readTime = (timezone: string) => localeDateFormat({ hour: "numeric", minute: "2-digit", timeZone: timezone }).format(new Date());

const rate = (part: number, whole: number) => whole ? `${attendancePercentage(part, whole)}%` : "—";
const statusLabel: Record<string, string> = { submitted: "Awaiting review", in_progress: "In review", resolved: "Resolved", declined: "Declined" };

/** AD-024: the latest weekly digest written by the worker. */
function WeeklyDigest({ digest, timezone }: { digest: Digest | null; timezone: string }) {
  return <section className="panel" data-art="lattice" aria-labelledby="digest-title">
    <h2 id="digest-title">Weekly operations digest</h2>
    {digest ? <>
      <p className="meta">Week starting {digest.period_start} · prepared automatically {localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(digest.generated_at)}</p>
      <dl className="metrics" aria-label="Weekly digest">
        <div><dt>Requests received</dt><dd>{digest.metrics.submitted}</dd></div>
        <div><dt>Resolved · declined</dt><dd>{digest.metrics.resolved} · {digest.metrics.declined}</dd></div>
        <div><dt>Open at week end</dt><dd>{digest.metrics.open_at_end}</dd></div>
        <div><dt>Median resolution</dt><dd>{digest.metrics.median_resolution_hours === null ? "—" : `${digest.metrics.median_resolution_hours} h`}</dd></div>
        <div><dt>Attendance · result corrections</dt><dd>{digest.metrics.attendance_corrections} · {digest.metrics.result_corrections}</dd></div>
      </dl>
    </> : <p>The first digest is prepared after 08:00 local time on Monday by the automation worker.</p>}
  </section>;
}

/** HOD board: what needs department attention first, then who carries which work, then each section's record. */
export async function HodBoard({ current, attendance, all }: { current: Scope; attendance?: ReactNode; all: boolean }) {
  const [summary, faculty, sections, delivery] = await Promise.all([departmentSummary(current), departmentFaculty(current), departmentSections(current),
    departmentDelivery(current)]);
  const [proposals, allocation, schemes, compliance, clubs, { pending, awaiting }] = await Promise.all([allocationProposals(current), allocationOptions(current),
    departmentSchemes(current), sectionCompliance(current), departmentClubs(current), departmentEvaluation(current)]);
  const exceptions = (await attendanceExceptions(current)).filter(row => row.state === "requested").length;
  const awaitingPlans = await Promise.all(delivery.filter(row => row.plan === "submitted").map(async row => ({ row, plan: await coursePlan(current, row.offering) })));
  const unrecorded = faculty.reduce((n, row) => n + row.unrecorded, 0);
  const below = sections.filter(row => row.target !== null && row.marked > 0 && 100 * row.present / row.marked < row.target);
  const timezone = (await workspaces(current.account)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "Asia/Kolkata";
  const asOf = readTime(timezone);
  // One entry per class (a section in one term) holding its subjects, those with recorded classes first; the names are listed once per class.
  const classes = [...[...sections].sort((a, b) => Number(b.classes > 0) - Number(a.classes > 0)).reduce((map, row) => {
    const key = `${row.section} · ${row.term}`; return map.set(key, [...(map.get(key) ?? []), row]); }, new Map<string, typeof sections>())].sort((a, b) => a[0].localeCompare(b[0]));
  return <div className={styles.board}>
    <NeedsYou current={current} />
    <section className={`panel nx-slab ${styles.hero}`} aria-labelledby="hod-focus">
      <p className={styles.eyebrow}>Department focus</p>
      <h2 id="hod-focus">{pending + awaiting + unrecorded + below.length === 0 ? (await weeklyTimetablePublished(current.institution)
          ? "Department records are up to date" : "Publish the weekly timetable to track missed attendance")
        : [pending && `${pending} awaiting evaluation`, awaiting && `${plural(awaiting, "feedback draft")} unpublished`,
          unrecorded && `${plural(unrecorded, "class", "classes")} without attendance`, below.length && `${plural(below.length, "section")} below target`].filter(Boolean).join(" · ")}</h2>
      <p className="meta">Counts come from submissions, grades, classes and attendance records in your assigned departments. Attendance uses each class’s latest correction.</p>
      <dl className={styles.kpis}>
        <div><dt>Faculty teaching</dt><dd>{faculty.length}</dd></div>
        <div><dt>Classes</dt><dd>{new Set(sections.map(row => row.section)).size}</dd></div>
        <div><dt>Subjects</dt><dd>{new Set(sections.map(row => row.course)).size}</dd></div>
        <div><dt>Awaiting evaluation</dt><dd>{pending}</dd></div>
        <div><dt>Classes without attendance (7 days)</dt><dd>{unrecorded}</dd></div>
      </dl>
      <p><Link href={`/attendance-exceptions?${workspaceQuery(current)}`}>{exceptions ? `${plural(exceptions, "attendance exception")} to decide` : "Attendance exceptions"}</Link></p>
      <Provenance className={styles.slabSource} source="your departments' submissions, grades, classes and attendance" word="as of" time={asOf} />
    </section>
    <Fold title="Attendance" hint="Day by day, by class and subject, and who is short" open={all}>
      {attendance}
    </Fold>
    <Fold title="Classes and class lists" hint="Every class with its subjects, teachers and students" open={all}>
    <section className="panel" aria-label="Departments and classes"><DepartmentTree title="Departments and classes" rows={await departmentTree(current)} /></section>
      <section className="panel" aria-labelledby="sections-title">
        <h2 id="sections-title">Sections and attendance</h2>
        <p className="meta">Verified attendance from recorded classes. Planning targets are shown as recorded; they are not eligibility decisions.</p>
        {classes.length ? <div className="stack">{classes.map(([name, rows]) => { const students = [...new Set(rows.flatMap(row => row.students))].sort((a, b) => a.localeCompare(b)); return <details key={name} className={styles.oneClass}>
          <summary><strong>{name}</strong> <span className="meta">{plural(rows.length, "subject")} · {plural(students.length, "student")}</span></summary>
          <ul className={styles.people}>{rows.map(row => <li key={row.offering} id={`section-${row.offering}`}>
            <div className={styles.head}><h3>{row.course}</h3>
              {row.target !== null && row.marked > 0 && 100 * row.present / row.marked < row.target && <span className="tag tag-attention">Below planning target</span>}</div>
            <p className="meta">{row.term} · {row.faculty.join(", ") || "No faculty assigned"} · {row.classes} recorded classes · {rate(row.present, row.marked)} present
              {row.target !== null && ` · target ${row.target}% (${row.target_source})`}</p>
            {(() => { const c = compliance.find(x => x.offering === row.offering); return c && <p className="meta">
              {c.below ? <strong>{c.below} of {c.measured}</strong> : `0 of ${c.measured}`} students below the {c.threshold}% minimum{c.scheme_rule && c.scheme ? ` for ${c.scheme}` : ""} in {c.policy} (version {c.version}), counted as student eligibility is</p>; })()}
            {row.marked > 0 && <SegmentedBar label={`${row.course} ${row.section} attendance`} total={row.marked} rest="absent"
              parts={[{ label: "present", value: row.present, tone: 1 }]} />}
            {row.students.length !== students.length && <p className="meta">{plural(row.students.length, "student")} of this class take this subject.</p>}
          </li>)}</ul>
          <details><summary>Class list</summary>{students.length ? <ul className={styles.roster}>{students.map(student => <li key={student}>{student}</li>)}</ul> : <p className="empty-state">No students yet.</p>}</details>
        </details>; })}</div> : <p className="empty-state">No classes in your departments yet.</p>}
        {sections.length > 0 && <Provenance source="recorded classes and each class's latest attendance" word="as of" time={asOf} />}
      </section>
    </Fold>
    <Fold title="Teachers and their work" hint="Classes, checking and mentoring for each teacher" open={all}>
      <section className="panel" aria-labelledby="faculty-title">
        <h2 id="faculty-title">Faculty responsibilities</h2>
        <p className="meta">Current teaching assignments. Evaluation counts cover published assignments; classes cover the next and last seven days.</p>
        {faculty.length > 0 && <WorkloadBars title="Workload by teacher" rows={faculty.map(row => ({ key: row.account, name: row.name, parts: [
          { label: "Classes next 7 days", value: row.upcoming, family: "sky" as const },
          { label: "Attendance not recorded", value: row.unrecorded, family: "apricot" as const },
          { label: "Awaiting evaluation", value: row.pending, family: "lavender" as const },
          { label: "Mentees", value: row.mentees, family: "rose" as const }] }))} />}
        {faculty.length ? <ul className={styles.people}>{faculty.map(row => <li key={row.account} id={`faculty-${row.account}`}>
          <h3>{row.name}</h3>
          <p className="meta">{row.offerings.join(" · ")}</p>
          <dl className={styles.chips}>
            <div data-attention={row.pending > 0 || undefined}><dt>Awaiting evaluation</dt><dd>{row.pending}</dd></div>
            <div><dt>Drafts unpublished</dt><dd>{row.awaiting}</dd></div>
            <div><dt>Classes next 7 days</dt><dd>{row.upcoming}</dd></div>
            <div data-attention={row.unrecorded > 0 || undefined}><dt>Attendance not recorded</dt><dd>{row.unrecorded}</dd></div>
            <div><dt>Mentees</dt><dd>{row.mentees}</dd></div>
          </dl>
        </li>)}</ul> : <p className="empty-state">No faculty currently teach in your departments.</p>}
        {faculty.length > 0 && <Provenance source="teaching assignments, the timetable, submissions and mentoring" word="as of" time={asOf} />}
      </section>
    </Fold>
    <Fold title="Course plans" hint="Plans to decide, and what has been taught" open={all}>
    <section className="panel" aria-labelledby="delivery-title">
      <h2 id="delivery-title">Course plans and delivery</h2>
      <p className="meta">Coverage counts approved plan topics with at least one logged class. Logged classes are recorded classes with a delivery record.</p>
      {awaitingPlans.map(({ row, plan }) => <details key={row.offering} id={`plan-${row.offering}`} open>
        <summary>{row.course} · {row.section} — plan awaiting your decision{row.submitted_by && ` (from ${row.submitted_by})`}</summary>
        <ol className="items">{plan?.items.map(item => <li key={item.id}>{item.topic}</li>)}</ol>
        <ActionForm action={courseAction} context={current} operation="plan-decide" label="Record plan decision">
          <input type="hidden" name="offering" value={row.offering} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="approve">Approve</option><option value="return">Return for changes</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>
      </details>)}
      {delivery.length > 0 && <p className="meta"><strong>{delivery.filter(row => row.plan !== "none").length} of {delivery.length}</strong> class subjects have a course plan
        {" · "}{delivery.filter(row => row.plan === "approved").length} approved{" · "}{delivery.reduce((n, row) => n + row.logged, 0)} of {delivery.reduce((n, row) => n + row.held, 0)} held classes logged.
        {delivery.some(row => row.plan === "none" && row.logged === 0) && " Class subjects with no plan and nothing logged are left out of the table below."}</p>}
      {delivery.some(row => row.plan !== "none" || row.logged > 0) ? <div className={`table-scroll ${styles.compare} ${styles.stacked}`} role="region" aria-label="Course delivery" tabIndex={0}><table>
        <thead><tr><th scope="col">Course</th><th scope="col">Plan</th><th scope="col">Topics covered</th><th scope="col">Classes logged</th></tr></thead>
        <tbody>{delivery.filter(row => row.plan !== "none" || row.logged > 0).map(row => <tr key={row.offering}><th scope="row">{row.course} · {row.section}</th>
          <td data-label="Plan">{{ none: "No plan", draft: "Draft", submitted: "Awaiting decision", approved: "Approved", returned: "Returned" }[row.plan]}</td>
          <td data-label="Topics covered">{row.plan === "approved" ? <>{`${row.covered} of ${row.topics}`}<Meter value={row.covered} max={row.topics} family="mint" label={`${row.covered} of ${row.topics} topics covered`} /></> : "—"}</td><td data-label="Classes logged">{row.logged} of {row.held}</td></tr>)}</tbody>
      </table></div> : <p className="empty-state">{delivery.length ? "No teacher has written a course plan or logged a class yet. Teachers do this on each subject's page." : "No subjects in your departments yet. Add them on Class subjects."}</p>}
    </section>
    </Fold>
    <Fold title="Subjects and who teaches them" hint="Put a teacher on a subject; subjects by scheme and term" open={all}>
    <div className={styles.columns}>
      <section className="panel" aria-labelledby="allocation-title">
        <h2 id="allocation-title">Teaching allocation</h2>
        <p>You can put teachers on each class&rsquo;s subjects yourself on Class subjects.</p>
        <p><Link className="button" href={`/subjects?${workspaceQuery(current)}`}>Open Class subjects</Link></p>
        <p className="meta">Or propose a teacher here and let the office decide; approval adds them to the subject.</p>
        {allocation && <ActionForm action={planningAction} context={current} operation="allocation-propose" label="Propose allocation">
          <label>Subject and class<select name="offering" required defaultValue=""><option value="" disabled>Choose</option>
            {allocation.offerings.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
          <label>Teacher<select name="faculty" required defaultValue=""><option value="" disabled>Choose</option>
            {allocation.faculty.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>}
        {proposals.length > 0 && <ul className={styles.people}>{proposals.map(p => <li key={p.id}>
          <div className={styles.head}><h3>{p.faculty} → {p.offering}</h3><span className={p.state === "proposed" ? "tag tag-attention" : "tag"}>
            {{ proposed: "Awaiting the office", approved: "Approved", rejected: "Rejected" }[p.state]}</span></div>
          <p className="meta">{p.reason}{p.decision_reason && ` · Office: ${p.decision_reason}`}</p>
        </li>)}</ul>}
      </section>
      <section className="panel" aria-labelledby="schemes-title">
        <h2 id="schemes-title">Subjects by scheme and term</h2>
        <p className="meta">Each subject taught in your departments, by scheme and term, with the classes that take it.</p>
        {schemes.length ? <ul className={styles.people}>{schemes.map(row => <li key={`${row.scheme}|${row.term}|${row.course}`}>
          <h3>{row.course}</h3><p className="meta">{row.scheme} · {row.term} · {row.sections.join(", ")}</p></li>)}</ul> : <p className="empty-state">No subjects added to any class yet. Add them on Class subjects.</p>}
      </section>
    </div>
    </Fold>
    <Fold title="Assignments and results" hint="Published work, submissions and results so far" open={all}>
    <section className="panel" data-art="lattice" aria-labelledby="activity-title">
      <h2 id="activity-title">Department activity</h2>
      <p className="meta">All recorded activity in your assigned departments. Turnaround measures the average time from submission to first publication.</p>
      {summary.length ? <div className={`table-scroll department-report ${styles.stacked}`} role="region" aria-label="Department reports" tabIndex={0}><table>
        <thead><tr><th scope="col">Department</th><th scope="col">Published assignments</th><th scope="col">Submissions</th><th scope="col">Published results</th><th scope="col">Average turnaround</th><th scope="col">Results progress</th></tr></thead>
        <tbody>{summary.map(row => <tr key={row.name}><th scope="row">{row.name}</th><td data-label="Published assignments">{row.assignments}</td><td data-label="Submissions">{row.submissions}</td><td data-label="Published results">{row.results}</td><td data-label="Average turnaround">{row.hours === null ? "—" : `${row.hours.toFixed(1)} h`}</td><td data-label="Results progress">{row.submissions > 0 ? <SegmentedBar label={`${row.name} published results`} total={row.submissions}
          rest="awaiting results" parts={[{ label: "published", value: row.results, tone: 1 }]} /> : "No submissions yet"}</td></tr>)}</tbody>
      </table></div> : <p className="empty-state">No departments are assigned to this workspace.</p>}
      {summary.length > 0 && <Provenance source="published assignments, submissions and results" word="as of" time={asOf} />}
    </section>
    {clubs.length > 0 && <section className="panel" aria-labelledby="department-clubs">
      <h2 id="department-clubs">Department clubs</h2>
      <p className="meta">Clubs the office has linked to your department. Members and upcoming published events only.</p>
      <ul className="items">{clubs.map(club => <li key={club.id}><strong>{club.name}</strong>
        <span className="meta"> · {club.department} · {club.state} · {club.members} active members · {club.upcoming} upcoming events
          {club.coordinator ? ` · coordinator ${club.coordinator}` : " · no coordinator named"}</span></li>)}</ul>
      <p><Link href={`/department-clubs?${workspaceQuery(current)}`}>Coordinate department clubs</Link></p>
    </section>}
    </Fold>
    <Fold title="More for your department" hint="Briefing, labs, sports and other pages" open={all}>
    <section className="panel" aria-labelledby="hod-tools">
      <h2 id="hod-tools">More for your department</h2>
      <p className={styles.tools}><Link href={`/aura/agents/department-briefing?${workspaceQuery(current)}`}>Ask for a department briefing</Link>
        <Link href={`/department/dependencies?${workspaceQuery(current)}`}>Waiting on other offices</Link>
        <Link href={`/facilities/labs?${workspaceQuery(current)}`}>Department laboratories</Link>
        <Link href={`/aura/agents?${workspaceQuery(current)}`}>AURA agents</Link><Link href={`/innovation?${workspaceQuery(current)}`}>Innovation lab</Link>
        <Link href={`/sports/department?${workspaceQuery(current)}`}>Department sports</Link></p>
    </section>
    </Fold>
  </div>;
}

/** Principal board: escalations and decisions first, then institution totals, then a like-for-like department comparison. */export async function PrincipalBoard({ current, timezone, attendance, all }: { current: Scope; timezone: string; attendance?: ReactNode; all: boolean }) {
  const [overview, departments, escalations, inbox, digest, cohorts, quality, estate, rooms] = await Promise.all([institutionSummary(current), departmentComparison(current),
    escalatedRequests(current), notifications(current), latestDigest(current), cohortIndicators(current), qualityIndicators(current),
    campusOperations(current), resourcePlanning(current)]);
  const [grievances, names] = await Promise.all([cases(current, "grievance").then(list => list.filter(g => g.escalated)), pendingNameCorrections(current)]), soon = await alertsRightAway(current.institution);
  const query = workspaceQuery(current);
  const open = escalations.filter(row => row.status === "submitted" || row.status === "in_progress");
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const asOf = readTime(timezone);
  return <div className={styles.board}>
    {names.length > 0 && <section className="panel row spread" aria-label="Name corrections waiting">
      <p><strong>{names.length} student name {names.length === 1 ? "correction is" : "corrections are"} waiting for your decision.</strong></p>
      <Link className="button" href={`/approvals/delegated?${query}#names-title`}>Review name corrections</Link>
    </section>}
    <section className={`panel nx-slab ${styles.hero}`} aria-labelledby="principal-focus">
      <p className={styles.eyebrow}>College at a glance</p>
      <h2 id="principal-focus">{open.length ? `${open.length} ${open.length === 1 ? "request has" : "requests have"} waited too long` : "Nothing had waited too long at the last check"}</h2>
      <p className="meta">A request lands here when the office has not looked at it for 48 hours. {soon ? "It shows here soon after that, once someone uses the app." : "The app checks once a day, so it can show up to a day late."} The office still decides it.</p>
      {overview.map(row => <dl className={styles.kpis} key={row.name}>
        <div><dt>Departments</dt><dd>{departments.length}</dd></div>
        <div><dt>Students enrolled</dt><dd>{departments.reduce((n, d) => n + d.students, 0)}</dd></div>
        <div><dt>Results published</dt><dd>{rate(row.results, row.submissions)}</dd></div>
        <div><dt>Waited too long</dt><dd>{open.length}</dd></div>
      </dl>)}
      <Provenance className={styles.slabSource} source="service requests, enrolments and published results" word="as of" time={asOf} />
    </section>
    <Fold title="Attendance" hint="The college and each department, and the minimum" open={all}>
      {attendance}
    </Fold>
    <Fold title="Requests that waited too long" hint="How long requests wait, and what was decided" open={all}>
    {await requestAgeing(current).then(data => data && <section className="panel" aria-label="Service request waiting times"><RequestAgeing title="Service requests: how long they have waited" data={data} /></section>)}

    <div className={styles.columns}>
      <Inbox items={inbox} current={current} query={query} title="Escalations" timezone={timezone} className="panel" />
      <section className="panel" aria-labelledby="decisions-title">
        <h2 id="decisions-title">Escalated requests and decisions</h2>
        {escalations.length ? <ul className={styles.people}>{escalations.map(row => <li key={row.id}>
          <div className={styles.head}><h3>{row.student}</h3><span className={row.status === "submitted" ? "tag tag-attention" : "tag"}>{statusLabel[row.status]}</span></div>
          <p className="meta">Submitted {when.format(row.created_at)} · escalated {when.format(row.escalated_at)}{row.handler && ` · handled by ${row.handler}`}</p>
          <p>{row.outcome ?? row.description}</p>
        </li>)}</ul> : <p className="empty-state">No requests have been escalated to you.</p>}
        {grievances.length > 0 && <><h3>Grievances open more than 7 days</h3><ul className={styles.people}>{grievances.map(g => <li key={g.id}>
          <div className={styles.head}><h3>{g.title}</h3><span className="tag tag-attention">{g.state === "open" ? "Open" : "In progress"}</span></div>
          <p className="meta">Opened {when.format(g.created_at)} · {g.assignee ? `Owner ${g.assignee}` : "No owner yet"} · decision stays with the office</p></li>)}</ul></>}
        <p className={styles.tools}><Link href={`/automation?${query}`}>Automation Centre</Link><Link href={`/innovation?${query}`}>Innovation lab</Link></p>
      </section>
    </div>

    </Fold>
    <Fold title="Departments and classes" hint="The departments side by side, their classes, and a report to download" open={all}>
    <section className="panel" aria-labelledby="compare-title">
      <div className="row spread"><h2 id="compare-title">Departments compared</h2>
        <a href={`/records/export?${query}`} download>Download executive report (CSV)</a></div>
      <form method="get" action="/records/export" className="row" aria-label="Executive report for dates">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <label>From<input type="date" name="from" required /></label><label>To<input type="date" name="to" required /></label>
        <button className="button secondary">Download for these dates</button>
      </form>
      <p className="meta">Each measure uses the same definition in every department: active rosters, published assignments, submissions with a published result, and present marks in each class’s latest attendance record.</p>
      {/* Bible p7 (row 380): the widest staff table on this board takes the Columns menu, kept on this phone. */}
      {departments.length ? <><ColumnPicker storageKey="principal-department-comparison"
        columns={["Department", "Offerings", "Faculty", "Students", "Published assignments", "Results published", "Attendance"]}>
        <div className={`table-scroll ${styles.compare} ${styles.stacked}`} role="region" aria-label="Department comparison" tabIndex={0}><table>
        <thead><tr><th scope="col">Department</th><th scope="col">Offerings</th><th scope="col">Faculty</th><th scope="col">Students</th><th scope="col">Published assignments</th><th scope="col">Results published</th><th scope="col">Attendance</th></tr></thead>
        <tbody>{departments.map(row => <tr key={row.id}><th scope="row">{row.name}</th><td data-label="Offerings">{row.offerings}</td><td data-label="Faculty">{row.faculty}</td><td data-label="Students">{row.students}</td><td data-label="Published assignments">{row.assignments}</td>
          <td data-label="Results published">{rate(row.results, row.submissions)}</td><td data-label="Attendance">{rate(row.present, row.marked)}</td></tr>)}</tbody>
      </table></div></ColumnPicker>
        <Provenance source="active rosters, published assignments, results and attendance" word="as of" time={asOf} /></> : <p className="empty-state">No departments are configured.</p>}
    </section>
    <section className="panel" aria-label="Departments and classes"><DepartmentTree title="Departments and classes" rows={await departmentTree(current)} /></section>
    </Fold>
    <Fold title="Assignments, results and progress" hint="College activity, and each class against its targets" open={all}>
    <section className="panel">
      <h2>College activity</h2>
      <p className="meta">All recorded activity for this institution. Published results count each submission once.</p>
      {overview.map(row => <dl className="metrics" key={row.name}>
        <div><dt>Published assignments</dt><dd>{row.assignments}</dd></div>
        <div><dt>Submissions</dt><dd>{row.submissions}</dd></div>
        <div><dt>Published results</dt><dd>{row.results}</dd></div>
        <div><dt>Open service requests</dt><dd>{row.open_requests}</dd></div>
      </dl>)}
      {overview.map(row => <SegmentedBar key={row.name} label="Submissions with published results" total={row.submissions} rest="awaiting results"
        parts={[{ label: "with published results", value: row.results, tone: 1 }]} />)}
      {overview.length > 0 && <Provenance source="assignments, submissions, results and service requests" word="as of" time={asOf} />}
    </section>


    <section className="panel" aria-labelledby="cohort-title">
      <h2 id="cohort-title">Academic progress by cohort</h2>
      {/* LE-003: only the indicators the principal approved, each against its approved target. */}
      <p className="meta">{cohorts.set ? `Per term and section, the approved indicators (version ${cohorts.set.version}, approved by ${cohorts.set.decider}) against their targets, computed from current records.`
        : "No cohort indicators are approved yet. The office proposes indicators and targets; the principal approves them under Cohort indicators. Until then only enrolment is shown."}</p>
      {cohorts.rows.length ? <div className={`table-scroll ${styles.compare}`} role="region" aria-label="Cohort progress" tabIndex={0}><table>
        <thead><tr><th scope="col">Term · section</th><th scope="col">Students</th>{cohorts.set?.indicators.map(i =>
          <th scope="col" key={i.indicator}>{i.label} (target {indicatorDirection[i.direction]} {i.target}%)</th>)}</tr></thead>
        <tbody>{cohorts.rows.map(row => <tr key={`${row.term}|${row.section}`}><th scope="row">{row.term} · {row.section}</th><td>{row.students}</td>
          {cohorts.set?.indicators.map(i => { const v = row.values[i.indicator];
            return <td key={i.indicator}>{!v || v.value === null ? "No records yet" : <>{v.value}% <span className={v.meets ? "tag" : "tag tag-attention"}>{v.meets ? "Meets target" : "Misses target"}</span></>}</td>; })}</tr>)}</tbody>
      </table></div> : <p className="empty-state">No cohorts yet.</p>}
      {cohorts.set && <dl className="stack" aria-label="Indicator definitions">{cohorts.set.indicators.map(i => <div key={i.indicator}><dt><strong>{i.label}</strong></dt>
        <dd className="meta">{i.definition} Target: {indicatorDirection[i.direction]} {i.target}%.</dd></div>)}</dl>}
      <Link href={`/indicators?${query}`}>Cohort indicators and their versions</Link>
    </section>
    </Fold>
    <Fold title="Rooms, repairs and equipment" hint="What is open, and how rooms are used" open={all}>
    <div className={styles.columns}>
      {estate && <section className="panel" aria-labelledby="estate-title">
        <h2 id="estate-title">Campus operations</h2>
        <p className="meta">Repair reports. A resolution counts as verified once 14 days pass without the reporter reopening it.</p>
        <dl className="metrics" aria-label="Repair measures">
          <div><dt>Open</dt><dd>{estate.open}</dd></div><div><dt>Reopened and open</dt><dd>{estate.reopened_open}</dd></div>
          <div><dt>Oldest open</dt><dd>{estate.oldest_open_days === null ? "None" : `${estate.oldest_open_days} d`}</dd></div>
          <div><dt>Resolved · verified (30 d)</dt><dd>{estate.resolved_30d} · {estate.verified_30d}</dd></div>
        </dl>
        {estate.critical.length > 0 && <ul className={styles.people}>{estate.critical.map(c => <li key={c.id}>
          <h3>{c.title}</h3><p className="meta">{c.age_days} days open · {c.owner ? `Owner ${c.owner}` : "No owner"}{c.reopened > 0 && ` · reopened ×${c.reopened}`}</p></li>)}</ul>}
      </section>}
      {rooms && <section className="panel" aria-labelledby="rooms-title">
        <h2 id="rooms-title">Room use · next 7 days</h2>
        <p className="meta">Hours in use for published classes, exams, approved room bookings and club events, against seats.</p>
        {rooms.rooms.length ? <ul className={styles.people}>{rooms.rooms.slice(0, 8).map(r => <li key={r.name}>
          <div className={styles.head}><h3>{r.name}</h3>{r.capacity !== null && r.largest !== null && r.largest > r.capacity && <span className="tag tag-attention">Over capacity</span>}</div>
          <p className="meta">{r.hours} h booked · {r.capacity ?? "unknown"} seats{r.largest !== null && ` · largest class ${r.largest}`}</p>
          {r.capacity !== null && r.largest !== null && <Meter value={r.largest} max={Math.max(r.capacity, r.largest)} target={r.capacity} family={r.largest > r.capacity ? "rose" : "sky"} label={`Largest class ${r.largest} against ${r.capacity} seats`} />}</li>)}</ul> : <p className="empty-state">No rooms are configured.</p>}
        {rooms.oversized.length > 0 && <p className="meta">Sections larger than any room: {rooms.oversized.map(o => `${o.course} · ${o.section} (${o.students})`).join(", ")}</p>}
      </section>}
    </div>
    </Fold>
    <Fold title="Measures and the weekly report" hint="Each measure with what it means, and last week in numbers" open={all}>
    <section className="panel" aria-labelledby="quality-title">
      <h2 id="quality-title">Quality indicators</h2>
      <p className="meta">Each measure is computed from records with the definition shown. Read the limitation before comparing periods.</p>
      <div className={`table-scroll ${styles.compare} ${styles.stacked}`} role="region" aria-label="Quality indicator table" tabIndex={0}><table>
        <thead><tr><th scope="col">Measure</th><th scope="col">Value</th><th scope="col">Definition</th><th scope="col">Limitation</th></tr></thead>
        <tbody>{quality.map(q => <tr key={q.name}><th scope="row">{q.name}</th><td data-label="Value">{q.value}</td><td data-label="Definition">{q.definition}</td><td data-label="Limitation">{q.limitation}</td></tr>)}</tbody>
      </table></div>
    </section>
    <WeeklyDigest digest={digest} timezone={timezone} />
    </Fold>
  </div>;
}

/** Admin board: the office's open work first, then routed items and tools, then the 30-day operations record. */
export async function AdminBoard({ current, timezone, settings, attendance, all }: { current: Scope; timezone: string; settings?: ReactNode; attendance?: ReactNode; all: boolean }) {
  const [summary, inbox, ops, digest, proposals] = await Promise.all([adminRequestSummary(current), notifications(current), operationsReport(current),
    latestDigest(current), allocationProposals(current)]);
  const waiting = proposals.filter(p => p.state === "proposed");
  const counts = summary ?? { submitted: 0, in_review: 0 };
  const query = workspaceQuery(current);
  const open = counts.submitted + counts.in_review;
  return <div className={styles.board}>
    <NeedsYou current={current} />
    <section className={`panel nx-slab ${styles.hero}`} aria-labelledby="admin-focus">
      <p className={styles.eyebrow}>Office focus</p>
      <h2 id="admin-focus">{open === 0 ? "No open service requests" : [plural(open, "open request"),
        ops?.unassigned ? `${ops.unassigned} without an owner` : null,
        ops?.oldest_open_hours != null ? `oldest waiting ${ops.oldest_open_hours} h` : null].filter(Boolean).join(" · ")}</h2>
      <p className="meta">Letter requests from students. Open one that nobody has taken and it becomes yours.</p>
      <dl className={styles.kpis} aria-label="Letter requests">
        <div><dt>Awaiting review</dt><dd>{counts.submitted}</dd></div>
        <div><dt>In review</dt><dd>{counts.in_review}</dd></div>
        <div><dt>Nobody has it yet</dt><dd>{ops?.unassigned ?? 0}</dd></div>
        <div><dt>Unread items</dt><dd>{inbox.filter(item => !item.read_at).length}</dd></div>
      </dl>
      <div className="row"><Link className="button" href={`/requests?${query}&view=${ops?.unassigned ? "unassigned" : "mine"}`}>
        {ops?.unassigned ? "Assign waiting requests" : "Open my requests"}</Link></div>
    </section>
    {waiting.length > 0 && <section className="panel" aria-labelledby="allocation-decisions">
      <h2 id="allocation-decisions">Teaching allocation proposals</h2>
      <ul className={styles.people}>{waiting.map(p => <li key={p.id} id={`item-${p.id}`}>
        <h3>{p.faculty} → {p.offering}</h3><p className="meta">Proposed by {p.proposed_by}: {p.reason}</p>
        <ActionForm action={planningAction} context={current} operation="allocation-decide" label="Record allocation decision">
          <input type="hidden" name="proposal" value={p.id} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="approve">Approve and add to the course</option><option value="reject">Reject</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>
      </li>)}</ul>
    </section>}
    <Fold title="Attendance" hint="The whole college, day by day, by class and subject" open={all}>
      {attendance}
    </Fold>
    <Fold title="Departments and classes" hint="Every department with its classes and students" open={all}>
    <section className="panel" aria-label="Departments and classes"><DepartmentTree title="Departments and classes" rows={await departmentTree(current)} /></section>
    </Fold>
    <Fold title="Requests and office work" hint="How long requests wait, items sent to the office, and tools" open={all}>
    {await requestAgeing(current).then(data => data && <section className="panel" aria-label="Service request waiting times"><RequestAgeing title="Service requests: how long they have waited" data={data} /></section>)}

    <div className={styles.columns}>
      <Inbox items={inbox} current={current} query={query} title="Routed to you" timezone={timezone} className="panel" />
      <section className="panel" aria-labelledby="admin-tools">
        <h2 id="admin-tools">Office tools</h2>
        <ul className="items">
          <li><Link href={`/admin?${query}`}>College setup</Link><p className="meta">Set up departments, classes and staff roles.</p></li>
          <li><Link href={`/requests?${query}`}>Review the request queue</Link><p className="meta">Letters, certificates and other things students asked for.</p></li>
          <li><Link href={`/requests?${query}&view=mine`}>Requests assigned to me</Link><p className="meta">Your owned queue; unassigned requests are claimed when you start review.</p></li>
          <li><Link href={`/audit?${query}`}>Search the audit log</Link><p className="meta">Who changed which record and when, without record contents.</p></li>
          <li><Link href={`/notices?${query}`}>Notices</Link><p className="meta">Post notices to the whole college, a department or one class.</p></li>
          <li><Link href={`/transport/buses?${query}`}>Bus list</Link><p className="meta">College buses, riders and pickup times, and changes riders made.</p></li>
          <li><Link href={`/innovation?${query}`}>Innovation lab</Link><p className="meta">New ways of working the college is testing, compared with how things work today.</p></li>
        </ul>
      </section>
    </div>

    </Fold>
    <Fold title="Last 30 days and last week" hint="What the office finished, and what was corrected" open={all}>
    {ops && (ops.unassigned || ops.resolved_30d || ops.declined_30d || ops.attendance_corrections_30d || ops.grade_corrections_30d || ops.reopened_30d || ops.oldest_open_hours !== null) && <section className="panel" aria-labelledby="ops-title">
      <h2 id="ops-title">Operations · last 30 days</h2>
      <p className="meta">Resolution time runs from submission to the recorded outcome. Corrections count new revisions of attendance and published results.</p>
      <dl className="metrics" aria-label="Operations report">
        <div><dt>Unassigned open requests</dt><dd>{ops.unassigned}</dd></div>
        <div><dt>Oldest open request</dt><dd>{ops.oldest_open_hours === null ? "None" : `${ops.oldest_open_hours} h`}</dd></div>
        <div><dt>Median resolution</dt><dd>{ops.median_resolution_hours === null ? "—" : `${ops.median_resolution_hours} h`}</dd></div>
        <div><dt>Resolved · declined</dt><dd>{ops.resolved_30d} · {ops.declined_30d}</dd></div>
        <div><dt>Attendance corrections</dt><dd>{ops.attendance_corrections_30d}</dd></div>
        <div><dt>Result corrections</dt><dd>{ops.grade_corrections_30d}</dd></div>
        <div><dt>Reopened after closing</dt><dd>{ops.reopened_30d}</dd></div>
      </dl>
    </section>}
    <WeeklyDigest digest={digest} timezone={timezone} />
    </Fold>
    <Fold title="Settings" hint="The lowest attendance the college allows" open={all}>
      {settings}
    </Fold>
  </div>;
}
