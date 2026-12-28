"use client";

import { useCallback, useEffect, useState } from "react";
import { internalMarksAction, type MarksState } from "../actions/internal-marks";
import type { Scope } from "../../lib/scope";
import { Field } from "../field";
import { ActionForm } from "../forms";
import { GridKeys } from "./grid-keys";
import { PublishButton } from "./publish-button";
import styles from "./marks.module.css";

export type MarkRow = { id: string; name: string; usn: string | null; /** The saved mark as text, empty when there is none. */ saved: string; /** Earlier values and reasons. */ trail: string[] };
type Typed = { value: string; /** What the box held when the teacher started changing it. */ was: string; remove?: boolean };

/**
 * The marks grid. Only the boxes a teacher changed are sent, each with what it held before, so an old page cannot undo a colleague's
 * marks (lib/internal-marks.ts). A mark somebody else changed first stays, and both values are shown for the teacher to choose.
 */
export function MarksForm({ context, offering, assessment, test, max, start, published, rows, label, seen, hint }: { context: Pick<Scope, "institution" | "role">; offering: string;
  assessment: string | null; /** The open test's name, null for a new one. */ test: string | null; max: number | null; start?: { name: string; max?: number; from?: string }; published: boolean; rows: MarkRow[];
  /** The class. */ label: string; /** What was saved when the page was opened (lib/internal-marks.ts, marksFingerprint). */ seen: string; hint: string }) {
  const [typed, setTyped] = useState<Record<string, Typed>>({});
  const [clashes, setClashes] = useState<NonNullable<MarksState["conflicts"]>>([]);
  const settled = useCallback((state: MarksState) => {
    if (state.error) return;
    const left = state.conflicts ?? [];
    setClashes(left);
    setTyped(now => Object.fromEntries(left.flatMap(c => now[c.student] ? [[c.student, now[c.student]]] : [])));
  }, []);
  const saved = new Map(rows.map(r => [r.id, r.saved])), changed = Object.entries(typed).filter(([, t]) => t.value.trim() !== t.was || t.remove);
  const set = (id: string, value: string) => setTyped(now => ({ ...now, [id]: { value, was: now[id]?.was ?? saved.get(id) ?? "" } }));
  const choose = (clash: typeof clashes[number], mine: boolean) => {
    setClashes(list => list.filter(c => c !== clash));
    setTyped(({ [clash.student]: old, ...rest }) => mine ? { ...rest, [clash.student]: { value: clash.mine, was: clash.theirs, remove: old?.remove } } : rest);
  };
  // Marks that were typed but not saved are easy to lose with the back button.
  const waiting = changed.length > 0;
  useEffect(() => {
    if (!waiting) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", ask);
    return () => removeEventListener("beforeunload", ask);
  }, [waiting]);
  return <>
    <ActionForm action={internalMarksAction} context={context} operation={assessment ? "marks-save" : "marks-start"} once={!assessment} onSettled={settled}
      label={published ? "Save corrections" : "Save marks"} secondary={!published} submissionDisabled={clashes.length > 0}
      beside={published || clashes.length > 0 ? undefined : <PublishButton name={test} max={max} label={label} seen={seen} waiting={waiting}
        rows={rows.map(r => ({ id: r.id, name: r.name, value: typed[r.id]?.remove ? "" : typed[r.id]?.value.trim() || r.saved }))} />}>
      <input type="hidden" name="offering" value={offering} />
      {assessment ? <input type="hidden" name="assessment" value={assessment} /> : <>
        <div className={styles.test}>
          <Field label="Test name" name="name" missing="Give the test a name, for example IA-1." required maxLength={60} defaultValue={start?.name} placeholder="IA-1" />
          <Field label="Out of (maximum marks)" name="max_marks" missing="Say how many marks the test is out of." type="number" inputMode="numeric" min={1} max={200} required defaultValue={start?.max}
            hint={start?.max && start.from ? `${start.max} is suggested, ${start.from}. Change it if this test is different.` : undefined} />
        </div>
        <details><summary>Weight and date (optional)</summary><div className={styles.test}>
          <Field label="Weight in internal marks, %" name="weight" type="number" inputMode="numeric" min={1} max={100} />
          <Field label="Date held" name="held_on" type="date" /></div></details>
      </>}
      {changed.map(([id, t]) => <span key={id} hidden><input type="hidden" name={`w:${id}`} value={t.was} />{t.remove && <input type="hidden" name={`x:${id}`} value="yes" />}</span>)}
      <p className="meta" id="entry-hint">{hint}</p>
      <GridKeys>
        <table className={`${styles.sheet} ${styles.entrySheet}`} aria-label={`${test ?? "New test"} marks for ${label}`}>
          <thead><tr><th scope="col">USN</th><th scope="col">Student</th><th scope="col">Marks</th>{published && <th scope="col">Changes</th>}</tr></thead>
          <tbody>{rows.map(row => {
            const now = typed[row.id], value = now?.value ?? row.saved, clash = clashes.find(c => c.student === row.id), dirty = !!now && (now.value.trim() !== now.was || !!now.remove);
            return <tr key={row.id} data-clash={clash ? "" : undefined}>
              <td data-label="USN" className={styles.num}>{row.usn ?? "Not recorded"}</td>
              <th scope="row">{row.name}</th>
              <td className={styles.entry}>
                <div className={styles.box}>
                  <Field label={<span className="sr-only">Marks for {row.name}</span>} name={dirty ? `m:${row.id}` : `same:${row.id}`} className={styles.cell} data-cell value={value} inputMode="decimal"
                    enterKeyHint="next" autoComplete="off" maxLength={6} aria-label={`Marks for ${row.name}`} disabled={!!clash} onChange={event => set(row.id, event.target.value)} />
                  <button type="button" className={styles.absent} aria-pressed={/^(ab|absent)$/i.test(value.trim())} aria-label={`${row.name} was absent`} disabled={!!clash}
                    onClick={() => set(row.id, /^(ab|absent)$/i.test(value.trim()) ? "" : "AB")}>Absent</button>
                </div>
                {clash && <div className={styles.clash} role="group" aria-label={`Two marks for ${row.name}`}>
                  <p>{clash.theirs ? <>{clash.by ?? "Another teacher"} saved <strong>{clash.theirs}</strong> after you opened this page.</> : "Another teacher took this mark away after you opened this page."} {clash.mine ? <>You typed <strong>{clash.mine}</strong>.</> : "You asked to remove it."}</p>
                  <button type="button" className="button secondary" onClick={() => choose(clash, false)}>{clash.theirs ? `Keep ${clash.theirs}` : "Leave it empty"}</button>
                  <button type="button" className="button secondary" onClick={() => choose(clash, true)}>{clash.mine ? `Use my ${clash.mine}` : "Remove it"}</button>
                </div>}
                {!clash && dirty && now.was && !now.value.trim() && (published ? <p className="meta">The published mark {now.was} stays. Type the right mark to correct it.</p>
                  : now.remove ? <p className="meta">{now.was} is removed when you save. <button type="button" className={styles.plainButton} onClick={() => setTyped(({ [row.id]: gone, ...rest }) => (void gone, rest))}>Keep it</button></p>
                  : <p className="meta">The saved mark {now.was} stays. <button type="button" className={styles.plainButton} onClick={() => setTyped(t => ({ ...t, [row.id]: { ...t[row.id], remove: true } }))}>Remove it</button></p>)}
              </td>
              {published && <td data-label="Changes" className={styles.changes}>{row.trail.length ? <ul className={styles.trail}>{row.trail.map(line => <li key={line}>{line}</li>)}</ul> : <span className="meta">None</span>}</td>}
            </tr>;
          })}</tbody>
        </table>
      </GridKeys>
      {published && <Field label="Reason for correction (needed when changing a published mark)" name="reason" maxLength={300} />}
      {clashes.length > 0 && <p className="meta">Choose a mark for {clashes.length === 1 ? "the student" : `the ${clashes.length} students`} shown above, then save.</p>}
    </ActionForm>
  </>;
}
