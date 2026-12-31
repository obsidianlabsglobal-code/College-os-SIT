import type { Appraisal } from "../../lib/appraisal";
import { targetKinds } from "../../lib/appraisal";
import { yearLabel } from "../../lib/teaching-year";
import { PrintButton } from "../mentoring/print-button";
import styles from "./appraisal.module.css";

export const wordBoxes = { teaching: "Teaching", research: "Research", service: "Department and college work" } as const;
export type Days = { day: (at: Date) => string; date: (iso: string) => string };

/** One sent appraisal as it is read and printed: the numbers as they were kept, the teacher's words, targets, and who read it. */
export function Sheet({ a, college, f }: { a: Appraisal; college: string; f: Days }) {
  const words = Object.entries(wordBoxes) as [keyof typeof wordBoxes, string][];
  return <div className={styles.sheet}>
    <section className="panel stack" aria-labelledby="sheet-title">
      <h2 id="sheet-title">Yearly appraisal {yearLabel(a.year)}</h2>
      <dl className={styles.who}>
        <div><dt>College</dt><dd>{college}</dd></div>
        <div><dt>Teacher</dt><dd>{a.teacher}</dd></div>
        {a.departments && <div><dt>Department</dt><dd>{a.departments}</dd></div>}
        <div><dt>Year</dt><dd>1 June {a.year} to 31 May {a.year + 1}</dd></div>
      </dl>
      <div className={styles.noPrint}><PrintButton label="Print this form" /></div>
    </section>
    <section className="panel stack" aria-labelledby="sheet-numbers">
      <h2 id="sheet-numbers">1. What {a.teacher} did this year</h2>
      <p className="meta">Numbers from College OS, as on {f.date(a.asOn)}. They were kept when this was sent and do not change.</p>
      {a.facts.length ? <table className={`${styles.table} ${styles.rows}`}>
        <thead><tr><th scope="col">What</th><th scope="col">Number</th><th scope="col">Counted from</th></tr></thead>
        <tbody>{a.facts.map(x => <tr key={x.key}><th scope="row">{x.label}</th>
          <td>{x.value ?? "Nothing recorded"}{a.notes[x.key] && <span className={styles.note}><strong>{a.notes[x.key].wrong ? "The teacher says this is wrong: " : "Note: "}</strong>{a.notes[x.key].text}</span>}</td>
          <td>{x.basis}{x.items.length > 0 && <details className={`${styles.noPrint} folds`}><summary>See each one</summary><ul className={styles.what}>{x.items.map((i, n) => <li key={n}>{i.title}{i.detail && `, ${i.detail}`}</li>)}</ul></details>}</td>
        </tr>)}</tbody></table> : <p className="empty-state">College OS had no numbers for this year.</p>}
    </section>
    <section className="panel stack" aria-labelledby="sheet-words">
      <h2 id="sheet-words">2. In their own words</h2>
      {words.map(([key, label]) => <div key={key}><h3>{label}</h3><p className={styles.words}>{a.words[key] || "Nothing written."}</p></div>)}
    </section>
    <section className="panel stack" aria-labelledby="sheet-targets">
      <h2 id="sheet-targets">3. Targets</h2>
      {a.past.length > 0 && <><h3>Due this year</h3><table className={`${styles.table} ${styles.rows}`}>
        <thead><tr><th scope="col">Target</th><th scope="col">Kind</th><th scope="col">Done</th><th scope="col">What happened</th></tr></thead>
        <tbody>{a.past.map(t => <tr key={t.id}><th scope="row">{t.title}</th><td data-label="Kind">{targetKinds[t.kind]}</td><td data-label="Done">{t.done === null ? `Not said, of ${t.number}` : `${t.done} of ${t.number}`}</td><td>{t.note}</td></tr>)}</tbody></table></>}
      <h3>Next two years</h3>
      {a.targets.length ? <table className={`${styles.table} ${styles.rows}`}>
        <thead><tr><th scope="col">Target</th><th scope="col">Kind</th><th scope="col">How many</th><th scope="col">Year</th></tr></thead>
        <tbody>{[...a.targets].sort((x, y) => x.year - y.year).map(t => <tr key={t.id}><th scope="row">{t.title}</th><td data-label="Kind">{targetKinds[t.kind]}</td><td data-label="How many">{t.number}</td><td data-label="Year">{yearLabel(t.year)}</td></tr>)}</tbody></table>
        : <p className="empty-state">No targets were set.</p>}
    </section>
    <section className="panel stack" aria-labelledby="sheet-sign">
      <h2 id="sheet-sign">Sent and read</h2>
      <div className={styles.sign}>
        <div>Teacher<br /><strong>{a.teacher}</strong>{a.sentAt && <><br />Sent {f.day(a.sentAt)}</>}</div>
        <div>Head of department<br />{a.head ? <><strong>{a.head.name}</strong><br />Approved {f.day(a.head.at)}</> : a.state === "sent" ? "Not approved yet" : "Went straight to the principal"}</div>
        <div>Principal<br />{a.principal ? <><strong>{a.principal.name}</strong><br />Accepted {f.day(a.principal.at)}</> : "Not accepted yet"}</div>
      </div>
      <p className={`meta ${styles.printOnly}`}>Printed {f.day(new Date())}.</p>
    </section>
  </div>;
}
