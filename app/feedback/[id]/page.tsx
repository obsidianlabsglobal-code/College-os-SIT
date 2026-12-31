import { notFound } from "next/navigation";
import { subjectHue } from "../../../lib/areas";
import { CHANGE_MAX, feedbackForm, feedbackResult, MIN_ANSWERS, questions, WORDS_MAX, type CourseResult, type OwnForm } from "../../../lib/course-feedback";
import { localeDateFormat } from "../../../lib/locale-format";
import { account, scope, workspaceQuery, type Scope } from "../../../lib/scope";
import { answerFeedbackAction, feedbackAction } from "../../actions/course-feedback";
import { Chrome } from "../../chrome";
import { DoneNotice } from "../../done-notice";
import { Meter } from "../../experience/design-charts";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import styles from "../feedback.module.css";
import { Privacy } from "../privacy";

export const metadata = { title: "Feedback on one course" };

export default async function OneCourse({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ id }, query, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(query.institution, query.role);
  const form = current.role === "student" ? await feedbackForm(current, id) : null, result = current.role === "student" ? null : await feedbackResult(current, id);
  const course = form ?? result;
  if (!course) notFound();
  const f = localeDateFormat({ timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }), day = (iso: string) => f.format(new Date(`${iso}T00:00:00Z`));
  return <Chrome user={user} current={current} section="/feedback" title={course.course}>
    <PageHeader title={course.course} parent={{ href: `/feedback?${workspaceQuery(current)}`, label: "Course feedback" }}
      context={form ? `${course.teachers} · open until ${day(course.closes)}` : `${course.section} · ${course.teachers} · closed ${day(course.closes)} · ${result!.answers} of ${result!.asked} answered`} />
    {form && <DoneNotice done={query.done} messages={{ next: "Saved. This is the next one.", missing: "Nothing was saved. Choose one answer for each question." }} />}
    {form ? <Answer form={form} current={current} /> : <Result result={result!} current={current} day={day} />}
    <Privacy />
  </Chrome>;
}

function Answer({ form, current }: { form: OwnForm; current: Scope }) {
  const context = <><input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} /><input type="hidden" name="course" value={form.id} /></>;
  return <>
    <section className="panel stack" aria-labelledby="answer-title">
      <h2 id="answer-title">{form.answers ? "Change your answers" : "How is it going?"}</h2>
      <form action={answerFeedbackAction} className="form" autoComplete="off">{context}
        {questions.map((q, n) => <fieldset key={q.key} className={styles.question}><legend>{q.ask}</legend>
          <div className={styles.choices}>{q.choices.map((label, c) => <label key={label} className={styles.choice}><input type="radio" name={q.key} value={c + 1} required defaultChecked={form.answers?.[n] === c + 1} />{label}</label>)}</div>
        </fieldset>)}
        <label>One thing to keep, one thing to change (optional)<input name="words" maxLength={WORDS_MAX} defaultValue={form.words} aria-describedby="words-hint" /></label>
        <p id="words-hint" className="meta">Your teacher reads this word for word. Do not name anyone, yourself included.</p>
        <div className="row"><button className="button" name="operation" value="answer">{form.answers ? "Save the change" : "Save my answers"}</button></div>
      </form>
    </section>
    {form.answers && <details className="panel"><summary className="touch">Take my answers back</summary>
      <form action={answerFeedbackAction} className="form">{context}<p>They are deleted, and you do not count. You can answer again until the round closes.</p><button className="button secondary" name="operation" value="take-back">Take back and delete</button></form>
    </details>}
  </>;
}

function Result({ result, current, day }: { result: CourseResult; current: Scope; day: (iso: string) => string }) {
  if (!result.shown) return <section className="panel stack" aria-labelledby="few-title"><h2 id="few-title">Too few answers to show</h2>
    <p className="empty-state">Fewer than {MIN_ANSWERS} students answered, so the answers were deleted without anyone reading them.</p></section>;
  const hue = subjectHue(result.course);
  return <>
    <section className="panel stack" aria-labelledby="said-title">
      <h2 id="said-title">What students said</h2>
      <p className="meta">{result.before ? `Beside it, the round that closed ${day(result.before.closes)} (${result.before.section}, ${result.before.answers} answers).` : "This is the first round of this course, so there is nothing to compare with yet."}</p>
      {result.questions.map(q => <section key={q.key} className={`stack ${styles.asked}`} aria-labelledby={`q-${q.key}`}>
        <h3 id={`q-${q.key}`}>{q.ask}</h3>
        <p><strong>{q.good}%</strong> said {q.choices.filter(c => c.good).map(c => c.label.toLowerCase()).join(" or ")}{q.before !== null && <span className="meta"> · {q.before}% last time</span>}</p>
        <ul className={styles.shares}>{q.choices.map(c => <li key={c.label}><span>{c.label}</span><Meter value={c.percent} max={100} label={`${c.label}: ${c.percent}%`} hue={hue} /><b>{c.percent}%</b></li>)}</ul>
      </section>)}
    </section>
    <section className="panel stack" aria-labelledby="lines-title">
      <h2 id="lines-title">One thing to keep, one thing to change</h2>
      {result.lines.length ? <><p className="meta">Every line that students wrote, in a mixed order.</p><ul className={styles.lines}>{result.lines.map((words, n) => <li key={n}>{words}</li>)}</ul></>
        : <p className="empty-state">Nobody wrote a line this time.</p>}
    </section>
    <section className="panel stack" aria-labelledby="change-title">
      <h2 id="change-title">{result.mayReply ? "What I will change" : "What the teacher will change"}</h2>
      {result.mayReply ? <>
        <p>One line back to your class, with your name. Students answer again when they see that it helped.</p>
        <ActionForm action={feedbackAction} context={current} operation="reply" label={result.change ? "Save the change" : "Tell the class"} secondary={!!result.change}>
          <input type="hidden" name="course" value={result.id} />
          <label>What I will change<textarea key={result.change} name="words" required maxLength={CHANGE_MAX} rows={3} defaultValue={result.change ?? ""} placeholder="For example: I will solve two old exam questions at the end of each unit." /></label>
        </ActionForm></> : result.change ? <p>{result.change}</p> : <p className="empty-state">The teacher has not written a line to the class yet.</p>}
    </section>
  </>;
}
