import { Framed, PageFrame } from "../skeleton";
import { DoneNotice } from "../done-notice";
import Link from "next/link";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { Part } from "../part";
import { ActionForm } from "../forms";
import { internalMarksAction } from "../actions/internal-marks";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import { cellText, departmentMarks, internalScore, menteeMarks, ownMarks, teacherGrid, teachingCourses } from "../../lib/internal-marks";
import { viewerLocale } from "../../lib/locale-format";
import { courseFileOfferings } from "../../lib/course-file";
import { GridKeys } from "./grid-keys";
import { DepartmentView, MenteeView, StudentView } from "./views";
import styles from "./marks.module.css";
import { AttendanceMarksScatter } from "../experience/design-charts";
import { SubjectChooser, assessmentTags, bySubject, ownFirst, type ClassChip } from "../experience/marks-kit";
import { classStatuses, type ClassStatus } from "../../lib/marks-chooser";
import { SubjectSearch } from "./subject-search";
import { attendanceVsMarks } from "../../lib/visual-insights";
import { attendanceMinimum } from "../../lib/attendance-insights";
import { dateFormat } from "../../lib/time-format";

export const metadata = { title: "Internal marks" };

// SA-015: internal (CIE) marks. Teachers enter and publish; students, mentors and department heads read published marks.
export default async function Marks({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const context = { faculty: "Add a test or assignment for your course, enter each student's marks, then publish them. Drafts are visible only to you and your co-teachers.",
    student: "Your internal marks as your teachers publish them, for each subject you take now.",
    hod: "Published internal marks across your department: class averages and how marks are spread. Teachers enter and correct marks." }[current.role as string]
    ?? "Internal marks are shown to course teachers, students, their mentors and department heads.";
  return <Chrome user={user} current={current} section="/marks">
    <PageHeader title="Internal marks" parent={{ href: `/exams?${query}`, label: "Examinations" }} context={context} />
    <DoneNotice done={params.done} messages={{ published: "Published. Students on this course can now see their marks.", deleted: "Draft assessment deleted." }} />
    <p className="nx-page-links"><Link className="button secondary" href={`/eligibility?${query}`}>{current.role === "student" ? "Can I sit the semester-end exam?" : "Exam eligibility"}</Link>
      {current.role === "student" && <> <Link className="button secondary" href={`/marks/lab?${query}`}>My lab record</Link> <Link className="button secondary" href={`/results?${query}`}>My results and SGPA</Link></>}</p>
    <Framed fallback={<PageFrame label="Loading marks" shape="table" />}><Shown params={params} current={current} query={query} /></Framed>
  </Chrome>;
}

async function Shown({ params, current, query }: { params: Record<string, string | undefined>; current: Scope; query: string }) {
  return <>
    {(current.role === "faculty" || current.role === "hod") && <Part name="marks.attendance-beside-marks" what="attendance beside marks" load={async () => {
      const [points, minimum] = await Promise.all([attendanceVsMarks(current), attendanceMinimum(current)]);
      return <section className="panel" aria-label="Attendance and marks"><AttendanceMarksScatter title="Attendance and internal marks, one dot per student" points={points} minimum={minimum.percent} /></section>;
    }} />}
    {current.role === "faculty" && <>
      <TeacherView current={current} query={query} offering={params.offering} assessment={params.assessment} />
      <Part name="marks.mentees" what="your mentees" load={async () => <MenteeView mentees={await menteeMarks(current)} />} />
    </>}
    {current.role === "student" && <StudentView courses={await ownMarks(current)} />}
    {current.role === "hod" && <>
      <Part name="marks.course-files" what="the course files" load={() => CourseFiles({ current, query })} />
      <DepartmentView courses={await departmentMarks(current)} />
    </>}
  </>;
}

async function TeacherView({ current, query, offering, assessment }: { current: Parameters<typeof teacherGrid>[0]; query: string; offering?: string; assessment?: string }) {
  const [courses, statuses] = await Promise.all([teachingCourses(current), classStatuses(current)]);
  if (!courses.length) return <section className="panel"><p className="empty-state">You are not teaching a course this term, so there are no marks to enter.</p></section>;
  const chosen = courses.find(c => c.offering_id === offering) ?? courses.find(c => statuses.get(c.offering_id)?.own) ?? courses[0];
  const grid = (await teacherGrid(current, chosen.offering_id))!;
  const selected = grid.assessments.find(a => a.id === assessment) ?? grid.assessments.find(a => !a.published_at) ?? grid.assessments[0];
  const day = dateFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const link = (extra: Record<string, string>) => `/marks?${query}&${new URLSearchParams(extra)}`;
  const label = `${chosen.course} · ${chosen.section}`;
  const entered = (id: string) => grid.students.filter(s => s.entries[id]).length;
  return <>
    {courses.length > 1 && <ClassPicker courses={courses} statuses={statuses} chosen={chosen.offering_id} href={id => link({ offering: id })} />}

    <section className="panel stack" aria-labelledby="assessments-title">
      <div className="row spread"><h2 id="assessments-title">Assessments · {label}</h2>
        <div className="row">{grid.assessments.length > 0 && <a className="button secondary" href={`/marks/export?${query}&offering=${chosen.offering_id}`} download>Download marks sheet (CSV)</a>}
          <Link className="button secondary" href={`/marks/lab?${query}&offering=${chosen.offering_id}`}>Lab records</Link>
          <Link className="button secondary" href={`/courses/${chosen.offering_id}/file?${query}`}>Course file</Link></div></div>
      {grid.assessments.length ? <table className={styles.sheet} aria-label={`Assessments for ${label}`}>
        <thead><tr><th scope="col">Assessment</th><th scope="col">Out of</th><th scope="col">Weight</th><th scope="col">Date</th><th scope="col">Entered</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
        <tbody>{grid.assessments.map(a => <tr key={a.id}>
          <th scope="row">{a.name}</th>
          <td data-label="Out of" className={styles.num}>{a.max_marks}</td>
          <td data-label="Weight" className={styles.num}>{a.weight ? `${a.weight}%` : "—"}</td>
          <td data-label="Date">{a.held_on ? day.format(new Date(`${a.held_on}T12:00:00+05:30`)) : "—"}</td>
          <td data-label="Entered" className={styles.num}>{entered(a.id)} of {grid.students.length}</td>
          <td data-label="Status"><span className={a.published_at ? "tag" : "tag tag-attention"}>{a.published_at ? `Published ${day.format(a.published_at)}` : "Draft · only teachers see it"}</span></td>
          <td className={styles.entry}>{a.id === selected?.id ? <span className="meta">Open below</span> : <Link href={link({ offering: chosen.offering_id, assessment: a.id })}>Enter marks<span className="sr-only"> for {a.name}</span></Link>}</td>
        </tr>)}</tbody>
      </table> : <p className="empty-state">No assessments yet. Add the first one, for example IA-1 out of 30.</p>}
      <h3>Add an assessment</h3>
        <ActionForm action={internalMarksAction} context={current} operation="marks-create" label="Add assessment">
          <input type="hidden" name="offering" value={chosen.offering_id} />
          <label>Name<input name="name" required maxLength={60} placeholder="IA-1" /></label>
          <label>Out of (maximum marks)<input name="max_marks" type="number" inputMode="numeric" min={1} max={200} required /></label>
          <label>Weight in internal marks, % (optional)<input name="weight" type="number" inputMode="numeric" min={1} max={100} /></label>
          <label>Date held (optional)<input name="held_on" type="date" /></label>
        </ActionForm>
    </section>

    {selected && <MarksEntry current={current} grid={grid} selected={selected} label={label} day={day} />}
  </>;
}

function MarksEntry({ current, grid, selected, label, day }: { current: Parameters<typeof teacherGrid>[0]; grid: NonNullable<Awaited<ReturnType<typeof teacherGrid>>>;
  selected: NonNullable<Awaited<ReturnType<typeof teacherGrid>>>["assessments"][number]; label: string; day: Intl.DateTimeFormat }) {
  const values = grid.students.flatMap(s => s.entries[selected.id] ? [s.entries[selected.id]] : []);
  const scored = values.filter(v => !v.absent).map(v => v.marks!);
  const average = scored.length ? Math.round(10 * scored.reduce((a, b) => a + b, 0) / scored.length) / 10 : null;
  const published = !!selected.published_at;
  return <section className="panel stack" aria-labelledby="entry-title">
    <div className="row spread"><h2 id="entry-title">{selected.name} marks · out of {selected.max_marks}</h2>
      <span className={published ? "tag" : "tag tag-attention"}>{published ? "Published to students" : "Draft"}</span></div>
    <p className="meta">Entered {values.length} of {grid.students.length} · {values.length - scored.length} absent{average !== null ? ` · class average ${average} of ${selected.max_marks}` : ""}</p>
    {grid.students.length ? <ActionForm action={internalMarksAction} context={current} operation="marks-save" label={published ? "Save corrections" : "Save marks"}>
      <input type="hidden" name="assessment" value={selected.id} />
      <p className="meta" id="entry-hint">Type marks out of {selected.max_marks} (halves allowed, like 12.5) or AB for absent. Enter moves to the next student. Leave blank if not yet marked.
        {published && " Changing a published mark needs a reason; the earlier mark is kept in the record."}</p>
      <GridKeys>
        <table className={styles.sheet} aria-label={`${selected.name} marks for ${label}`}>
          <thead><tr><th scope="col">USN</th><th scope="col">Student</th><th scope="col">Marks</th>{published && <th scope="col">Changes</th>}</tr></thead>
          <tbody>{grid.students.map(s => { const entry = s.entries[selected.id]; return <tr key={s.id}>
            <td data-label="USN" className={styles.num}>{s.usn ?? "—"}</td>
            <th scope="row">{s.name}</th>
            <td className={styles.entry}><label><span className={styles.cellLabel}>Marks out of {selected.max_marks}</span>
              <input className={styles.cell} name={`m:${s.id}`} data-cell defaultValue={cellText(entry)} inputMode="decimal" autoComplete="off" maxLength={6}
                pattern="\s*(\d{1,3}(\.\d{1,2})?|[Aa][Bb]|[Aa][Bb][Ss][Ee][Nn][Tt])?\s*" aria-label={`Marks for ${s.name}`} aria-describedby="entry-hint" /></label></td>
            {published && <td data-label="Changes">{entry && entry.revisions.length > 1 ? <ul className={styles.trail}>{entry.revisions.slice(0, -1).map(r =>
              <li key={r.revision}>{day.format(r.recorded_at)}: changed from {cellText(entry.revisions.find(p => p.revision === r.revision - 1))} to {cellText(r)} by {r.by}: {r.reason}</li>)}</ul>
              : <span className="meta">None</span>}</td>}
          </tr>; })}</tbody>
        </table>
      </GridKeys>
      {published && <label>Reason for correction (needed when changing a published mark)<input name="reason" maxLength={300} /></label>}
    </ActionForm> : <p className="empty-state">No students are on this course yet.</p>}
    {!published && values.length > 0 && <ActionForm action={internalMarksAction} context={current} operation="marks-publish" label="Publish to students"
      confirmationTitle={`Publish ${selected.name} marks?`} confirmationLabel="Publish" confirmation={`Students on ${label} will see their ${selected.name} marks (${values.length} of ${grid.students.length} entered). After publishing, a change needs a reason and the earlier mark is kept.`}>
      <input type="hidden" name="assessment" value={selected.id} /><input type="hidden" name="offering" value={grid.course.offering_id} /><input type="hidden" name="confirm" value="yes" />
    </ActionForm>}
    {!published && <details><summary>Delete this draft assessment</summary>
      <ActionForm action={internalMarksAction} context={current} operation="marks-delete" label={`Delete ${selected.name}`} secondary
        confirmationTitle={`Delete ${selected.name}?`} confirmationLabel="Delete" confirmation="The draft and any marks entered in it will be removed. This cannot be undone.">
        <input type="hidden" name="assessment" value={selected.id} /><input type="hidden" name="offering" value={grid.course.offering_id} />
      </ActionForm></details>}
    <TeacherTotals grid={grid} />
  </section>;
}

// The derived internal score per student across this course's assessments, for the teacher's own check.
function TeacherTotals({ grid }: { grid: NonNullable<Awaited<ReturnType<typeof teacherGrid>>> }) {
  if (grid.assessments.length < 2) return null;
  return <details><summary>Totals across all {grid.assessments.length} assessments</summary>
    <table className={styles.sheet} aria-label="Totals across assessments">
      <thead><tr><th scope="col">Student</th><th scope="col">Total</th><th scope="col">Percent</th></tr></thead>
      <tbody>{grid.students.map(s => { const t = internalScore(grid.assessments.map(a => ({ ...a, marks: s.entries[a.id]?.marks ?? null, absent: s.entries[a.id]?.absent ?? false })));
        return <tr key={s.id}><th scope="row">{s.name}</th><td data-label="Total" className={styles.num}>{t.counted ? `${t.scored} of ${t.max}` : "Not entered"}</td>
          <td data-label="Percent" className={styles.num}>{t.percent !== null ? `${t.percent}%` : "—"}</td></tr>; })}</tbody>
    </table>
    <p className="meta">Absent counts as 0. Assessments not yet marked for a student are left out of their total. Drafts are included here but not shown to students.</p>
  </details>;
}

// The department head opens any course file of their department here to read and sign it off.
async function CourseFiles({ current, query }: { current: Parameters<typeof courseFileOfferings>[0]; query: string }) {
  const [files, statuses] = await Promise.all([courseFileOfferings(current), classStatuses(current)]);
  if (!files.length) return null;
  const subjects = bySubject(files.map(f => {
    const st = statuses.get(f.offering_id);
    return { course: f.course, code: st?.code, chip: { key: f.offering_id, href: `/courses/${f.offering_id}/file?${query}`,
      name: `${f.course} · ${f.section}${f.phase === "current" ? "" : ` · ${f.term}`}${f.signed ? " · signed off" : ""}`, section: f.phase === "current" ? f.section : `${f.section} · ${f.term}`, ...classStatus(st, ""),
      tags: [{ text: f.signed ? "Signed off" : "Not signed off", tone: f.signed ? "done" : "plain" } as const, ...assessmentTags(st?.assessments ?? [], "")] } };
  }));
  return <section className="panel stack" aria-labelledby="course-files-title">
    <h2 id="course-files-title">Course files</h2>
    <p className="meta">Each course’s plan, delivery, materials, outcomes and marks in one printable record, with your sign-off.</p>
    <SubjectChooser id="course-file-classes" groups={[{ subjects }]} search={<SubjectSearch target="course-file-classes" total={subjects.length} />} />
  </section>;
}

const shortDay = () => dateFormat(viewerLocale(), { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// A class's status line from real records only: students now on it, how many are marked in its latest assessment, which
// assessments exist (published only, for a department head) and when anything was last saved. Missing figures are left out.
function classStatus(st: ClassStatus | undefined, publishedWord: string): Pick<ClassChip, "progress" | "lines" | "tags"> {
  if (!st) return {};
  const latest = st.assessments.at(-1);
  const progress = latest && st.students > 0 ? { done: latest.entered, total: st.students, label: `${latest.name}: ${latest.entered} of ${st.students} marked` } : undefined;
  return { progress, tags: assessmentTags(st.assessments, publishedWord),
    lines: [...(progress ? [] : [plural(st.students, "student")]), ...(st.assessments.length ? [] : [publishedWord ? "No tests added" : "No tests published"]),
      ...(st.updated ? [`Updated ${shortDay().format(st.updated)}`] : [])] };
}

// The teacher's classes grouped by subject: the classes they teach or cover on the timetable first, then the rest of their list.
function ClassPicker({ courses, statuses, chosen, href }: { courses: Awaited<ReturnType<typeof teachingCourses>>; statuses: Map<string, ClassStatus>;
  chosen: string; href: (offering: string) => string }) {
  const rows = courses.map(c => ({ own: !!statuses.get(c.offering_id)?.own, course: c.course, code: statuses.get(c.offering_id)?.code, chip: {
    key: c.offering_id, href: href(c.offering_id), name: `${c.course} · ${c.section}${c.phase === "current" ? "" : ` · ${c.term}`}${c.retired ? " (retired)" : ""}`, section: c.phase === "current" ? c.section : `${c.section} · ${c.term}`,
    current: c.offering_id === chosen, retired: c.retired, ...classStatus(statuses.get(c.offering_id), "published") } }));
  const { groups, subjects, own } = ownFirst(rows);
  return <nav aria-label="Your courses" className="panel stack">
    <div><h2>Choose a class</h2><p className="meta">{plural(subjects, "subject")} · {courses.length} {courses.length === 1 ? "class" : "classes"}{own ? ` · ${own} on your timetable` : ""}</p></div>
    <SubjectChooser id="teacher-classes" groups={groups} search={<SubjectSearch target="teacher-classes" total={subjects} />} />
  </nav>;
}
