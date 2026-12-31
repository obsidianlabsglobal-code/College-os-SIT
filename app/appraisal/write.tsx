import { randomUUID } from "node:crypto";
import Link from "next/link";
import { appraisalAction } from "../actions/appraisal";
import { Field } from "../field";
import { ActionForm } from "../forms";
import { factsMark, kindFact, MAX_TARGETS, targetKinds, type Appraisal } from "../../lib/appraisal";
import type { Scope } from "../../lib/scope";
import { yearLabel } from "../../lib/teaching-year";
import { wordBoxes, type Days } from "./sheet";
import styles from "./appraisal.module.css";

/** The whole page is one form: save it as often as you like, send it once. */
export function Write({ a, current, f, over }: { a: Appraisal; current: Scope; f: Days; over: boolean }) {
  const to = a.goesTo === "head" ? "head of department" : "principal", carried = new Set(a.targets.map(t => t.from));
  const rows = [...a.targets, ...Array.from({ length: Math.min(2, MAX_TARGETS - a.targets.length) }, () => null)];
  const known = a.facts.filter(x => x.value !== null), none = a.facts.filter(x => x.value === null);
  const number = (x: Appraisal["facts"][number]) => <li key={x.key}>
    <h3>{x.label}</h3><p className={styles.value} data-none={x.value === null || undefined}>{x.value ?? "Nothing recorded"}</p><p className="meta">{x.basis}</p>
    <div className={styles.links}>{x.href && <Link href={x.href} aria-label={`See the records: ${x.label}`}>See the records</Link>}
      <details open={!!a.notes[x.key]}><summary>{a.notes[x.key] ? "Your note" : "Add a note"}<span className="sr-only"> on {x.label}</span></summary>
        <label><input type="checkbox" name={`wrong-${x.key}`} defaultChecked={a.notes[x.key]?.wrong} /> This number is wrong</label>
        <Field label="Note, or why it is wrong" name={`note-${x.key}`} as="textarea" rows={2} maxLength={300} defaultValue={a.notes[x.key]?.text} /></details></div>
  </li>;
  return <>
    {a.returned && <section className="panel stack" aria-labelledby="back-title">
      <h2 id="back-title">{a.returned.name} sent it back</h2><p className={styles.words}>{a.returned.comment}</p><p className="meta">{f.day(a.returned.at)}. Change what is needed and send it again.</p></section>}
    <ActionForm action={appraisalAction} context={current} operation="save" label="Save" secondary beside={<button className="button" name="send" value="yes">Send to your {to}</button>}>
      <input type="hidden" name="year" value={a.year} /><input type="hidden" name="revision" value={a.revision} /><input type="hidden" name="seen" value={factsMark(a.facts)} />
      <section className="panel stack" aria-labelledby="did-title">
        <h2 id="did-title">1. What you did this year</h2>
        <p className="meta">As on {f.date(a.asOn)}. College OS fills these in. {over ? "" : "The year runs to 31 May, so they still change. "}They are kept as they are when you send this.</p>
        {known.length > 0 && <ul className={styles.numbers}>{known.map(number)}</ul>}
        {none.length > 0 && <details open={!known.length || none.some(x => a.notes[x.key])}><summary>{known.length ? `Nothing recorded for ${none.length} more` : "Nothing is recorded for this year yet"}</summary><ul className={styles.numbers}>{none.map(number)}</ul></details>}
        {!a.facts.length && <p className="empty-state">Your classes, attendance, marks and training appear here once they are in College OS.</p>}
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
          return <fieldset key={t.id} className={`${styles.target} ${styles.result}`}><legend>{t.title}: {t.number} {t.kind === "other" ? "" : targetKinds[t.kind].toLowerCase().slice(0, t.number === 1 ? -1 : undefined)}</legend>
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
