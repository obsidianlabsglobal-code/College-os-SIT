"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { confirmation, calledAs, countMarks, countWords, exceptions, fullMarks, nameRoom, parseRollEntry, rollNumber, sameMarks, settleKept, studentLabel, type Mark, type Marks } from "../../lib/roll-entry";
import { twelveHourFormat } from "../../lib/time-format";
import type { Scope } from "../../lib/scope";
import { draftKey } from "../experience/ui-kit";
import { useClientReady } from "../experience/use-client-ready";
import { Icon } from "../experience/workspace-icon";
import { rollSheetAction, type RollAnswer } from "./actions";
import styles from "./roll-sheet.module.css";

// The class roll sheet (28 Dec). Everyone starts as present, the teacher taps who is absent (or types their roll numbers),
// checks the numbers and names once, and saves. Nothing is saved before that check. Unsent marks stay on this phone, for
// this teacher and this class only, until they are saved or the teacher signs out (same store as other drafts, ui-kit).

export type RollLearner = { student: string; name: string; usn?: string | null; status: Mark | null; bus_excused: boolean | null };
export type RollSheetProps = {
  current: Pick<Scope, "institution" | "account">;
  session: string; revision: number; learners: RollLearner[]; correction: boolean;
  /** "Circuits · Section A" and "Mon 28 Dec, 10:00": repeated on the check step, so the wrong class is noticed. */
  title: string; when: string;
  /** The next class that waits for attendance, offered after saving. */
  next: { href: string; /** "Next class: ", or that it is over and still has no attendance. */ lead: string; label: string; more: number } | null;
  /** Class details (bus delays, the class message) and the teacher's home. */
  detailsHref?: string; homeHref: string; selfHref: string;
  headingLevel?: 2 | 3;
};

const markWord: Record<Mark, string> = { present: "Present", absent: "Absent", late: "Late", "late-manual": "Late" };
const KEEP_DAYS = 7;
type Kept = { at: number; revision: number; marks: Marks; reason: string };
function readKept(key: string | null): Kept | null {
  try {
    const found = key ? JSON.parse(localStorage.getItem(key) ?? "null") as Kept | null : null;
    if (!found) return null;
    if (typeof found.marks === "object" && found.marks && Date.now() - found.at < KEEP_DAYS * 86_400_000) return found;
    forgetKept(key);
  } catch { /* storage blocked, or a broken entry: start from the saved record */ }
  return null;
}
function writeKept(key: string | null, value: Omit<Kept, "at">) {
  try { if (key) localStorage.setItem(key, JSON.stringify({ ...value, at: Date.now() })); } catch { /* blocked or full: the marks still live on this screen */ }
}
function forgetKept(key: string | null) { try { if (key) localStorage.removeItem(key); } catch { /* blocked */ } }

export function RollSheet(props: RollSheetProps) {
  const [posted, formAction] = useActionState<RollAnswer | null, FormData>(rollSheetAction, null);
  const [answer, setAnswer] = useState<RollAnswer | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const latest = answer ?? posted;
  if (latest?.kind === "saved" && !correcting) return <Saved {...props} answer={latest} onCorrect={() => setCorrecting(true)} />;
  // A new revision, a changed class list or a form sent before the page's scripts loaded starts a fresh sheet from what the server knows.
  return <Editor key={`${props.session}:${props.revision}:${posted?.at ?? 0}:${props.learners.map(l => l.student).join()}`} {...props} posted={posted?.kind === "saved" ? null : posted}
    formAction={formAction} onSaved={saved => { setCorrecting(false); setAnswer(saved); }} />;
}

