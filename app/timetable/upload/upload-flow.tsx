"use client";

import { wallTime } from "../../../lib/time-format";
import Link from "next/link";
import { startTransition, useActionState, useMemo, useState } from "react";
import { entryProblems, norm, PENDING, pendingName, type ClassContext, type Draft, type DraftCell, type DraftEntry } from "../../../lib/timetable-draft";
import { weekdays, type Period } from "../../../lib/timetable-periods";
import { readTimetableFile, saveTimetableUpload, type ReadState, type UploadState } from "./actions";
import styles from "./upload.module.css";
import { orLost } from "../../../lib/lost-answer";

type Props = {
  context: { institution: string; role: string };
  section: { id: string; name: string };
  classContext: ClassContext;
  saver: boolean;
  accept: string;
  photoReader: boolean;
  template: string;
  grid: string;
  /** A teacher's waiting upload, opened by the office, principal or HOD. */
  waiting?: { id: string; draft: Draft; uploader: string };
};

const clockText = (t: string) => wallTime(t);

export function UploadFlow({ context, section, classContext, saver, accept, photoReader, template, grid, waiting }: Props) {
  const [read, readFile, reading] = useActionState(orLost(readTimetableFile, true), {} as ReadState);
  const [saved, save, saving] = useActionState(orLost(saveTimetableUpload, false), {} as UploadState);
  const [draft, setDraft] = useState<Draft | null>(waiting?.draft ?? null);
  const [file, setFile] = useState<File | null>(null);
  // A newly read file replaces the draft (adjusting state while rendering, React's pattern for following a changed value).
  const [lastRead, setLastRead] = useState(read);
  if (read !== lastRead) { setLastRead(read); if (read.draft) setDraft(read.draft); }

  const periods = draft && draft.useFilePeriods && draft.filePeriods ? draft.filePeriods : (draft?.periods ?? classContext.periods);
  const classPeriods = periods.filter(p => p.kind === "class");
  const counts = useMemo(() => {
    if (!draft) return { ready: 0, open: 0, left: 0 };
    let ready = 0, open = 0, left = 0;
    for (const cell of draft.cells) for (const e of cell.entries) {
      if (e.skip) left++; else if (entryProblems(e, cell, draft).length) open++; else ready++;
    }
    return { ready, open, left };
  }, [draft]);

  const update = (cellIndex: number, entryIndex: number, change: Partial<DraftEntry>) => setDraft(d => d && ({ ...d,
    cells: d.cells.map((c, i) => i !== cellIndex ? c : { ...c, entries: c.entries.map((e, j) => j !== entryIndex ? e : { ...e, ...change }) }) }));
  const setSpan = (cellIndex: number, span: number) => setDraft(d => d && ({ ...d, cells: d.cells.map((c, i) => i === cellIndex ? { ...c, span } : c) }));
  const leaveOutOpen = () => setDraft(d => d && ({ ...d, cells: d.cells.map(c => ({ ...c, entries: c.entries.map(e => entryProblems(e, c, d).length ? { ...e, skip: true } : e) })) }));
  const pickSubject = (cellIndex: number, entryIndex: number, value: string, text: string) => {
    if (value === "make") {
      const key = `name:${norm(text)}`;
      setDraft(d => d && ({ ...d, subjects: d.subjects.some(s => s.key === key) ? d.subjects : [...d.subjects, { key, code: null, name: text.slice(0, 120), teachers: [], add: true }],
        cells: d.cells.map((c, i) => i !== cellIndex ? c : { ...c, entries: c.entries.map((e, j) => j !== entryIndex ? e : { ...e, subject: `new:${key}`, skip: false }) }) }));
    } else if (value === "skip") update(cellIndex, entryIndex, { skip: true });
    else {
      // The subject's only teacher comes with it, unless the file or the person already named one.
      const entry = draft?.cells[cellIndex].entries[entryIndex], only = classContext.subjects.find(s => s.id === value)?.teachers;
      update(cellIndex, entryIndex, { subject: value, skip: false, ...(only?.length === 1 && !entry?.teacher && !entry?.teacherHint ? { teacher: only[0].id } : {}) });
    }
  };

  const subjectName = (value: string) => value.startsWith("new:") ? draft?.subjects.find(s => `new:${s.key}` === value)?.name
    : classContext.subjects.find(s => s.id === value)?.name;
  const batchName = (value: string) => value.startsWith("new:") ? draft?.batches.find(b => `new:${b.key}` === value)?.name : classContext.batches.find(b => b.id === value)?.name;

  if (saved.done) return <section className={`panel ${styles.result}`} role="status" aria-live="polite">
    <h2>{saver ? "Timetable saved" : "Sent for checking"}</h2>
    <p>{saved.message}</p>
    <p className={styles.actions}>{saver && <Link className="button" href={grid}>Open the weekly timetable</Link>}
      <a className="button secondary" href="">Upload another file</a></p>
  </section>;

  return <>
    {!draft && <section className={`panel ${styles.step}`} aria-labelledby="choose-file">
      <h2 id="choose-file">Choose the timetable file for {section.name}</h2>
      <p className="meta">Excel, Word, CSV or PDF.{photoReader ? " A clear, straight photo works too." : " Photos can't be read yet: use the file the timetable was made in, or the sample sheet."}
        {" "}Nothing changes until you check it and save.</p>
      <form className="form" onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); startTransition(() => readFile(data)); }}>
        <input type="hidden" name="institution" value={context.institution} />
        <input type="hidden" name="role" value={context.role} />
        <input type="hidden" name="section" value={section.id} />
        <label className={styles.drop}>
          <span className={styles.dropTitle}>{file ? file.name : "Tap to choose a file"}</span>
          <span className="meta">{file ? `${Math.max(1, Math.round(file.size / 1024))} KB` : "Up to 4 MB"}</span>
          <input name="file" type="file" accept={accept} required onChange={e => setFile(e.currentTarget.files?.[0] ?? null)} />
        </label>
        <button className="button" disabled={!file || reading}>{reading ? "Reading the file…" : "Read the file"}</button>
        {read.error && <p className="error" role="alert">{read.error}</p>}
      </form>
      <p className="meta">No file yet? <a href={template} download>Download the sample sheet</a> for {section.name}, fill it in, and upload it here.</p>
    </section>}

    {draft && <>
      <section className={`panel ${styles.step}`} aria-labelledby="check-title">
        <div className={styles.checkHead}>
          <div>
            <h2 id="check-title">Check {section.name}&apos;s week</h2>
            <p className="meta">{waiting ? `Sent by ${waiting.uploader} · ` : ""}From {draft.fileName}{draft.tables.length > 1 ? ` · ${draft.tables[draft.table]}` : ""}</p>
          </div>
          {!waiting && <button type="button" className="button secondary" onClick={() => { setDraft(null); setFile(null); }}>Choose another file</button>}
        </div>
        <ul className={styles.summary} aria-label="What was read">
          <li data-tone="good"><strong>{counts.ready}</strong> classes ready</li>
          <li data-tone={counts.open ? "warn" : "good"}><strong>{counts.open}</strong> need a choice</li>
          {counts.left > 0 && <li><strong>{counts.left}</strong> left out</li>}
        </ul>
        {read.photo && <p className={styles.note}>This was read from a photo. Check every class against the paper before you save.</p>}
        {draft.notes.filter(n => !/period times/i.test(n)).map(n => <p key={n} className={styles.note}>{n}</p>)}
        {counts.open > 0 && <p className={styles.fix}>Classes marked <span className={styles.flag}>Needs a choice</span> are below. Pick the subject or teacher,
          or <button type="button" className={styles.link} onClick={leaveOutOpen}>leave all of them out</button> and add them later on the weekly timetable.</p>}

        {draft.filePeriods && <fieldset className={styles.box}>
          <legend>Period times</legend>
          <p className="meta">The file&apos;s period times are different from the college&apos;s.</p>
          <label className={styles.choice}><input type="radio" name="periods" checked={draft.useFilePeriods} onChange={() => setDraft({ ...draft, useFilePeriods: true })} />
            <span>Use the file&apos;s times for the whole college: {draft.filePeriods.filter(p => p.kind === "class").map(p => `${p.label} ${clockText(p.start)}`).join(", ")}</span></label>
          <label className={styles.choice}><input type="radio" name="periods" checked={!draft.useFilePeriods} onChange={() => setDraft({ ...draft, useFilePeriods: false })} />
            <span>Keep the college&apos;s times and place the classes in order</span></label>
        </fieldset>}

        {draft.subjects.length > 0 && <fieldset className={styles.box}>
          <legend>Subjects {section.name} doesn&apos;t have yet</legend>
          <p className="meta">{saver ? "Ticked subjects are added to the class when you save, with every student of the class." : "The office adds these to the class when they save."}</p>
          {draft.subjects.map(s => <label key={s.key} className={styles.choice}>
            <input type="checkbox" checked={s.add}
              onChange={e => setDraft({ ...draft, subjects: draft.subjects.map(x => x.key === s.key ? { ...x, add: e.currentTarget.checked } : x) })} />
            <span><strong>{s.name}</strong>{s.code ? ` · ${s.code}` : ""}{s.teachers.length ? <span className="meta"> · {s.teachers.join(", ")}</span> : null}</span>
          </label>)}
        </fieldset>}

        {draft.batches.length > 0 && <fieldset className={styles.box}>
          <legend>Lab batches</legend>
          <p className="meta">{section.name} has no batch named {draft.batches.map(b => b.name).join(" or ")}. Ticked batches are made when you save; put students in them later on Lab batches.</p>
          {draft.batches.map(b => <label key={b.key} className={styles.choice}>
            <input type="checkbox" checked={b.add} onChange={e => setDraft({ ...draft, batches: draft.batches.map(x => x.key === b.key ? { ...x, add: e.currentTarget.checked } : x) })} />
            <span>Make batch <strong>{b.name}</strong></span>
          </label>)}
        </fieldset>}

        <label className={styles.roomField}>Classroom for the whole class (optional)
          <input value={draft.room} maxLength={60} onChange={e => setDraft({ ...draft, room: e.currentTarget.value })} placeholder="For example 217" />
        </label>
      </section>

      <section className={`panel ${styles.step}`} aria-labelledby="week-title">
        <h2 id="week-title">The week</h2>
        <div className={styles.days}>
          {[1, 2, 3, 4, 5, 6].map(day => {
            const cells = draft.cells.map((c, i) => ({ c, i })).filter(x => x.c.day === day).sort((a, b) => a.c.slot - b.c.slot);
            if (!cells.length && day === 6) return null;
            return <section key={day} className={styles.day} aria-label={weekdays[day]}>
              <h3>{weekdays[day]}</h3>
              {!cells.length ? <p className="meta">No classes.</p> : <ol className={styles.classes}>
                {cells.map(({ c, i }) => <ClassRow key={i} cell={c} index={i} draft={draft} periods={periods} classPeriods={classPeriods} classContext={classContext}
                  subjectName={subjectName} batchName={batchName} update={update} pickSubject={pickSubject} setSpan={setSpan} />)}
              </ol>}
            </section>;
          })}
        </div>
      </section>

      <section className={`panel ${styles.step}`} aria-labelledby="save-title">
        <h2 id="save-title">{saver ? `Save as ${section.name}'s timetable` : "Send for checking"}</h2>
        <p className="meta">{saver ? `This replaces ${section.name}'s classes that are still to come with this week, repeating every week until the term ends. Classes already held keep their attendance. You can undo it afterwards on this page.`
          : `Your HOD, the principal or the college office checks it and saves it. Nothing changes on the timetable until then.`}</p>
        <form className="form" onSubmit={event => {
          event.preventDefault();
          if (saver && !window.confirm(`Save this week as ${section.name}'s timetable? Students and teachers of ${section.name} see it straight away.`)) return;
          const data = new FormData(event.currentTarget); startTransition(() => save(data));
        }}>
          <input type="hidden" name="institution" value={context.institution} />
          <input type="hidden" name="role" value={context.role} />
          <input type="hidden" name="section" value={section.id} />
          {waiting && <input type="hidden" name="upload" value={waiting.id} />}
          <input type="hidden" name="draft" value={JSON.stringify(draft)} />
          <button className="button" disabled={saving || counts.open > 0 || counts.ready === 0}>
            {saving ? "Saving…" : saver ? `Save ${counts.ready} class${counts.ready === 1 ? "" : "es"}` : "Send for checking"}</button>
          {counts.open > 0 && <p className="meta">Pick or leave out the {counts.open} class{counts.open === 1 ? "" : "es"} that need a choice first.</p>}
          {saved.error && <p className="error" role="alert">{saved.error}</p>}
        </form>
      </section>
    </>}
  </>;
}

