import { Framed, PageFrame } from "../skeleton";
import { DoneNotice } from "../done-notice";
import Link from "next/link";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { Part } from "../part";
import { ActionForm } from "../forms";
import { internalMarksAction } from "../actions/internal-marks";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import { cellText, departmentMarks, marksFingerprint, internalScore, menteeMarks, ownMarks, teacherGrid, teachingCourses } from "../../lib/internal-marks";
import { marks } from "../../lib/marks-words";
import { viewerLocale } from "../../lib/locale-format";
import { courseFileOfferings } from "../../lib/course-file";
import { MarksForm } from "./marks-form";
import { DepartmentView, MenteeView, StudentView } from "./views";
import styles from "./marks.module.css";
import { AttendanceMarksScatter } from "../experience/design-charts";
import { SubjectChooser, assessmentTags, bySubject, ownFirst, type ClassChip } from "../experience/marks-kit";
import { classStatuses, likelyClass, suggestedTest, type ClassStatus } from "../../lib/marks-chooser";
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
  const context = { faculty: "Type each student's marks and save. Students see them only when you publish.",
    student: "Your internal marks as your teachers publish them, for each subject you take now.",
    hod: "Published internal marks across your department: class averages and how marks are spread. Teachers enter and correct marks." }[current.role as string]
    ?? "Internal marks are shown to course teachers, students, their mentors and department heads.";
  const added = /^\d{1,3}$/.test(params.n ?? "") ? Number(params.n) : 0;
  const links = <p className="nx-page-links"><Link className="button secondary" href={`/eligibility?${query}`}>{current.role === "student" ? "Can I sit the semester-end exam?" : "Exam eligibility"}</Link>
      {current.role === "student" && <> <Link className="button secondary" href={`/marks/lab?${query}`}>My lab record</Link> <Link className="button secondary" href={`/results?${query}`}>My results and SGPA</Link></>}</p>;
  return <Chrome user={user} current={current} section="/marks">
    <PageHeader title="Internal marks" parent={{ href: `/exams?${query}`, label: "Examinations" }} context={context} />
    <DoneNotice done={params.done} messages={{ started: added ? `Test added and ${marks(added)} saved. Students see nothing until you publish.` : "Test added. No marks typed yet.", published: "Published. Students on this course can now see their marks.", deleted: "Draft test deleted." }} />
    {current.role !== "faculty" && links}
    <Framed fallback={<PageFrame label="Loading marks" shape="table" />}><Shown params={params} current={current} query={query} /></Framed>
    {current.role === "faculty" && links}
  </Chrome>;
}

async function Shown({ params, current, query }: { params: Record<string, string | undefined>; current: Scope; query: string }) {
  return <>
    {current.role === "faculty" && <>
      <TeacherView current={current} query={query} offering={params.offering} assessment={params.assessment} fresh={params.new === "1"} />
      <Part name="marks.mentees" what="your mentees" load={async () => <MenteeView mentees={await menteeMarks(current)} />} />
    </>}
    {(current.role === "faculty" || current.role === "hod") && <Part name="marks.attendance-beside-marks" what="attendance beside marks" load={async () => {
      const [points, minimum] = await Promise.all([attendanceVsMarks(current), attendanceMinimum(current)]);
      return <section className="panel" aria-label="Attendance and marks"><AttendanceMarksScatter title="Attendance and internal marks, one dot per student" points={points} minimum={minimum.percent} /></section>;
    }} />}
    {current.role === "student" && <StudentView courses={await ownMarks(current)} />}
    {current.role === "hod" && <>
      <Part name="marks.course-files" what="the course files" load={() => CourseFiles({ current, query })} />
      <DepartmentView courses={await departmentMarks(current)} />
    </>}
  </>;
}

async function TeacherView({ current, query, offering, assessment, fresh }: { current: Parameters<typeof teacherGrid>[0]; query: string; offering?: string; assessment?: string; fresh: boolean }) {
  const [courses, statuses] = await Promise.all([teachingCourses(current), classStatuses(current)]);
  if (!courses.length) return <section className="panel"><p className="empty-state">You are not teaching a course this term, so there are no marks to enter.</p></section>;
  const chosen = courses.find(c => c.offering_id === offering) ?? likelyClass(courses, statuses) ?? courses[0];
  const grid = (await teacherGrid(current, chosen.offering_id))!;
  // The page opens on the test still being marked, otherwise on a new one that already has a name.
  const selected = fresh ? undefined : grid.assessments.find(a => a.id === assessment) ?? grid.assessments.find(a => !a.published_at);
  const day = dateFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const link = (extra: Record<string, string>) => `/marks?${query}&${new URLSearchParams(extra)}`;
  const label = `${chosen.course} · ${chosen.section}`;
  const entered = (id: string) => grid.students.filter(s => s.entries[id]).length;
  return <>
    {courses.length > 1 && <p className="row"><span>Class: <strong>{label}</strong></span> <a className="button secondary" href="#teacher-classes">Change class</a></p>}
    <MarksEntry key={`${chosen.offering_id}|${assessment ?? ""}|${fresh}`} current={current} grid={grid} selected={selected} label={label} day={day}
      start={suggestedTest(chosen.offering_id, courses.filter(c => !c.retired && c.phase === "current"), statuses)} />

    <section className="panel stack" aria-labelledby="assessments-title">
      <div className="row spread"><h2 id="assessments-title">Tests in {label}</h2>
        <div className="row">{selected && <Link className="button secondary" href={link({ offering: chosen.offering_id, new: "1" })}>Add another test</Link>}
          {grid.assessments.length > 0 && <a className="button secondary" href={`/marks/export?${query}&offering=${chosen.offering_id}`} download>Download marks sheet (CSV)</a>}
          <Link className="button secondary" href={`/marks/lab?${query}&offering=${chosen.offering_id}`}>Lab records</Link>
          <Link className="button secondary" href={`/courses/${chosen.offering_id}/file?${query}`}>Course file</Link></div></div>
      {grid.assessments.length ? <table className={styles.sheet} aria-label={`Assessments for ${label}`}>
        <thead><tr><th scope="col">Test</th><th scope="col">Out of</th><th scope="col">Weight</th><th scope="col">Date</th><th scope="col">Entered</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
        <tbody>{grid.assessments.map(a => <tr key={a.id}>
          <th scope="row">{a.name}</th>
          <td data-label="Out of" className={styles.num}>{a.max_marks}</td>
          <td data-label="Weight" className={styles.num}>{a.weight ? `${a.weight}%` : "Not set"}</td>
          <td data-label="Date">{a.held_on ? day.format(new Date(`${a.held_on}T12:00:00+05:30`)) : "Not set"}</td>
          <td data-label="Entered" className={styles.num}>{entered(a.id)} of {grid.students.length}</td>
          <td data-label="Status"><span className={a.published_at ? "tag" : "tag tag-attention"}>{a.published_at ? `Published ${day.format(a.published_at)}` : "Draft · only teachers see it"}</span></td>
          <td className={styles.entry}>{a.id === selected?.id ? <span className="meta">Open above</span> : <Link href={link({ offering: chosen.offering_id, assessment: a.id })}>{a.published_at ? "See or correct" : "Enter marks"}<span className="sr-only"> for {a.name}</span></Link>}</td>
        </tr>)}</tbody>
      </table> : <p className="empty-state">No tests yet. The first one is added when you save the marks above.</p>}
    </section>
    {courses.length > 1 && <ClassPicker courses={courses} statuses={statuses} chosen={chosen.offering_id} href={id => link({ offering: id })} />}
  </>;
}