function Saved({ answer, next, detailsHref, homeHref, selfHref, title, headingLevel = 2, onCorrect }: RollSheetProps & { answer: RollAnswer & { kind: "saved" }; onCorrect: () => void }) {
  const Heading = `h${headingLevel}` as const;
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useEffect(() => heading.current?.focus(), []);
  return <section className={styles.saved} aria-labelledby={id}>
    <span className={styles.tick} aria-hidden="true">✓</span>
    <div role="status">
      <Heading id={id} ref={heading} tabIndex={-1}>Attendance saved</Heading>
      <p><strong>{countWords(answer.counts)}</strong> · {title}</p>
      {answer.already && <p className="meta">It was already saved with these same marks. Nothing was saved twice.</p>}
    </div>
    <div className={styles.savedLinks}>
      {next ? <Link className={`button nx-main ${styles.next}`} href={next.href}><span>{next.lead}</span><span>{next.label}</span><Icon name="arrow" size={20} /></Link> : <Link className="button" href={homeHref}>Back to Today</Link>}
      <a className="button secondary" href={selfHref} onClick={event => { event.preventDefault(); onCorrect(); }}>Correct a mark</a>
      {detailsHref && <Link className="button secondary" href={detailsHref}>Class details</Link>}
    </div>
    <p className="meta">{next ? next.more ? `${next.more + 1} classes still wait for attendance.` : "One class still waits for attendance." : "No other class waits for attendance."}</p>
  </section>;
}

