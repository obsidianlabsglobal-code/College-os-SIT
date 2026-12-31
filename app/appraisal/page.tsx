import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../chrome";
import { DoneNotice } from "../done-notice";
import { Field } from "../field";
import { ActionForm } from "../forms";
import { PageHeader } from "../page-header";
import { Framed, PageFrame } from "../skeleton";
import { appraisalAction } from "../actions/appraisal";
import { academicYears, alsoTeaches, appraisalList, appraisalSwitch, factsMark, kindFact, MAX_TARGETS, myAppraisal, myYears, OFF, openAppraisal, targetKinds, usualYear, whoOpenedAppraisal, yearOf,
  type Appraisal, type Step, type Switch, type Years } from "../../lib/appraisal";
import { viewerLocale } from "../../lib/locale-format";
import { account, scope, workspaceQuery, workspaces, type Scope } from "../../lib/scope";
import { yearLabel } from "../../lib/teaching-year";
import { Sheet, wordBoxes, type Days } from "./sheet";
import styles from "./appraisal.module.css";

export const metadata = { title: "Yearly appraisal" };

const done = { saved: "Saved. Only you can see it until you send it.", sent: "Sent to your head of department. You can take it back until they have read it.", sent_principal: "Sent to the principal. You can take it back until they have read it.",
  taken_back: "Taken back. Change what you want and send it again.", with_principal: "Approved. It is with the principal now.", accepted: "Accepted. The teacher is told.", returned: "Sent back to the teacher with your comment.",
  on: "Turned on. Teachers can now write their year.", off: "Turned off. Nobody can open an appraisal now, and nothing was deleted." };

