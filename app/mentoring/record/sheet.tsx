import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader } from "../../page-header";
import type { RecordSubject, StudentRecordPage } from "../../../lib/student-record-page";
import { kindNames, type Kind } from "../../../lib/degree-records";
import { viewerLocale } from "../../../lib/locale-format";
import { twelveHourFormat } from "../../../lib/time-format";
import { PrintButton } from "../print-button";
import styles from "./record.module.css";

const attendance = (s: RecordSubject) => !s.attendance ? null : !s.attendance.recorded ? "No class recorded yet"
  : <><strong>{s.attendance.share}%</strong> <span className="meta">{s.attendance.present} of {s.attendance.recorded}, {s.attendance.college ? "minimum" : "target"} {s.attendance.target}%{s.attendance.excused ? `, ${s.attendance.excused} excused and not counted` : ""}</span>
    {s.attendance.below && <> <span className="tag tag-attention">Below</span></>}</>;
const tests = (s: RecordSubject) => s.tests ? s.tests.length ? s.tests.map((t, n) => <span key={n} className={styles.test}>{t.name}: {t.absent ? "absent" : t.marks === null ? "not entered" : `${t.marks} of ${t.max_marks}`}{n < s.tests!.length - 1 && ", "}</span>) : "None published yet"
  : s.exam?.cie != null ? `${s.exam.cie}%` : null;

/** The subjects, as cards on a phone and one table on a laptop and on paper. A column nobody may read here is left out. */
function Subjects({ record }: { record: StudentRecordPage }) {
  const rows = record.subjects!, has = { attendance: rows.some(s => s.attendance), marks: rows.some(s => tests(s) !== null), exam: rows.some(s => s.exam) };
  return <>
    <ul className="items only-phone" aria-label="Subjects">{rows.map(s => <li key={s.id} className={styles.subject}>
      <strong>{s.course}</strong>
      {s.attendance && <p>{attendance(s)}</p>}{tests(s) !== null && <p className="meta">Internal marks: {tests(s)}</p>}{s.exam && <p className="meta">Exam: {s.exam.words}</p>}</li>)}</ul>
    <div className="table-scroll only-laptop" role="region" aria-label="Subjects" tabIndex={0}><table className={styles.subjects}>
      <thead><tr><th scope="col">Subject</th>{has.attendance && <th scope="col">Attendance</th>}{has.marks && <th scope="col">Internal marks</th>}{has.exam && <th scope="col">Semester-end exam</th>}</tr></thead>
      <tbody>{rows.map(s => <tr key={s.id}><th scope="row">{s.course}</th>{has.attendance && <td>{attendance(s) ?? <span className="meta">In the total</span>}</td>}{has.marks && <td>{tests(s)}</td>}{has.exam && <td>{s.exam?.words}</td>}</tr>)}</tbody>
    </table></div>
  </>;
}

const Block = ({ title, children }: { title: string; children: ReactNode }) => <section className={`panel stack ${styles.block}`} aria-label={title}><h2>{title}</h2>{children}</section>;