/** The marks of one test, or a new test when none is open. */
function MarksEntry({ current, grid, selected, label, day, start }: { current: Parameters<typeof teacherGrid>[0]; grid: NonNullable<Awaited<ReturnType<typeof teacherGrid>>>;
  selected: NonNullable<Awaited<ReturnType<typeof teacherGrid>>>["assessments"][number] | undefined; label: string; day: Intl.DateTimeFormat; start: ReturnType<typeof suggestedTest> }) {
  const offering = grid.course.offering_id, values = selected ? grid.students.flatMap(s => s.entries[selected.id] ? [s.entries[selected.id]] : []) : [];
  const scored = values.filter(v => !v.absent).map(v => v.marks!);
  const average = scored.length ? Math.round(10 * scored.reduce((a, b) => a + b, 0) / scored.length) / 10 : null;
  const published = !!selected?.published_at;
  const rows = grid.students.map(s => { const entry = selected && s.entries[selected.id]; return { id: s.id, name: s.name, usn: s.usn, saved: cellText(entry),
    trail: published && entry ? entry.revisions.slice(0, -1).map(r => `${day.format(r.recorded_at)}: changed from ${cellText(entry.revisions.find(p => p.revision === r.revision - 1))} to ${cellText(r)} by ${r.by}: ${r.reason}`) : [] }; });
  const seen = marksFingerprint(rows.map(r => ({ student: r.id, text: r.saved })));
  return <section className="panel stack" aria-labelledby="entry-title">
    <div className="row spread"><h2 id="entry-title">{selected ? `${selected.name} marks · out of ${selected.max_marks}` : "New test"}</h2>
      <span className={published ? "tag" : "tag tag-attention"}>{published ? "Published to students" : "Draft"}</span></div>
    {selected && <p className="meta">Entered {values.length} of {grid.students.length} · {values.length - scored.length} absent{average !== null ? ` · class average ${average} of ${selected.max_marks}` : ""}</p>}
    {grid.students.length ? <MarksForm context={{ institution: current.institution, role: current.role }} offering={offering} assessment={selected?.id ?? null} max={selected?.max_marks ?? null}
      start={start} published={published} rows={rows} caption={`${selected?.name ?? "New test"} marks for ${label}`}
      hint={`Type a mark, then Enter for the next student. Half marks like 12.5 are fine. Leave a box empty if it is not marked yet.${published ? " Changing a published mark needs a reason; the earlier mark is kept in the record." : ""}`}
      publish={selected && !published && values.length > 0 ? <ActionForm action={internalMarksAction} context={current} operation="marks-publish" label="Publish to students" secondary
        confirmationTitle={`Publish ${selected.name} marks?`} confirmationLabel="Publish" confirmation={`Students on ${label} will see their ${selected.name} marks, out of ${selected.max_marks} (${values.length} of ${grid.students.length} entered). After publishing, a change needs a reason and the earlier mark is kept.`}>
        <input type="hidden" name="assessment" value={selected.id} /><input type="hidden" name="offering" value={offering} /><input type="hidden" name="confirm" value="yes" />
        <input type="hidden" name="seen" value={seen} />
      </ActionForm> : undefined} />
      : <p className="empty-state">No students are on this course yet.</p>}
    {selected && !published && <details><summary>Delete this draft test</summary>
      <ActionForm action={internalMarksAction} context={current} operation="marks-delete" label={`Delete ${selected.name}`} secondary
        confirmationTitle={`Delete ${selected.name}?`} confirmationLabel="Delete" confirmation={`The draft and the ${values.length} ${values.length === 1 ? "mark" : "marks"} in it will be removed. This cannot be undone.`}>
        <input type="hidden" name="assessment" value={selected.id} /><input type="hidden" name="offering" value={offering} /><input type="hidden" name="seen" value={seen} />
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