function Editor({ current, session, revision, learners, correction, title, when, selfHref, headingLevel = 2, posted, formAction, onSaved }: RollSheetProps & {
  posted: Exclude<RollAnswer, { kind: "saved" }> | null; formAction: (form: FormData) => void; onSaved: (answer: RollAnswer) => void }) {
  const Heading = `h${headingLevel}` as const;
  const ready = useClientReady(), router = useRouter(), id = useId();
  const [base] = useState(() => fullMarks(learners, Object.fromEntries(learners.map(l => [l.student, l.status ?? undefined]))));
  const [marks, setMarks] = useState<Marks>(() => posted ? fullMarks(learners, posted.marks) : base);
  const [history, setHistory] = useState<{ marks: Marks; what: string }[]>([]);
  const [reason, setReason] = useState(posted?.reason ?? "");
  // The students shown on the check step stay listed while it is open, so changing one to Present does not move the others.
  const [listed, setListed] = useState<string[] | null>(() => posted && posted.kind !== "edit" && !(posted.kind === "refused" && posted.stale)
    ? learners.filter(l => (posted.marks[l.student] ?? "present") !== "present").map(l => l.student) : null);
  const [numbers, setNumbers] = useState("");
  const [entryProblems, setEntryProblems] = useState<string[]>([]);
  const [find, setFind] = useState("");
  const [said, setSaid] = useState("");
  const [kept, setKept] = useState<(Kept & { stale: boolean }) | null>(null);
  const [problem, setProblem] = useState<{ message: string; stale?: boolean; href?: string } | null>(() => posted && "message" in posted && posted.message
    ? { message: posted.message, stale: posted.kind === "refused" && posted.stale } : posted?.kind === "signed-out" ? { message: signedOut, href: posted.href } : null);
  const [armed, setArmed] = useState(false);
  const [saving, setSaving] = useState<"no" | "yes" | "slow">("no");
  const form = useRef<HTMLFormElement>(null), dialog = useRef<HTMLDialogElement>(null), checkHeading = useRef<HTMLHeadingElement>(null);
  const entry = useRef<HTMLInputElement>(null), busy = useRef(false);
  const key = draftKey(["roll", current.institution, current.account, session]);

  const keep = (next: Marks, words = reason) => sameMarks(next, base) && !words ? forgetKept(key)
    : writeKept(key, { revision, marks: exceptions(next), reason: words });
  const change = (next: Marks, what: string) => {
    if (sameMarks(next, marks)) return;
    setHistory(previous => [...previous.slice(-49), { marks, what }]);
    setMarks(next);
    keep(next);
    setSaid(`${what}. ${countWords(countMarks(next))}.`);
  };
  const mark = (student: string, value: Mark) => change({ ...marks, [student]: value },
    `${calledAs(learners.find(l => l.student === student)!)}, ${markWord[value].toLowerCase()}`);

  // Once, when the sheet opens: bring back unsent marks from this phone, and ticks made before the page's scripts loaded.
  useEffect(() => {
    const ticked = new Map(Array.from(form.current?.querySelectorAll<HTMLInputElement>("input[name=absent]") ?? []).map(box => [box.value, box.checked]));
    const found = readKept(key);
    queueMicrotask(() => {
      let next = marks;
      const settled = found && !posted ? settleKept(found, { revision, marks: base }) : null;
      if (settled?.action === "forget") forgetKept(key);
      if (settled?.action === "restore") { next = settled.marks; setReason(found!.reason ?? ""); setKept({ ...found!, stale: false }); }
      if (settled?.action === "ask") setKept({ ...found!, stale: true });
      for (const [student, on] of ticked) if (on !== (marks[student] === "absent")) next = { ...next, [student]: on ? "absent" : "present" };
      if (!sameMarks(next, marks)) { setMarks(next); if (settled?.action !== "ask") keep(next, found?.reason ?? ""); }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per opened sheet; the parent's key starts a new one
  }, []);

  const checking = listed !== null;
  useEffect(() => {
    const sheet = dialog.current;
    if (!ready || !sheet) return;
    if (!checking) { if (sheet.open) sheet.close(); return; }
    if (!sheet.open) { sheet.showModal(); checkHeading.current?.focus(); }
    // Save stays off for a moment, so the second half of a double tap on Review cannot land on it.
    const timer = setTimeout(() => setArmed(true), 600);
    return () => { clearTimeout(timer); setArmed(false); };
  }, [checking, ready]);

  /** Marks the roll numbers in the box as absent; what is not certain stays in the box with a reason. */
  const applyNumbers = () => {
    const read = parseRollEntry(numbers, learners);
    const next = { ...marks, ...Object.fromEntries(read.matched.map(student => [student, "absent" as const])) };
    if (read.matched.length) {
      const names = read.matched.map(student => calledAs(learners.find(l => l.student === student)!)).join(", ");
      if (sameMarks(next, marks)) setSaid(`${names} already absent.`); else change(next, `${names}, absent`);
    }
    setNumbers(read.rest.join(", "));
    setEntryProblems(read.problems);
    if (read.problems.length) entry.current?.focus();
    return { next, clear: !read.problems.length };
  };
  /** A tap on a student. It also settles a typed number that fitted several students, this one among them. */
  const tap = (student: string, absent: boolean) => {
    mark(student, absent ? "absent" : "present");
    if (!absent || !entryProblems.length) return;
    const left = parseRollEntry(numbers, learners).rest.filter(part => !parseRollEntry(part, learners.filter(l => l.student === student)).matched.length).join(", ");
    setNumbers(left);
    setEntryProblems(parseRollEntry(left, learners).problems);
  };
  const check = () => {
    const { next, clear } = numbers.trim() ? applyNumbers() : { next: marks, clear: true };
    if (!clear) return;
    setProblem(null);
    setListed(learners.filter(l => next[l.student] !== "present").map(l => l.student));
  };
  const save = () => {
    if (busy.current || !armed) return;
    busy.current = true;
    const data = new FormData();
    for (const [name, value] of Object.entries({ institution: current.institution, session, revision: String(revision), reason, step: "save", confirmed: confirmation(countMarks(marks)) })) data.set(name, value);
    for (const student of Object.keys(marks)) data.append("roll", student);
    for (const [student, value] of Object.entries(exceptions(marks))) data.set(`mark:${student}`, value);
    setProblem(null);
    setSaving("yes");
    const slow = setTimeout(() => setSaving("slow"), 8000);
    startTransition(async () => {
      let answer: RollAnswer | null = null;
      try { answer = await rollSheetAction(null, data); } catch { /* no answer: offline, or the app was updated meanwhile */ }
      clearTimeout(slow);
      busy.current = false;
      startTransition(() => {
        setSaving("no");
        if (answer?.kind === "saved") { forgetKept(key); onSaved(answer); return; }
        keep(marks);
        setProblem(!answer ? { message: "No answer from the college server, so this may not be saved yet. Your marks are kept on this phone. Check your internet and press Save again. Nothing is saved twice." }
          : answer.kind === "signed-out" ? { message: signedOut, href: answer.href }
          : answer.kind === "refused" ? { message: answer.message, stale: answer.stale }
          : { message: answer.message ?? "Check the numbers again before saving." });
      });
    });
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const step = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
    if (step === "save") save(); else if (step === "edit") setListed(null); else if (!checking) check();
  };

  const counts = countMarks(marks), dirty = !sameMarks(marks, base);
  const wanted = find.normalize("NFKC").trim().toLocaleLowerCase();
  const visible = wanted ? learners.filter(l => `${l.name} ${l.usn ?? ""}`.normalize("NFKC").toLocaleLowerCase().includes(wanted)) : learners;
  const changed = learners.filter(l => marks[l.student] !== base[l.student]);
  const clock = (at: number) => twelveHourFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(at));
  const problemNote = problem && <div className={styles.problem} role="alert"><p>{problem.message}</p>
    {problem.stale && <a className="button secondary" href={selfHref} onClick={event => { event.preventDefault(); setListed(null); router.refresh(); }}>Load the latest</a>}
    {/* A plain link: signing in is a new page, and the marks wait on this phone. */}
    {problem.href && <a className="button secondary" href={problem.href}>Sign in again</a>}</div>;

  const review = checking && <>
    <p className={styles.checkClass}>{title}<span> · {when}</span></p>
    <h2 id={`${id}-check`} ref={checkHeading} tabIndex={-1} aria-live="polite">{counts.absent || counts.late ? countWords(counts) : `Everyone is present: all ${counts.present}`}</h2>
    <p className="meta" id={`${id}-note`}>{correction ? "Check the changes, give a reason, then save the correction." : "Nothing is saved until you press Save."}</p>
    {problemNote}
    {listed.length > 0 && <ul className={styles.checkList} aria-label="Students not marked present">{learners.filter(l => listed.includes(l.student)).map(l => {
      const value = marks[l.student], late = value === "late" || value === "late-manual";
      return <li key={l.student} data-mark={late ? "late" : value}>
        <fieldset><legend>{calledAs(l)}{l.usn && <small> · {l.usn}</small>}</legend>
          <div className={styles.choices}>{(["absent", "late", "present"] as const).map(option => <label key={option}>
            <input type="radio" name={`mark:${l.student}`} value={option} checked={option === "late" ? late : value === option} onChange={() => mark(l.student, option)} />
            <span>{option === "late" ? "Arrived late" : markWord[option]}</span></label>)}</div>
          {late && <label className={styles.override}><input type="checkbox" name={`manual:${l.student}`} checked={value === "late-manual"}
            onChange={event => mark(l.student, event.target.checked ? "late-manual" : "late")} />Count as late even with a bus delay</label>}
          {l.bus_excused && value === "late" && <small className="meta">Bus delay excuse</small>}
        </fieldset></li>; })}</ul>}
    {correction && <div className={styles.changes}>
      {changed.length > 0 && <><h3>What changes</h3><ul>{changed.map(l => <li key={l.student}>{calledAs(l)}: {markWord[base[l.student]].toLowerCase()} to {markWord[marks[l.student]].toLowerCase()}
        {base[l.student] !== marks[l.student] && markWord[base[l.student]] === markWord[marks[l.student]] ? ", bus delay choice changed" : ""}</li>)}</ul></>}
      {ready && !changed.length && <p>No mark is different from the saved record yet.</p>}
      <label>Correction reason<input name="reason" value={reason} maxLength={500} required onChange={event => { setReason(event.target.value); keep(marks, event.target.value); }}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} /></label>
      {ready && <div className={styles.reasons} role="group" aria-label="Common reasons">{["Arrived after roll call", "Marked by mistake", "Checked the register"].map(words =>
        <button key={words} type="button" className="button secondary" onClick={() => { setReason(words); keep(marks, words); }}>{words}</button>)}</div>}
    </div>}
    <div className={styles.checkActions}>
      {/* First in order, so the Enter key goes back to the list and never saves. */}
      <button name="step" value="edit" formNoValidate className="button secondary" disabled={saving !== "no"}>{correction ? "Back to the list" : "Change marks"}</button>
      <button name="step" value="save" className={`button ${styles.save}`} disabled={ready && (!armed || saving !== "no" || (correction && !changed.length))}>
        {saving !== "no" ? "Saving…" : correction ? "Save correction" : `Save ${countWords(counts)}`}</button>
    </div>
    <p className={styles.slow} role="status">{saving === "slow" ? "Still saving. The connection is slow. Your marks are kept on this phone, so you can also refresh this page to check." : ""}</p>
    <input type="hidden" name="confirmed" value={confirmation(counts)} />
  </>;

  // Without JavaScript the check step comes back from the server and stands in for the list; with it, it is a sheet over the list.
  const inPlace = checking && !ready;
  return <section className={styles.sheet} aria-labelledby={id}>
    <form ref={form} action={formAction} onSubmit={submit} data-keeps-unsent={ready || undefined} autoComplete="off" aria-busy={saving !== "no"}>
      <input type="hidden" name="institution" value={current.institution} />
      <input type="hidden" name="session" value={session} />
      <input type="hidden" name="revision" value={revision} />
      {learners.map(l => <input key={l.student} type="hidden" name="roll" value={l.student} />)}
      {!checking && learners.filter(l => marks[l.student].startsWith("late")).map(l => <input key={l.student} type="hidden" name={`mark:${l.student}`} value={marks[l.student]} />)}
      <div className={styles.intro}>
        <Heading id={id}>{correction ? "Correct recorded attendance" : "Take class attendance"}</Heading>
        {!inPlace && <p>{correction ? dirty ? "The list shows your changes to the saved record." : "This is the saved record. Tap a student to change the mark." : "Everyone starts as present. Tap who is absent."}</p>}
      </div>
      {!checking && problemNote}
      {kept && <div className={styles.kept} role="status" data-stale={kept.stale || undefined}>
        {kept.stale ? <>
          <p><strong>{correction ? "Attendance for this class was saved after you marked it." : "This class changed after you marked it."}</strong> Your unsaved marks from {clock(kept.at)} are
            still on this phone: {notPresent(learners, kept.marks) || "everyone present"}. The list below shows the saved record.</p>
          <div><button type="button" className="button secondary" onClick={() => { change(fullMarks(learners, kept.marks), "Your marks are on the list"); setKept(null); }}>Use my marks</button>
            <button type="button" className="button secondary" onClick={() => { keep(marks); setKept(null); }}>Forget them</button></div>
        </> : <>
          <p><strong>Not saved yet.</strong> Your marks from {clock(kept.at)} were kept on this phone and are back on the list.</p>
          <div><button type="button" className="button secondary" onClick={() => { setKept(null); setReason(""); setHistory([]); setMarks(base); forgetKept(key); setSaid("Marks cleared."); }}>Start again</button></div>
        </>}
      </div>}
      {!inPlace && <>
        <div className={styles.entry}>
          <label htmlFor={`${id}-numbers`}>Absent roll numbers</label>
          <div><input ref={entry} id={`${id}-numbers`} name="numbers" type="text" inputMode="decimal" enterKeyHint="done" placeholder="4, 17, 23" value={numbers} maxLength={400}
              aria-describedby={`${id}-hint`} aria-invalid={entryProblems.length > 0 || undefined}
              onChange={event => { setNumbers(event.target.value); setEntryProblems([]); }}
              onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); if (numbers.trim()) applyNumbers(); } }} />
            {ready && <button type="button" className="button secondary" disabled={!numbers.trim()} onClick={applyNumbers}>Mark absent</button>}</div>
          <p className="meta" id={`${id}-hint`}>The last digits are enough, with a space or comma between.</p>
          <div role="alert">{entryProblems.map(words => <p key={words} className={styles.entryProblem}>{words}</p>)}</div>
        </div>
        {visible.length ? <ul className={styles.roll} aria-label={`${learners.length} students`}>{visible.map(l => {
          const value = marks[l.student], state = value === "late-manual" ? "late" : value, number = rollNumber(l.usn);
          return <li key={l.student}><label className={styles.tile} data-mark={state}>
            <input type="checkbox" name="absent" value={l.student} checked={value === "absent"} onChange={event => tap(l.student, event.target.checked)}
              onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); tap(l.student, value !== "absent"); } }}
              aria-label={`${number === null ? "" : `${number}, `}${studentLabel(l)}, absent${state === "late" ? " (now marked late)" : ""}`} />
            <span className={styles.number} aria-hidden="true"><b>{number ?? "–"}</b><i>{state === "present" ? "✓" : markWord[value]}</i></span>
            <span className={styles.who} data-room={nameRoom(l)} aria-hidden="true"><b>{studentLabel(l)}</b>{l.usn ? l.name.trim() && <small>{l.usn}</small> : <small>No USN yet</small>}</span>
          </label></li>; })}</ul> : <p className="empty-state">No student matches “{find.trim()}”.</p>}
        {ready && <details className={styles.more}><summary>Find a name, or mark everyone</summary>
          <label>Find a student<input type="search" value={find} onChange={event => setFind(event.target.value)} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} placeholder="Name or USN" /></label>
          <p className="meta" role="status">{wanted ? `${visible.length} of ${learners.length} students shown` : ""}</p>
          <div><button type="button" className="button secondary" onClick={() => change(fullMarks(learners, {}), "Everyone present")}>Mark everyone present</button>
            <button type="button" className="button secondary" onClick={() => change(fullMarks(learners, Object.fromEntries(learners.map(l => [l.student, "absent" as const]))), "Everyone absent")}>Mark everyone absent</button></div>
          <p className="meta">This covers the whole class, also students the search hides. It does not save.</p></details>}
        <div className={styles.bar}>
          {ready && <button type="button" className={styles.undo} disabled={!history.length} aria-label={history.length ? `Undo: ${history.at(-1)!.what}` : "Undo"}
            onClick={() => { const last = history.at(-1)!; setMarks(last.marks); keep(last.marks); setHistory(history.slice(0, -1)); setSaid(`Undone. ${countWords(countMarks(last.marks))}.`); }}>
            <span aria-hidden="true">↶</span>Undo</button>}
          <p className={styles.count}>{ready ? <><strong>{countWords(counts)}</strong><small>{correction && !dirty ? "As saved" : "Not saved yet"}</small></> : <strong>{learners.length} students</strong>}</p>
          <button name="step" value="review" className="button">Review</button>
        </div>
      </>}
      <p className="sr-only" role="status">{said}</p>
      {inPlace ? <div className={styles.check} role="group" aria-labelledby={`${id}-check`}>{review}</div>
        : ready && <dialog ref={dialog} className={styles.check} aria-labelledby={`${id}-check`} aria-describedby={`${id}-note`}
          onCancel={event => { if (busy.current) event.preventDefault(); }} onClose={() => setListed(null)}>{review}</dialog>}
    </form>
  </section>;
}

const signedOut = "You were signed out, so nothing was saved. Your marks are kept on this phone. Sign in again, then open this class to save them.";
const notPresent = (learners: RollLearner[], marks: Marks) => learners.filter(l => (marks[l.student] ?? "present") !== "present")
  .map(l => `${calledAs(l)} ${markWord[marks[l.student]].toLowerCase()}`).join(", ");