export default async function AppraisalPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const [user, current] = await Promise.all([account(), scope(params.institution, params.role)]);
  // Null for the office and everybody else with no part in it: the page is not there for them.
  const state = await appraisalSwitch(current);
  const workspace = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role);
  if (!state || !workspace) notFound();
  const query = workspaceQuery(current), locale = viewerLocale(), f: Days = { day: at => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: workspace.timezone }).format(at),
    date: iso => new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`)) };
  const years = await academicYears(current.institution), teacher = current.role === "faculty";
  const opened = params.open && state.on ? teacher ? await yearOf(current, params.open) : await openAppraisal(current, params.open) : undefined;
  if (opened === null) notFound();
  const asked = Number(params.year), year = typeof opened === "number" ? opened : Number.isInteger(asked) && asked >= 2000 && asked <= years.current ? asked : usualYear(years);
  const one = typeof opened === "object" ? opened : null;
  return <Chrome user={user} current={current} section="/appraisal"><div className={styles.page}>
    <PageHeader title={one ? one.teacher : "Yearly appraisal"} parent={one ? { href: `/appraisal?${query}&year=${one.year}`, label: "Yearly appraisal" } : { href: `/?${query}`, label: "Today" }}
      context={!state.on ? undefined : one ? `Yearly appraisal ${yearLabel(one.year)}` : teacher ? "Your year in numbers, in your words, and what comes next." : "Where each teacher's year stands."} />
    <DoneNotice done={params.done} messages={done} />
    {!state.on ? current.role === "principal" ? <TurnOn current={current} state={state} /> : <p className="empty-state">{OFF} Your principal can start them.</p>
      : <Framed fallback={<PageFrame label="Loading appraisals" shape={teacher ? "form-list" : "table"} />}>
        {one ? <><Decide a={one} current={current} /><Sheet a={one} college={workspace.name} f={f} /></>
          : teacher ? <Mine current={current} year={year} years={years} college={workspace.name} f={f} query={query} /> : <Everyone current={current} year={year} years={years} f={f} query={query} state={state} />}
      </Framed>}
  </div></Chrome>;
}

function TurnOn({ current, state }: { current: Scope; state: Switch }) {
  return <section className="panel stack" aria-labelledby="on-title">
    <h2 id="on-title">Appraisals are off for your college</h2>
    <p>Turning this on gives every teacher one page a year: the numbers College OS already holds about their work, their own words, and targets for the next two years. They send it to their head of department, and then it comes to you.</p>
    <p>Only the teacher, the head of a department they teach in and you can read it. The office cannot. You can turn it off again, and nothing is deleted. Tell your teachers before you start.</p>
    <ActionForm action={appraisalAction} context={current} operation="switch" label="Turn on for the college">
      <input type="hidden" name="on" value="yes" /><input type="hidden" name="revision" value={state.revision} />
    </ActionForm>
  </section>;
}

function YearLinks({ list, year, query }: { list: number[]; year: number; query: string }) {
  return <nav className="status-tabs" aria-label="Year">{list.map(y => <Link key={y} href={`/appraisal?${query}&year=${y}`} aria-current={y === year ? "page" : undefined}>{yearLabel(y)}</Link>)}</nav>;
}
const known = (years: Years, more: number[] = []) => [...new Set([years.current, years.current - 1, ...more])].sort((a, b) => b - a);

// ---- The teacher ----

function Steps({ a }: { a: Appraisal }) {
  const direct = a.state === "draft" ? a.goesTo === "principal" : !a.head && a.state !== "sent";
  const steps = ["You write it", ...direct ? [] : ["Head of department"], "Principal"], at = a.state === "draft" ? 0 : a.state === "sent" ? 1 : a.state === "with_principal" ? steps.length - 1 : steps.length;
  return <ol className={styles.steps} aria-label="Steps">{steps.map((step, n) => <li key={step} aria-current={n === at ? "step" : undefined} data-done={n < at || undefined}>{n + 1}. {step}{n < at && " (done)"}</li>)}</ol>;
}

async function Mine({ current, year, years, college, f, query }: { current: Scope; year: number; years: Years; college: string; f: Days; query: string }) {
  const [a, mine, opened] = await Promise.all([myAppraisal(current, year), myYears(current), whoOpenedAppraisal(current)]);
  const tabs = <YearLinks list={known(years, mine)} year={year} query={query} />;
  if (!a) return <>{tabs}<p className="empty-state">Nothing was written for {yearLabel(year)}.</p></>;
  return <>{tabs}<Steps a={a} />
    {a.state === "draft" ? <Write key={`${a.year}-${a.revision}`} a={a} current={current} f={f} over={years.today > `${a.year + 1}-05-31`} /> : <>
      <section className="panel stack" aria-labelledby="where-title">
        <h2 id="where-title">{a.state === "accepted" ? "Accepted by the principal" : a.withWhom.length ? `With ${a.withWhom.join(" or ")}` : "Nobody can read it now"}</h2>
        <p className="meta">{a.state === "accepted" ? "This year is closed." : a.withWhom.length ? "You get an alert when they answer." : "The person it went to has left that post. Take it back and send it again."}</p>
        {a.canTakeBack && <ActionForm action={appraisalAction} context={current} operation="take-back" label="Take it back" secondary>
          <input type="hidden" name="appraisal" value={a.id!} /><input type="hidden" name="revision" value={a.revision} /></ActionForm>}
        {opened.length > 0 && <details><summary>Who opened your appraisals</summary><ul className={styles.what}>{opened.map((o, n) => <li key={n}>{o.name}, {f.day(o.at)}</li>)}</ul></details>}
      </section>
      <Sheet a={a} college={college} f={f} /></>}
  </>;
}

/** The whole page is one form: save it as often as you like, send it once. */
function Write({ a, current, f, over }: { a: Appraisal; current: Scope; f: Days; over: boolean }) {
  const to = a.goesTo === "head" ? "head of department" : "principal", carried = new Set(a.targets.map(t => t.from));
  const rows = [...a.targets, ...Array.from({ length: Math.min(2, MAX_TARGETS - a.targets.length) }, () => null)];
  return <>
    {a.returned && <section className="panel stack" aria-labelledby="back-title">
      <h2 id="back-title">{a.returned.name} sent it back</h2><p className={styles.words}>{a.returned.comment}</p><p className="meta">{f.day(a.returned.at)}. Change what is needed and send it again.</p></section>}
    <ActionForm action={appraisalAction} context={current} operation="save" label="Save" secondary beside={<button className="button" name="send" value="yes">Send to your {to}</button>}>
      <input type="hidden" name="year" value={a.year} /><input type="hidden" name="revision" value={a.revision} /><input type="hidden" name="seen" value={factsMark(a.facts)} />
      <section className="panel stack" aria-labelledby="did-title">
        <h2 id="did-title">1. What you did this year</h2>
        <p className="meta">As on {f.date(a.asOn)}. College OS fills these in. {over ? "" : "The year runs to 31 May, so they still change. "}They are kept as they are when you send this.</p>
        {a.facts.length ? <ul className={styles.numbers}>{a.facts.map(x => <li key={x.key}>
          <h3>{x.label}</h3><p className={styles.value} data-none={x.value === null || undefined}>{x.value ?? "Nothing recorded"}</p><p className="meta">{x.basis}</p>
          {x.href && <div className={styles.links}><Link href={x.href} aria-label={`See the records: ${x.label}`}>See the records</Link></div>}
          <details open={!!a.notes[x.key]}><summary>{a.notes[x.key] ? "Your note" : "Add a note"}<span className="sr-only"> on {x.label}</span></summary>
            <label><input type="checkbox" name={`wrong-${x.key}`} defaultChecked={a.notes[x.key]?.wrong} /> This number is wrong</label>
            <Field label="Note, or why it is wrong" name={`note-${x.key}`} as="textarea" rows={2} maxLength={300} defaultValue={a.notes[x.key]?.text} /></details>
        </li>)}</ul> : <p className="empty-state">Your classes, attendance, marks and training appear here once they are in College OS.</p>}
      </section>
      <section className="panel stack" aria-labelledby="words-title">
        <h2 id="words-title">2. In your own words</h2>
        <Field label={wordBoxes.teaching} name="word-teaching" as="textarea" rows={4} maxLength={1500} defaultValue={a.words.teaching} hint="What went well, what you tried, what you would change." />
        <Field label={wordBoxes.research} name="word-research" as="textarea" rows={4} maxLength={1500} defaultValue={a.words.research} hint="Papers, projects, reading. Leave it empty if there is none." />
        <Field label={wordBoxes.service} name="word-service" as="textarea" rows={4} maxLength={1500} defaultValue={a.words.service} hint="Committees, events, mentoring, anything you did for others." />
      </section>
      <section className="panel stack" aria-labelledby="next-title">
        <h2 id="next-title">3. Next two years</h2>
        {a.past.length > 0 && <><h3>What became of this year&apos;s targets</h3>{a.past.map(t => {
          const fact = a.facts.find(x => x.key === kindFact[t.kind]);
          return <fieldset key={t.id} className={`${styles.target} ${styles.result}`}><legend>{t.title}: {t.number} {t.kind === "other" ? "" : targetKinds[t.kind].toLowerCase()}</legend>
            <Field label="How many were done" name={`done-${t.id}`} type="number" min={0} max={10000} inputMode="numeric" defaultValue={t.done ?? undefined} hint={fact?.value ? `College OS has: ${fact.value}` : undefined} />
            <Field label="What happened (optional)" name={`how-${t.id}`} maxLength={300} defaultValue={t.note} />
            {!carried.has(t.id) && (t.done === null || t.done < t.number) && a.targets.length < MAX_TARGETS && <label><input type="checkbox" name={`carry-${t.id}`} value={randomUUID()} /> Carry on next year with what is left</label>}
            <input type="hidden" name={`left-${t.id}`} value={t.number} /><input type="hidden" name={`carried-kind-${t.id}`} value={t.kind} /><input type="hidden" name={`carried-title-${t.id}`} value={t.title} />
          </fieldset>; })}</>}
        <h3>Your targets</h3>
        <p className="meta">Name each one and say how many. To remove one, empty its name and its number. Save to get more rows.</p>
        {rows.map((t, n) => <fieldset key={t?.id ?? `new-${n}`} className={styles.target}><legend className="sr-only">Target {n + 1}</legend>
          <input type="hidden" name={`target-id-${n}`} value={t?.id ?? randomUUID()} />{t?.from && <input type="hidden" name={`target-from-${n}`} value={t.from} />}
          <Field label="Target" name={`target-title-${n}`} maxLength={160} defaultValue={t?.title} placeholder={t ? undefined : "For example: a paper on power electronics"} />
          <Field label="Kind" name={`target-kind-${n}`} as="select" defaultValue={t?.kind ?? "papers"}>{Object.entries(targetKinds).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</Field>
          <Field label="How many" name={`target-number-${n}`} type="number" min={1} max={1000} inputMode="numeric" defaultValue={t?.number} />
          <Field label="By the end of" name={`target-year-${n}`} as="select" defaultValue={t?.year ?? a.year + 1}>{[a.year + 1, a.year + 2].map(y => <option key={y} value={y}>{yearLabel(y)}</option>)}</Field>
        </fieldset>)}
      </section>
    </ActionForm>
  </>;
}

// ---- The head and the principal ----

const stepWords: Record<Step, string> = { none: "Not sent yet", returned: "Sent back", sent: "With the head of department", with_principal: "With the principal", accepted: "Accepted" };

function Decide({ a, current }: { a: Appraisal; current: Scope }) {
  const mine = current.role === "hod" ? "sent" : "with_principal";
  if (a.state !== mine) return <p className="meta">{stepWords[a.state === "draft" ? "none" : a.state]}. There is nothing for you to do.</p>;
  const hidden = <><input type="hidden" name="appraisal" value={a.id!} /><input type="hidden" name="revision" value={a.revision} /></>;
  return <section className={`panel stack ${styles.noPrint}`} aria-labelledby="decide-title">
    <h2 id="decide-title">Your answer</h2>
    <p className="meta">Read the page below first. {current.role === "hod" ? "When you approve it, it goes to the principal." : "When you accept it, the year is closed."}</p>
    <div className={styles.decide}>
      <ActionForm action={appraisalAction} context={current} operation="decide" label={current.role === "hod" ? "Approve and send to the principal" : "Accept"}>{hidden}<input type="hidden" name="decision" value="approve" /></ActionForm>
      <details><summary>Send it back</summary>
        <ActionForm action={appraisalAction} context={current} operation="decide" label="Send back to the teacher" secondary>{hidden}<input type="hidden" name="decision" value="return" />
          <Field label="What should change (the teacher reads this)" name="comment" as="textarea" rows={3} missing="Say what should change." required maxLength={1000} /></ActionForm></details>
    </div>
  </section>;
}

async function Everyone({ current, year, years, f, query, state }: { current: Scope; year: number; years: Years; f: Days; query: string; state: Switch }) {
  const [list, teaches] = await Promise.all([appraisalList(current, year), alsoTeaches(current)]);
  if (!list) return null;
  const mine = current.role === "hod" ? "sent" : "with_principal", waiting = list.filter(t => t.step === mine), targets = list.flatMap(t => t.targets.map(x => ({ ...x, teacher: t.teacher })));
  return <><YearLinks list={known(years, [years.current - 2, year])} year={year} query={query} />
    <section className="panel stack" aria-labelledby="steps-title">
      <h2 id="steps-title">{waiting.length ? `${waiting.length} ${waiting.length === 1 ? "waits" : "wait"} for you` : "Nothing waits for you"}</h2>
      {list.length ? <table className={`${styles.table} ${styles.rows}`} aria-label="Teachers and the step each is at">
        <thead><tr><th scope="col">Teacher</th><th scope="col">Department</th><th scope="col">Step</th><th scope="col">Since</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
        <tbody>{[...waiting, ...list.filter(t => t.step !== mine)].map(t => <tr key={t.teacherId}><th scope="row">{t.teacher}</th><td>{t.departments}</td>
          <td><span className="tag" data-tone={t.step === mine ? "attention" : t.step === "accepted" ? "complete" : undefined}>{stepWords[t.step]}</span></td><td>{t.at ? f.day(t.at) : ""}</td>
          <td>{t.id && <Link className={t.step === mine ? "button" : "button secondary"} href={`/appraisal?${query}&open=${t.id}`} aria-label={`Open ${t.teacher}`}>{t.step === mine ? "Read" : "Open"}</Link>}</td></tr>)}</tbody></table>
        : <p className="empty-state">{current.role === "hod" ? "Teachers with a subject in your department appear here. Add them under Class subjects." : "Teachers appear here once the office has added them."}</p>}
    </section>
    <section className="panel stack" aria-labelledby="targets-title">
      <h2 id="targets-title">Targets due in {yearLabel(year)}, and what was done</h2>
      {targets.length ? <table className={`${styles.table} ${styles.rows}`} aria-label="Targets and what was done">
        <thead><tr><th scope="col">Teacher</th><th scope="col">Target</th><th scope="col">Kind</th><th scope="col">Done</th><th scope="col">What happened</th></tr></thead>
        <tbody>{targets.map(t => <tr key={`${t.teacher}-${t.id}`}><th scope="row">{t.teacher}</th><td>{t.title}</td><td data-label="Kind">{targetKinds[t.kind]}</td><td data-label="Done">{t.done === null ? `Not said yet, of ${t.number}` : `${t.done} of ${t.number}`}</td><td>{t.note}</td></tr>)}</tbody></table>
        : <p className="empty-state">Targets a teacher set for this year in an earlier appraisal appear here.</p>}
    </section>
    {teaches && <p><Link href={`/appraisal?institution=${current.institution}&role=faculty`}>Write your own as a teacher</Link></p>}
    {current.role === "principal" && <details className="panel"><summary>Turn appraisals off</summary>
      <p className="meta">Nobody can write or open one while they are off. Nothing is deleted.{state.by && state.changedAt ? ` Turned on by ${state.by}, ${f.day(state.changedAt)}.` : ""}</p>
      <ActionForm action={appraisalAction} context={current} operation="switch" label="Turn off for the college" secondary><input type="hidden" name="on" value="no" /><input type="hidden" name="revision" value={state.revision} /></ActionForm></details>}
  </>;
}
