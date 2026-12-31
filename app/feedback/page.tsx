import Link from "next/link";
import { notFound } from "next/navigation";
import { subjectHue } from "../../lib/areas";
import { feedbackOverview, MIN_ANSWERS, myFeedback, notNow, roundChoices, type ClosedCourse, type OpenCourse, type RoundChoice } from "../../lib/course-feedback";
import { localeDateFormat } from "../../lib/locale-format";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import { feedbackAction } from "../actions/course-feedback";
import { Chrome } from "../chrome";
import { DayField } from "../day-field";
import { DoneNotice } from "../done-notice";
import { ActionForm } from "../forms";
import { PageHeader } from "../page-header";
import { Framed, PageFrame } from "../skeleton";
import styles from "./feedback.module.css";
import { Privacy } from "./privacy";

export const metadata = { title: "Course feedback" };

const about: Partial<Record<Scope["role"], string>> = {
  student: "Tell your teachers how each course is going. Under a minute each, without your name.",
  faculty: "What your students say about each course, without their names.",
  hod: "Ask classes how their courses are going, and read the answers after the last day.",
  principal: "What students say about each course, after each round closes.",
};
const done = { saved: "Saved. Thank you. You can change it until the round closes.", "no-line": "Your answers are saved. The line was left out, because your USN or email was in it.",
  closed: "This round is closed. What you saved before counts.", "taken-back": "Your answers are taken back and deleted.", "not-saved": "This page was out of date, so nothing was saved. Open the course again." };
const shortDay = () => { const f = localeDateFormat({ timeZone: "UTC", day: "numeric", month: "short" }); return (iso: string) => f.format(new Date(`${iso}T00:00:00Z`)); };

export default async function CourseFeedback({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!about[current.role]) notFound();
  return <Chrome user={user} current={current} section="/feedback">
    <PageHeader title="Course feedback" context={about[current.role]} />
    <DoneNotice done={params.done} messages={done} />
    {/* A student can answer without the page's scripts, so their list is part of the first answer. */}
    {current.role === "student" ? <Student current={current} /> : <Framed fallback={<PageFrame label="Loading course feedback" shape="list" />}><Staff current={current} /></Framed>}
  </Chrome>;
}

async function Student({ current }: { current: Scope }) {
  const { courses, changes } = await myFeedback(current), query = workspaceQuery(current), day = shortDay();
  const waiting = courses.filter(c => !c.answered), answered = courses.filter(c => c.answered);
  // An alert about a round opens the page at the first course of it.
  const anchor = (c: { id: string; round: string }) => [...waiting, ...answered].find(x => x.round === c.round)?.id === c.id ? `round-${c.round}` : undefined;
  const until = (c: { closes: string; left: number }) => c.left === 0 ? "closes today" : c.left === 1 ? "closes tomorrow" : `open until ${day(c.closes)}`;
  return <>
    <section className="panel stack" aria-labelledby="ask-title">
      <h2 id="ask-title">{waiting.length ? `${waiting.length} ${waiting.length === 1 ? "course waits" : "courses wait"} for your answer` : "Your courses"}</h2>
      {waiting.length > 0 && <ul className="items">{waiting.map(c => <li key={c.id} id={anchor(c)} className={`row spread ${styles.line}`} data-hue={subjectHue(c.course)}>
        <span><strong>{c.course}</strong><br /><span className="meta">{c.teachers} · {until(c)}</span></span><Link className="button" href={`/feedback/${c.id}?${query}`} aria-label={`Answer about ${c.course}`}>Answer</Link></li>)}</ul>}
      {answered.length > 0 && <ul className="items">{answered.map(c => <li key={c.id} id={anchor(c)} className={`row spread ${styles.line}`} data-hue={subjectHue(c.course)}>
        <span><strong>{c.course}</strong> <span className="tag" data-tone="success">Answered</span><br /><span className="meta">{c.teachers} · {until(c)}</span></span><Link className="button secondary" href={`/feedback/${c.id}?${query}`} aria-label={`Change your answer about ${c.course}`}>Change</Link></li>)}</ul>}
      {!courses.length && <p className="empty-state">Nothing to answer now. When your head of department asks how your courses are going, they show here and you get an alert.</p>}
    </section>
    {changes.length > 0 && <section className="panel stack" aria-labelledby="change-title">
      <h2 id="change-title">What your teachers will change</h2>
      <ul className="items">{changes.map(c => <li key={c.id} className="stack"><strong>{c.course}</strong><span>{c.words}</span><span className="meta">{c.teacher}</span></li>)}</ul>
    </section>}
    <Privacy />
  </>;
}

