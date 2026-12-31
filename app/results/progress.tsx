import { resultsAction } from "../actions/vtu-results";
import { ActionForm } from "../forms";
import marks from "../marks/marks.module.css";
import { localeDateFormat } from "../../lib/locale-format";
import type { Scope } from "../../lib/scope";
import { collegeDay } from "../../lib/time-format";
import { gains, REGULATION_2022, REVALUATION_NOTICE, type Backlog, type Failed, type YearStep } from "../../lib/vtu-progress";
import type { myResults } from "../../lib/vtu-results";
import styles from "./results.module.css";

// The parts of Results and SGPA about what comes next: subjects to clear, the next year, and what a revaluation could change. All from the
// student's own entries, shown to them alone. The rules are in lib/vtu-progress.ts.
type Data = NonNullable<Awaited<ReturnType<typeof myResults>>>;
const partWords: Record<Failed, string> = { internal: "Internal marks", exam: "Exam marks", total: "Total marks", absent: "Absent" };
const say = (day: string) => localeDateFormat({ dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
const left = (day: string) => Math.round((Date.parse(day) - Date.parse(collegeDay())) / 86_400_000);
const daysLeft = (n: number) => n === 0 ? "today" : n === 1 ? "tomorrow" : `${n} days left`;

export function Backlogs({ items, current }: { items: Backlog[]; current: Scope }) {
  if (!items.length) return null;
  return <section className="panel stack" aria-labelledby="clear-title">
    <h2 id="clear-title">Subjects to clear</h2>
    <ul className={styles.cards}>{items.map(b => <li key={b.course_code} className={styles.card}>
      <div className="row spread"><h3>{b.course_code}</h3><span className="tag tag-attention">{partWords[b.failed]}</span></div>
      <p className="meta">{b.course_name ? `${b.course_name} · ` : ""}Semester {b.semester} · {b.credits} credits · {b.tries} {b.tries === 1 ? "try" : "tries"} typed</p>
      <p>{b.reason}.</p>
      <p className={styles.next}><strong>To pass:</strong> {b.next}</p>
      <details><summary>Add your next try</summary>
        <ActionForm action={resultsAction} context={current} operation="try" label={`Save try ${b.lastAttempt + 1}`}>
          <input type="hidden" name="entry" value={b.id} /><input type="hidden" name="attempt" value={b.lastAttempt + 1} />
          <div className={styles.fields}>
            <label>Internal marks (of 50)<input name="internal_marks" type="number" inputMode="numeric" min={0} max={50} step={1} required defaultValue={b.failed === "internal" ? undefined : b.internal_marks} /></label>
            <label>Exam marks (of 50)<input name="external_marks" type="number" inputMode="numeric" min={0} max={50} step={1} /></label>
          </div>
          <label className="row"><input type="checkbox" name="absent" value="yes" /> I was absent for this exam</label>
        </ActionForm></details>
    </li>)}</ul>
    <p className="meta">A pass in a later try clears the subject here. The earlier try stays in your list.</p>
  </section>;
}

const yearWords = { 2: "2nd year (semester 3)", 3: "3rd year (semester 5)", 4: "4th year (semester 7)" } as const;
const answerWords: Record<YearStep["answer"], string> = { yes: "Yes, by the subjects you typed", no: "Not yet", more: "More subjects needed", ask: "Ask your college’s exam section" };

export function NextYear({ steps, subjects }: { steps: YearStep[]; subjects: number }) {
  if (!steps.length) return null;
  return <section className="panel stack" aria-labelledby="year-title">
    <h2 id="year-title">Can I move to the next year?</h2>
    <ul className={styles.steps}>{steps.map(s => <li key={s.year}>
      <h3>{yearWords[s.year]}</h3>
      <p className={`${styles.answer} ${s.answer === "no" ? styles.fail : ""}`}>{answerWords[s.answer]}</p>
      <p>{s.why} <span className="meta">Regulation {s.clause}</span></p>
    </li>)}</ul>
    <p className="meta"><strong>VTU decides.</strong> This looks only at the {subjects} {subjects === 1 ? "subject" : "subjects"} you typed and at the <a href={REGULATION_2022}>VTU 2022 regulations</a>. Your college&rsquo;s exam section confirms it.</p>
  </section>;
}

/** The dates the student saved that are still ahead, the nearest first. */
export function ReviewDates({ data }: { data: Data }) {
  const ahead = data.semesters.flatMap(s => s.courses).filter(c => c.review_by && left(c.review_by) >= 0).sort((a, b) => a.review_by!.localeCompare(b.review_by!));
  return ahead.length ? <p role="note"><strong>Last day to apply:</strong> {ahead.map(c => `${c.course_code} ${say(c.review_by!)} (${daysLeft(left(c.review_by!))})`).join(", ")}</p> : null;
}

export function AfterResults({ data, current, chosen }: { data: Data; current: Scope; chosen?: string }) {
  // Only a subject with an answer script: an absence has none.
  const courses = data.semesters.flatMap(s => s.courses), written = courses.filter(c => c.external_marks !== null), course = written.find(c => c.id === chosen);
  if (!written.length) return null;
  const rows = course ? gains(courses, course.id, course.external_marks) : [], hidden = course && <input type="hidden" name="result" value={course.try_id} />;
  return <section className="panel stack" aria-labelledby="after-title" id="after">
    <h2 id="after-title">Not happy with a result?</h2>
    <p>You can apply for a <strong>photocopy</strong> of your answer script and for a <strong>revaluation</strong>, through your college and before the last date. Papers with multiple choice answers cannot be revalued.</p>
    <p className="meta">As in <a href={REVALUATION_NOTICE.href}>VTU&rsquo;s notice of {REVALUATION_NOTICE.posted}</a>. Each exam has its own notice with its own dates and fees. Ask the exam section how the marks are decided after a revaluation.</p>
    <form method="get" action="/results#after" className="row">
      <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
      <label>Subject<select name="subject" required defaultValue={course?.id ?? ""}><option value="" disabled>Choose</option>
        {written.map(c => <option key={c.id} value={c.id}>{c.course_code} · {c.letter}</option>)}</select></label>
      <button className="button secondary">See what more marks change</button>
    </form>
    {course && <>
      <h3>{course.course_code}: {course.external_marks} of 50 in the exam, grade {course.letter}</h3>
      {rows.length ? <table className={marks.sheet} aria-label={`What more exam marks change in ${course.course_code}`}>
        <thead><tr><th scope="col">If the exam marks go up by</th><th scope="col">Exam</th><th scope="col">Grade</th><th scope="col">SGPA, semester {course.semester}</th><th scope="col">CGPA</th></tr></thead>
        <tbody>{rows.map(g => <tr key={g.more}>
          <th scope="row">{g.more} {g.more === 1 ? "mark" : "marks"}</th><td data-label="Exam" className={marks.num}>{g.exam} / 50</td>
          <td data-label="Grade" className={marks.num}>{g.letter}{g.passed && !course.passed ? " (pass)" : ""}</td>
          <td data-label={`SGPA, semester ${course.semester}`} className={marks.num}>{g.sgpa?.toFixed(2) ?? "—"}</td><td data-label="CGPA" className={marks.num}>{g.cgpa?.toFixed(2) ?? "—"}</td></tr>)}</tbody>
      </table> : <p>{course.letter === "O" ? "This is already the highest grade." : "More exam marks cannot change this grade."}{course.letter === "F" ? " Your internal marks are too low." : ""}</p>}
      <div className={styles.cards}>
        <div className={styles.card}><ActionForm action={resultsAction} context={current} operation="review-date" label="Save date">{hidden}
          <label>Last date in the notice<input name="last_day" type="date" min={collegeDay()} defaultValue={course.review_by ?? undefined} /><small>It shows at the top of this page until the day passes. Save it empty to remove it.</small></label></ActionForm></div>
        <div className={styles.card}><ActionForm action={resultsAction} context={current} operation="review-marks" label="Save new marks">{hidden}
          <label>Exam marks after the revaluation (of 50)<input name="external_marks" type="number" inputMode="numeric" min={0} max={50} step={1} required /><small>They replace the {course.external_marks} you typed.</small></label></ActionForm></div>
      </div>
    </>}
  </section>;
}