function ClassRow({ cell, index, draft, periods, classPeriods, classContext, subjectName, batchName, update, pickSubject, setSpan }: {
  cell: DraftCell; index: number; draft: Draft; periods: Period[]; classPeriods: Period[]; classContext: ClassContext;
  subjectName: (v: string) => string | undefined; batchName: (v: string) => string | undefined;
  update: (c: number, e: number, change: Partial<DraftEntry>) => void; pickSubject: (c: number, e: number, v: string, text: string) => void; setSpan: (c: number, span: number) => void;
}) {
  const first = classPeriods[cell.slot], last = classPeriods[cell.slot + cell.span - 1];
  const fits = first && last && periods.slice(periods.indexOf(first), periods.indexOf(last) + 1).every(p => p.kind === "class");
  const when = first ? `${first.label}${cell.span > 1 && last ? `–${last.label}` : ""} · ${clockText(first.start)}–${clockText((last ?? first).end)}` : `Period ${cell.slot + 1} (not on the college's periods)`;
  const maxSpan = Math.max(1, Math.min(4, classPeriods.length - cell.slot));
  return <li className={styles.row}>
    <div className={styles.when}><strong>{when}</strong>
      {maxSpan > 1 && <label className={styles.span}>Length<select value={cell.span} onChange={e => setSpan(index, Number(e.currentTarget.value))}>
        {Array.from({ length: maxSpan }, (_, n) => <option key={n} value={n + 1}>{n + 1} period{n ? "s" : ""}</option>)}</select></label>}
    </div>
    {!fits && <p className={styles.flag}>Runs across a break or past the last period: make it shorter.</p>}
    {cell.entries.map((entry, j) => {
      const problems = entryProblems(entry, cell, draft);
      const id = `c${index}e${j}`;
      return <div key={j} className={styles.entry} data-state={entry.skip ? "skipped" : problems.length ? "open" : "ready"}>
        <p className={styles.fromFile}><span className="meta">In the file:</span> {entry.text}</p>
        {entry.skip ? <p className={styles.left}>Left out. <button type="button" className={styles.link} onClick={() => update(index, j, { skip: false })}>Put it back</button></p> : <>
          <label htmlFor={`${id}s`}>Subject</label>
          <select id={`${id}s`} value={entry.subject} onChange={e => pickSubject(index, j, e.currentTarget.value, entry.text)} aria-invalid={!entry.subject || undefined}>
            <option value="">Choose the subject…</option>
            {classContext.subjects.map(s => <option key={s.id} value={s.id}>{s.name}{s.code ? ` (${s.code})` : ""}</option>)}
            {draft.subjects.filter(s => s.add).map(s => <option key={s.key} value={`new:${s.key}`}>New: {s.name}{s.code ? ` (${s.code})` : ""}</option>)}
            {!draft.subjects.some(s => s.key === `name:${norm(entry.text)}`) && <option value="make">Add &quot;{entry.text.slice(0, 40)}&quot; as a new subject</option>}
            <option value="skip">Leave this class out</option>
          </select>
          <label htmlFor={`${id}t`}>Teacher</label>
          <select id={`${id}t`} value={entry.teacher} onChange={e => update(index, j, { teacher: e.currentTarget.value })} aria-invalid={!entry.teacher || undefined}>
            <option value="">Choose the teacher…</option>
            {classContext.staff.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            {entry.teacherHint && <option value={`${PENDING}${entry.teacherHint}`}>Hasn&apos;t joined yet: {entry.teacherHint}</option>}
            {pendingName(entry.teacher) && pendingName(entry.teacher) !== entry.teacherHint && <option value={entry.teacher}>Hasn&apos;t joined yet: {pendingName(entry.teacher)}</option>}
          </select>
          {pendingName(entry.teacher) && <p className="meta">Students see {pendingName(entry.teacher)} as the teacher. When they join College OS, hand their classes over to them on this page.</p>}
          {!entry.teacher && entry.teacherHint && <p className="meta">The file says: {entry.teacherHint}.</p>}
          {(cell.entries.length > 1 || entry.batch) && <>
            <label htmlFor={`${id}b`}>Lab batch</label>
            <select id={`${id}b`} value={entry.batch} onChange={e => update(index, j, { batch: e.currentTarget.value })}>
              <option value="">Whole class</option>
              {classContext.batches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              {draft.batches.filter(b => b.add).map(b => <option key={b.key} value={`new:${b.key}`}>New batch {b.name}</option>)}
            </select></>}
          {problems.length > 0 ? <p className={styles.flag}>Needs a choice: {problems.join(" · ").toLowerCase()}</p>
            : <p className={styles.ok}>{subjectName(entry.subject)} · {pendingName(entry.teacher) ?? classContext.staff.find(t => t.id === entry.teacher)?.name}{entry.batch ? ` · ${batchName(entry.batch)}` : ""}</p>}
          <button type="button" className={styles.link} onClick={() => update(index, j, { skip: true })}>Leave this class out</button>
        </>}
      </div>;
    })}
  </li>;
}