async function Staff({ current }: { current: Scope }) {
  const head = current.role === "hod";
  const [{ open, closed }, round] = await Promise.all([feedbackOverview(current), head ? roundChoices(current) : null]);
  const query = workspaceQuery(current), day = shortDay(), rounds = [...new Set(open.map(o => o.round))].map(id => open.filter(o => o.round === id));
  const line = (c: ClosedCourse) => <li key={c.id} className={`row spread ${styles.line}`} data-hue={subjectHue(c.course)}>
    <span><strong>{c.course}</strong>, <span className={styles.whole}>{c.section}</span><br /><span className="meta">{current.role === "faculty" ? "" : `${c.teachers} · `}closed {day(c.closes)} · {c.answers} of {c.asked} answered</span></span>
    {c.shown ? <Link className="button secondary" href={`/feedback/${c.id}?${query}`} aria-label={`See the answers about ${c.course}, ${c.section}`}>See answers</Link> : <span className="tag">Too few answers to show</span>}
  </li>;
  return <>
    {rounds.map(list => <Round key={list[0].round} list={list} current={current} day={day} />)}
    {round && <Ask today={round.today} choices={round.choices} current={current} />}
    <section className="panel stack" aria-labelledby="closed-title">
      <h2 id="closed-title">Closed rounds</h2>
      {closed.length ? <><ul className="items">{closed.slice(0, 20).map(line)}</ul>
        {closed.length > 20 && <details><summary className="touch">{closed.length - 20} more</summary><ul className="items">{closed.slice(20).map(line)}</ul></details>}</>
        : <p className="empty-state">{current.role === "faculty" ? "No answers yet. Your head of department opens a round, and what your students say shows here after its last day."
          : head ? "No answers yet. Open a round, and the answers show here after its last day." : "No answers yet. Each head of department opens rounds, and the answers show here after the last day."}</p>}
    </section>
    <Privacy />
  </>;
}

function Round({ list, current, day }: { list: OpenCourse[]; current: Scope; day: (iso: string) => string }) {
  const [first] = list, id = `round-${first.round}`;
  return <section className="panel stack" aria-labelledby={id}>
    <h2 id={id}>{first.started ? `Students are answering until ${day(first.closes)}` : `Opens on ${day(first.opens)}, until ${day(first.closes)}`}</h2>
    <p className="meta">Nobody sees an answer before the round closes.</p>
    <ul className="items">{list.map(c => <li key={c.id} className={`row spread ${styles.line}`} data-hue={subjectHue(c.course)}><span><strong>{c.course}</strong>, <span className={styles.whole}>{c.section}</span>{current.role !== "faculty" && <><br /><span className="meta">{c.teachers}</span></>}</span>
      {c.answered !== null && first.started && <span className="tag">{c.answered} of {c.asked} answered</span>}</li>)}</ul>
    {current.role === "hod" && <ActionForm action={feedbackAction} context={current} operation="stop" label="Stop this round" secondary confirmationTitle="Stop this round?" confirmationLabel="Stop and delete"
      confirmation="The answers so far are deleted and nobody sees them. This cannot be undone."><input type="hidden" name="round" value={first.round} /></ActionForm>}
  </section>;
}

function Ask({ today, choices, current }: { today: string; choices: RoundChoice[]; current: Scope }) {
  const later = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const day = shortDay(), sections = [...new Map(choices.map(c => [c.section_id, c.section]))], can = choices.some(c => !notNow(c));
  return <section className="panel stack" aria-labelledby="open-title">
    <h2 id="open-title">Ask for feedback</h2>
    {!choices.length ? <p className="empty-state">No courses this semester yet. They show here once your department has class subjects.</p>
      : !can ? <p className="empty-state">Every course has a round open now, or cannot be asked: it needs a teacher and at least {MIN_ANSWERS} students.</p>
      : <ActionForm action={feedbackAction} context={current} operation="open" label="Open the round">
        <p>Each student answers five questions about each course you tick.</p>
        {sections.map(([id, section]) => <fieldset key={id} className={styles.pick}><legend>{section}</legend>
          {choices.filter(c => c.section_id === id && !notNow(c)).length > 1 && <label><input type="checkbox" name="class" value={id} /><strong>Every course of {section}</strong></label>}
          {choices.filter(c => c.section_id === id).map(c => { const no = notNow(c); return <label key={c.id}><input type="checkbox" name="course" value={c.id} disabled={!!no} />
            <span>{c.course} <span className="meta">{no ? `(${no})` : `${c.teachers}, ${c.students} students${c.last ? `, last asked until ${day(c.last)}` : ""}`}</span></span></label>; })}
        </fieldset>)}
        <DayField label="First day" name="opens" required start={today} days={[{ iso: today, label: "Today" }, { iso: later(1), label: "Tomorrow" }]} />
        <DayField label="Last day" name="closes" required start={later(6)} days={[{ iso: later(4), label: "5 days" }, { iso: later(6), label: "A week" }, { iso: later(13), label: "Two weeks" }]} />
      </ActionForm>}
  </section>;
}
