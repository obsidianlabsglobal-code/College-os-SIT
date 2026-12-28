"use client";

import { startTransition, useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import type { ClassPlan, LeaveReason, MovePlan } from "../../../lib/semester-move";
import type { Scope } from "../../../lib/scope";
import { semesterMoveAction, type MoveState } from "../../actions/semester";
import { useClientReady } from "../../experience/use-client-ready";
import styles from "./semester.module.css";

// The steps of one move: one step on screen at a time, all in one form. The last step shows what the server says will change;
// the second button sends that answer's fingerprint back, so what is confirmed is what was read.

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function MoveSteps({ context, steps, labels, reasons }: { context: Pick<Scope, "institution" | "role">; steps: { title: string; body: ReactNode }[];
  labels: { last: string; first: string }; reasons: Record<LeaveReason, string> }) {
  const ready = useClientReady();
  const [at, setAt] = useState(0);
  const [state, send, pending] = useActionState<MoveState, FormData>(semesterMoveAction, {});
  const [hidden, setHidden] = useState<MoveState | null>(null);  // an answer the person went back from
  const form = useRef<HTMLFormElement>(null), heading = useRef<HTMLHeadingElement>(null), moved = useRef(false);
  const plan = state === hidden ? undefined : state.plan, error = state === hidden ? undefined : state.error;
  const last = steps.length;
  useEffect(() => { if (moved.current) heading.current?.focus(); }, [at, plan]);

  const go = (to: number) => { moved.current = true; setAt(to); };
  const submit = (seen?: string) => {
    const data = new FormData(form.current!);
    if (seen) data.set("seen", seen);
    startTransition(() => send(data));
  };
  const next = () => {
    const fields = [...form.current!.querySelectorAll<HTMLInputElement>(`[data-step="${at}"] :is(input,select,textarea)`)];
    const wrong = fields.find(field => !field.checkValidity());
    if (wrong) { wrong.reportValidity(); return; }
    if (at === last - 1) submit();
    go(at + 1);
  };
  const back = () => { setHidden(state); go(at - 1); };

  return <form ref={form} className={`panel ${styles.flow}`} noValidate aria-busy={pending} onSubmit={event => { event.preventDefault(); if (at < last) next(); }}>
    <input type="hidden" name="institution" value={context.institution} /><input type="hidden" name="role" value={context.role} />
    <ol className={styles.progress} aria-label="Steps">{[...steps.map(s => s.title), "Check and move"].map((title, n) =>
      <li key={title} data-state={n < at ? "done" : n === at ? "now" : "later"} aria-current={n === at ? "step" : undefined}><span aria-hidden="true">{n + 1}</span><b>{title}</b></li>)}</ol>
    <fieldset className={styles.fields} disabled={!ready || pending}>
      {steps.map((step, n) => <section key={step.title} data-step={n} hidden={n !== at} className="stack" aria-labelledby={`step-${n}`}>
        <h2 id={`step-${n}`} tabIndex={-1} ref={n === at ? heading : undefined}>{step.title}</h2>{step.body}
      </section>)}
      {at === last && <section className="stack" aria-labelledby="step-check">
        <h2 id="step-check" tabIndex={-1} ref={heading}>{plan ? "This is what will change" : "Check and move"}</h2>
        {pending && !plan && <p role="status">Working out what will change. Nothing is saved yet.</p>}
        {plan && <Plan plan={plan} labels={labels} reasons={reasons} />}
      </section>}
      {error && at === last && <p className="error" role="alert">{error}</p>}
      <div className={styles.buttons}>
        {at > 0 && <button type="button" className="button secondary" onClick={back}>Back</button>}
        {at < last ? <button type="button" className="button" onClick={next}>{at === last - 1 ? "Check what will change" : "Next"}</button>
          : plan ? <button type="button" className="button" onClick={() => submit(plan.seen)}>{pending ? "Moving…" : `Move ${plan.classes.length === 1 ? plan.classes[0].name : `${plan.classes.length} classes`} to ${plan.term}`}</button>
          : error && <button type="button" className="button" onClick={() => submit()}>Check again</button>}
      </div>
    </fieldset>
  </form>;
}

const date = (day: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

function Plan({ plan, labels, reasons }: { plan: MovePlan; labels: { last: string; first: string }; reasons: Record<LeaveReason, string> }) {
  return <>
    <dl className={styles.dates}>
      <div><dt>{labels.last}</dt><dd>{date(plan.last_day)}</dd></div>
      <div><dt>{labels.first}</dt><dd>{date(plan.first_day)}</dd></div>
      <div><dt>New term</dt><dd>{plan.term}</dd></div>
    </dl>
    {plan.classes.map(c => <ClassCard key={c.section} plan={c} last={date(plan.last_day)} reasons={reasons} />)}
    <p className="meta">Marks, attendance corrections, exam eligibility, seating and results of the old term stay open. Students and teachers get no alert for each class.</p>
  </>;
}

function ClassCard({ plan: c, last, reasons }: { plan: ClassPlan; last: string; reasons: Record<LeaveReason, string> }) {
  const open = c.subjects.filter(s => !s.teachers.length).length;
  return <article className={styles.plan} aria-label={c.name}>
    <h3>{c.name}</h3>
    <p className="meta">{c.from} to {c.to}{c.new_term ? " (a new term is added)" : ""}</p>
    <ul className={styles.facts}>
      <li><strong>{plural(c.subjects.length, "new subject")}</strong>
        <ul className={styles.subjects}>{c.subjects.map(s => <li key={s.name}>{s.name}{s.code && <> <span className="meta">{s.code}</span></>}
          {s.teachers.length > 0 && <span className="meta"> · {s.teachers.join(", ")}</span>}</li>)}</ul>
        {open > 0 && <span className="meta">{open === c.subjects.length ? "No teachers yet" : `${plural(open, "subject")} without a teacher`}. You can choose them on Class subjects after the move.</span>}</li>
      <li><strong>{plural(c.moving, "student")} {c.moving === 1 ? "goes" : "go"} on</strong></li>
      {c.left_out.length > 0 && <li><strong>{plural(c.left_out.length, "student")} left out</strong><ul className={styles.subjects}>{c.left_out.map(s => <li key={s.name}>{s.name} <span className="meta">· {reasons[s.reason]}</span></li>)}</ul></li>}
      {c.semester && <li><strong>{plural(c.semester.changed, "profile")} {c.semester.changed === 1 ? "changes" : "change"} from semester {c.semester.from} to {c.semester.to}</strong>
        {c.semester.unmatched.length > 0 && <><span className="meta">{plural(c.semester.unmatched.length, "student")} {c.semester.unmatched.length === 1 ? "goes" : "go"} on, but the profile does not say semester {c.semester.from}, so it stays as it is:</span>
          <ul className={styles.subjects}>{c.semester.unmatched.map((s, n) => <li key={n}>{s.name} <span className="meta">· {s.semester ? `semester ${s.semester}` : "no semester recorded"}</span></li>)}</ul></>}</li>}
      {c.cancelled + c.drafts > 0 ? <li><strong>{plural(c.cancelled, "timetable class", "timetable classes")} after {last} {c.cancelled === 1 ? "is" : "are"} cancelled</strong>
        {c.drafts > 0 && <span className="meta">{plural(c.drafts, "draft class", "draft classes")} not published yet {c.drafts === 1 ? "is" : "are"} removed.</span>}</li>
        : <li>No timetable classes after {last} to cancel.</li>}
      {c.still > 0 && <li>{plural(c.still, "old class", "old classes")} up to {last} {c.still === 1 ? "is" : "are"} still held as planned.</li>}
      {c.kept > 0 && <li>{plural(c.kept, "class", "classes")} after {last} {c.kept === 1 ? "stays" : "stay"}, because attendance was already recorded.</li>}
      {c.retired.length > 0 && <li><strong>Old {c.retired.length === 1 ? "subject" : "subjects"} retired:</strong> {c.retired.join(", ")}. The records stay readable.</li>}
      {c.waiting > 0 && <li>{plural(c.waiting, "student")} still {c.waiting === 1 ? "waits" : "wait"} for approval. Approved after the move, they join {c.to}.</li>}
    </ul>
  </article>;
}

type Person = { id: string; name: string; usn: string | null };
/** Everyone goes on; the office looks up the few who do not and gives a reason for each. */
export function LeaveOut({ section, name, students, reasons }: { section: string; name: string; students: Person[]; reasons: Record<LeaveReason, string> }) {
  const [out, setOut] = useState<{ person: Person; reason: string }[]>([]), [typed, setTyped] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const wanted = typed.trim().toLowerCase();
  const found = wanted.length < 2 ? [] : students.filter(s => !out.some(o => o.person.id === s.id) && `${s.usn ?? ""} ${s.name}`.toLowerCase().includes(wanted));
  const add = (person: Person) => { setOut([...out, { person, reason: "" }]); setTyped(""); search.current?.focus(); };
  return <div className="stack">
    <p role="status"><strong>{plural(students.length - out.length, "student")}</strong> of {name} {students.length - out.length === 1 ? "goes" : "go"} on.</p>
    <label>Leave someone out <span className="hint">Type part of the name or USN</span>
      <input ref={search} type="search" autoComplete="off" value={typed} onChange={event => setTyped(event.target.value)} onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); if (found.length === 1) add(found[0]); } }} /></label>
    {wanted.length > 1 && (found.length ? <ul className={styles.found} aria-label={`Matching students of ${name}`}>{found.slice(0, 8).map(s => <li key={s.id}>
      <button type="button" className="button secondary" onClick={() => add(s)}>Leave out {s.name}{s.usn && <span className="meta">{s.usn}</span>}</button></li>)}
      {found.length > 8 && <li className="meta">{found.length - 8} more. Type more of the name.</li>}</ul>
      : <p className="meta">No student of {name} matches.</p>)}
    {out.length > 0 && <ul className={styles.out} aria-label={`Left out of ${name}`}>{out.map(({ person, reason }) => <li key={person.id}>
      <strong>{person.name}</strong>{person.usn && <span className="meta">{person.usn}</span>}
      <input type="hidden" name={`leave:${section}`} value={person.id} />
      <label>Reason<select name={`reason:${section}:${person.id}`} required value={reason} onChange={event => setOut(out.map(o => o.person.id === person.id ? { ...o, reason: event.target.value } : o))}>
        <option value="">Choose a reason</option>{Object.entries(reasons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>Note{reason === "other" ? "" : " (optional)"}<input name={`note:${section}:${person.id}`} maxLength={200} required={reason === "other"} autoComplete="off" /></label>
      <button type="button" className="button secondary" onClick={() => setOut(out.filter(o => o.person.id !== person.id))}>Goes on after all<span className="sr-only">: {person.name}</span></button>
    </li>)}</ul>}
    <details className="sheet"><summary className="touch">See all {plural(students.length, "student")}</summary>
      <ul className={styles.names}>{students.map(s => <li key={s.id}>{s.name}{s.usn && <span className="meta"> · {s.usn}</span>}</li>)}</ul></details>
  </div>;
}