/** The page itself. What the reader may not see is not in `record`; its place is then simply left out. */
export function Sheet({ record, query }: { record: StudentRecordPage; query: string }) {
  const own = record.as === "own", format = new Intl.DateTimeFormat(viewerLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const date = (iso: string) => format.format(new Date(`${iso}T00:00:00Z`)), span = (from: string, to: string | null) => to && to !== from ? `${date(from)} to ${date(to)}` : date(from);
  const { overall, points, works, subjects } = record;
  return <div className={`${styles.sheet} stack`}>
    <PageHeader title={own ? "My record" : record.name} parent={own ? undefined : { href: `/mentoring/record?${query}`, label: "Student record" }}
      context={[own && record.name, record.usn && `USN ${record.usn}`, record.classes.join(", ") || "No class now", record.mentor && `Mentor ${record.mentor}`].filter(Boolean).join(" · ")} actions={<PrintButton label="Print this page" />} />
    <p className={`meta ${styles.paper}`}>Printed {date(record.today)}. Figures as they stand on this day.</p>

    {subjects && <section className="panel stack" aria-labelledby="attention-title">
      <h2 id="attention-title">What needs attention</h2>
      {record.attention.length ? <ul className="items">{record.attention.map(text => <li key={text}>{text}</li>)}</ul>
        : <p>{subjects.some(s => s.attendance?.recorded || s.tests?.length || s.exam?.cie != null) ? "Nothing on this page needs attention now." : "Nothing is recorded yet. Attendance and marks appear once teachers enter them."}</p>}
      {record.attentionOf > record.attention.length && <p className="meta">The first {record.attention.length} of {record.attentionOf}. The subjects below show the rest.</p>}
    </section>}

    {subjects && <section className="panel stack" aria-labelledby="subjects-title">
      <h2 id="subjects-title">Subjects this semester</h2>
      {overall && overall.recorded > 0 && <p>{overall.all ? "Attendance over all subjects" : "Attendance over the subjects here"}: <strong>{overall.share}%</strong> <span className="meta">{overall.present} of {overall.recorded} classes.{subjects.some(s => s.attendance && s.attendance.target !== record.minimum) ? "." : `. The college minimum is ${record.minimum}%.`}</span></p>}
      {subjects.length ? <Subjects record={record} /> : <p className="empty-state">No subjects now. They appear once the class has its subjects for the semester.</p>}
      {record.seat && <p>Next exam: <strong>{record.seat.course}</strong>, {twelveHourFormat(viewerLocale(), { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: record.timezone }).format(record.seat.start)}, {record.seat.room}</p>}
    </section>}
    {record.as === "principal" && <p className="panel">This page shows a principal what the Activity points and Internships pages show. Attendance, marks and mentor meetings stay with the mentor and the department head.</p>}

    <div className={styles.grid}>
      {record.meetings && <Block title="Meetings with the mentor">
        {record.meetings.length ? <ul className="items">{record.meetings.map(m => <li key={m.id}><strong>{date(m.on)}</strong><p className={styles.wrap}>Agreed: {m.action}</p>{!m.current && <p className="meta">With {m.mentor}, an earlier mentor</p>}</li>)}</ul>
          : <p className="empty-state">No meeting recorded yet. The mentor writes them in the proctor diary.</p>}
      </Block>}
      {record.goals && (own || record.goals.length > 0) && <Block title="Goals with the mentor">
        {record.goals.length ? <ul className="items">{record.goals.map((g, n) => <li key={n}><p className={styles.wrap}>{g.body}</p><p className="meta">{date(g.on)}{g.agreed ? `, agreed ${date(g.agreed)}` : ", not yet agreed"}</p></li>)}</ul>
          : <p className="empty-state">No goal yet. Your mentor writes them after you talk.</p>}
      </Block>}
      {points && <Block title="Activity points"><p><strong>{points.awarded} of {points.target}</strong> points approved{points.waiting ? `, ${points.waiting} ${points.waiting === 1 ? "entry" : "entries"} waiting to be checked` : ""}</p></Block>}
      {works && <Block title="Internships and projects">
        <p>{works.internships || works.projects ? `${works.internships} ${works.internships === 1 ? "internship" : "internships"} and ${works.projects} ${works.projects === 1 ? "project" : "projects"} approved` : own ? "None approved yet. You add them, and a teacher checks them." : "None approved yet. The student adds them and a teacher checks them."}</p>
        {works.named.length > 0 && <ul className="items">{works.named.map((w, n) => <li key={n}><strong>{w.title}</strong><p className="meta">{[kindNames[w.kind as Kind], w.organisation, span(w.from, w.to)].filter(Boolean).join(" · ")}</p></li>)}</ul>}
      </Block>}
      {record.certificates && <Block title="Checked certificates">
        {record.certificates.length ? <ul className="items">{record.certificates.map((c, n) => <li key={n}><strong>{c.title}</strong><p className="meta">{c.issuer} · {date(c.on)}</p></li>)}</ul>
          : <p className="empty-state">None yet. Add one under Careers and the college office checks it.</p>}
      </Block>}
      {record.absences && <Block title="Absences agreed">
        {record.absences.length ? <ul className="items">{record.absences.map((a, n) => <li key={n}>{span(a.from, a.to)}</li>)}</ul>
          : <p className="empty-state">{own ? "None. Your department head decides the absences you ask for." : "None agreed in the last 30 days."}</p>}
      </Block>}
      {record.books && <Block title="Library books">
        {record.books.length ? <ul className="items">{record.books.map((b, n) => <li key={n}><strong>{b.title}</strong><p className="meta">{b.overdue ? "Was due" : "Due"} {date(b.due)}</p></li>)}</ul> : <p className="empty-state">No book is out in your name.</p>}
      </Block>}
    </div>
    {own ? <p className={`meta ${styles.screen}`}>Your mentor and department head see a part of this page. <Link href={`/settings/data?${query}`}>See who opened it</Link></p>
      : <p className={`meta ${styles.screen}`}>The student can see that you opened this page.</p>}
  </div>;
}
