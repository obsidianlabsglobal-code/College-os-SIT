import Link from "next/link";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery, workspaces, type Scope } from "../../../lib/scope";
import { formats, viewerLocale } from "../../../lib/locale-format";
import { leaveReasons, moveRecord, moveSetup, movableClasses, openTerms, type MovableClass, type MoveRecord, type MoveSetup } from "../../../lib/semester-move";
import { semesterRecordAction } from "../../actions/semester";
import { Chrome } from "../../chrome";
import { DoneNotice } from "../../done-notice";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import { LeaveOut, MoveSteps } from "./move-steps";
import styles from "./semester.module.css";

// Move a class to its next semester: the office, or the head of the class's department. Three screens in one address:
// choose classes; the steps for the chosen ones; and a class that has moved, with what is left to do and the way back.
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const labels = { last: "Last day of the old term", first: "First day of the new semester" };
const done = { moved: "Moved. The new semester is set up, and the old term’s work stays open.", undone: "The move was undone. The class is back in its old term." };

export const metadata = { title: "Next semester" };

export default async function SemesterPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const one = (name: string) => { const value = params[name]; return Array.isArray(value) ? value[0] : value; };
  const current = await scope(one("institution"), one("role"));
  if (current.role !== "admin" && current.role !== "hod") notFound();
  const query = workspaceQuery(current);
  const chosen = params.class === undefined ? [] : [params.class].flat();
  const [classes, record, setups, own] = await Promise.all([movableClasses(current), one("section") ? moveRecord(current, one("section")!) : null, moveSetup(current, chosen), workspaces(user.id)]);
  const timezone = own.find(w => w.id === current.institution)?.timezone ?? "Asia/Kolkata";
  const day = (value: string) => formats(viewerLocale(), "UTC").date(new Date(`${value}T00:00:00Z`));
  const home = `/admin/semester?${query}`;
  const inside = record || setups.length;
  return <Chrome user={user} current={current} section="/subjects" title="Next semester">
    <PageHeader title={record ? `${record.name}: ${record.to}` : setups.length ? `Move ${setups.map(s => s.name).join(", ")}` : "Move to the next semester"}
      parent={inside ? { href: home, label: "All classes" } : { href: `/subjects?${query}`, label: "Class subjects" }}
      context={record ? `Moved from ${record.from} by ${record.by} on ${formats(viewerLocale(), timezone).date(record.moved_at)}.` : setups.length ? "Nothing is saved until the last step. You see everything that will change before you confirm."
        : "Close the old term for a class and open the new one: new subjects, the students who go on, and the first day. Marks, corrections, exams and results of the old term keep working."} />
    <DoneNotice done={one("done")} messages={done} />
    {one("section") && !record && !one("done") && <p className="error" role="alert">That class has not been moved, or it is not one you manage. Choose one below.</p>}
    {record ? <Moved current={current} query={query} record={record} day={day} />
      : setups.length ? <Steps current={current} setups={setups} classes={classes} terms={await openTerms(current)} />
      : <Choose current={current} classes={classes} query={query} day={day} missing={chosen.length > 0} />}
  </Chrome>;
}

function Choose({ current, classes, query, day, missing }: { current: Scope; classes: MovableClass[]; query: string; day: (value: string) => string; missing: boolean }) {
  // A class whose new semester has not started yet has just been moved; moving it on again is for later.
  const ready = classes.filter(c => !c.move || c.move.started), moved = classes.filter(c => c.move);
  return <>
    {missing && <p className="error" role="alert">Choose a class you manage.</p>}
    <section className="panel stack" aria-labelledby="choose-title">
      <h2 id="choose-title">Which classes are moving?</h2>
      {ready.length ? <form action="/admin/semester" className="stack">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <p className="meta">Choose one, or several that stop and start on the same days.</p>
        <ul className={styles.pick}>{ready.map(c => <li key={c.id}><label><input type="checkbox" name="class" value={c.id} /><strong>{c.name}</strong>
          <span className="meta">{c.term} · {plural(c.subjects, "subject")} · {plural(c.students, "student")}</span></label></li>)}</ul>
        <div><button className="button">Continue</button></div>
      </form> : <p className="empty-state">{classes.length ? "Every class you manage has already been moved to a semester that has not started yet." : "No class to move yet. Set up a class and its subjects on Class subjects first."}</p>}
    </section>
    {moved.length > 0 && <section className="panel stack" aria-labelledby="moved-title">
      <h2 id="moved-title">Already moved</h2>
      <ul className="items">{moved.map(c => <li key={c.id} className="row spread"><span><strong>{c.name}</strong> · {c.term}
        <span className="meta"> {c.move!.started ? `started ${day(c.move!.first_day)}` : `starts ${day(c.move!.first_day)}`}</span></span>
        <Link className="table-action" href={`/admin/semester?${query}&section=${c.id}`} aria-label={`Open the move of ${c.name}`}>Open</Link></li>)}</ul>
    </section>}
  </>;
}

function Steps({ current, setups, classes, terms }: { current: Scope; setups: MoveSetup[]; classes: MovableClass[]; terms: { name: string; first_day: string }[] }) {
  const sources = classes.filter(c => c.move && !setups.some(s => s.id === c.id));
  const ends = setups.map(s => s.term_ends).filter(Boolean).sort()[0] ?? "";
  const several = setups.length > 1;
  const each = (body: (s: MoveSetup, n: number) => React.ReactNode) => setups.map((s, n) => <div key={s.id} className={styles.block}>{several && <h3>{s.name}</h3>}{body(s, n)}</div>);
  return <MoveSteps context={{ institution: current.institution, role: current.role }} labels={labels} reasons={leaveReasons} steps={[
    { title: "Dates", body: <>
      <p className="meta">{several ? "The same days for every class you chose." : `${setups[0].name} is in ${setups[0].term} now.`} Weekly classes after the last day are cancelled for {several ? "these classes" : "this class"} only.</p>
      {setups.map(s => <span key={s.id} hidden><input type="hidden" name="section" value={s.id} /><input type="hidden" name={`from:${s.id}`} value={s.term_id} /></span>)}
      <div className={styles.pair}>
        <label>{labels.last}<input name="last" type="date" required defaultValue={ends} max={ends || undefined} /></label>
        <label>{labels.first}<input name="first" type="date" required defaultValue={terms[0]?.first_day ?? ""} /></label>
      </div>
      <label>Name of the new term <span className="hint">For example Even 2027. Classes with the same name share the term.</span>
        <input name="term" required minLength={2} maxLength={80} defaultValue={terms[0]?.name ?? ""} list="open-terms" autoComplete="off" /></label>
      <datalist id="open-terms">{terms.map(t => <option key={t.name} value={t.name} />)}</datalist>
    </> },
    { title: "Subjects", body: <>
      <p className="meta">One subject on each line: code, name. Add the teacher after a semicolon if you know it. You can paste rows from a sheet.</p>
      {each((s, n) => <>
        <label>{several ? `Subjects of ${s.name}` : "New subjects"}<textarea name={`subjects:${s.id}`} maxLength={8000} rows={8} spellCheck={false} placeholder={"BEE601, Power System Analysis; Meera Iyer\nBEE602, Control Systems"} /></label>
        {(sources.length > 0 || n > 0) && <label>Or copy the subjects of another class <span className="hint">Without its teachers. Subjects you typed are kept.</span>
          <select name={`copy:${s.id}`} defaultValue=""><option value="">Do not copy</option>
            {setups.slice(0, n).map(other => <option key={other.id} value={other.id}>Same as {other.name} on this page</option>)}
            {sources.map(c => <option key={c.id} value={c.id}>{c.name} · {c.term}</option>)}</select></label>}
        {s.subjects.length > 0 && <details className="sheet"><summary className="touch">Tidy up an old entry (optional)</summary>
          <p className="meta">Tick only what was never a real subject, such as a single “all subjects” entry. Real subjects of the old term stay as they are, so their marks and exams go on.</p>
          <fieldset className="pick-chips"><legend>Retire in {s.term}</legend>{s.subjects.map(o => <label key={o.id}><input type="checkbox" name={`retire:${s.id}`} value={o.id} /> {o.name}
            <span className="meta">{o.held ? `${plural(o.held, "class", "classes")} held` : "no classes held"}</span></label>)}</fieldset></details>}
      </>)}
    </> },
    { title: "Students", body: <>
      <p className="meta">Every student of the class goes on unless you leave them out. The app applies no promotion rule: you decide.</p>
      {each(s => <>
        <label>Semester {several ? `of ${s.name} ` : ""}now <span className="hint">The profile of each student who goes on moves up by one. Leave empty to change no profile.</span>
          <input name={`semester:${s.id}`} type="number" inputMode="numeric" min={1} max={9} defaultValue={s.semester ?? ""} /></label>
        <LeaveOut section={s.id} name={s.name} students={s.students.map(({ id, name, usn }) => ({ id, name, usn }))} reasons={leaveReasons} />
      </>)}
    </> },
  ]} />;
}

function Moved({ current, query, record: r, day }: { current: Scope; query: string; record: MoveRecord; day: (value: string) => string }) {
  const subjects = `/subjects?${query}&section=${r.section}`, move = <input type="hidden" name="move" value={r.id} />;
  return <>
    <section className="panel nx-slab stack" aria-labelledby="next-title">
      <h2 id="next-title">What is left to do</h2>
      <ol className="steps">
        <li>{r.without_teacher ? <><Link href={subjects}>Choose teachers</Link> for {plural(r.without_teacher, "subject")}.</> : <>Every subject has a teacher. <Link href={subjects}>Check the subjects</Link>.</>}</li>
        <li><Link href={`/timetable/upload?${query}&section=${r.section}`}>Upload the new timetable</Link> or <Link href={`/timetable/grid?${query}&section=${r.section}`}>fill in the week</Link>. Its classes begin on {day(r.first_day)}.</li>
        <li>Finish the old term as usual: marks, corrections, exam eligibility and seating of {r.from} stay open.</li>
      </ol>
    </section>
    <section className="panel stack" aria-labelledby="move-title">
      <h2 id="move-title">The move</h2>
      <dl className={styles.dates}><div><dt>{labels.last}</dt><dd>{day(r.last_day)}</dd></div><div><dt>{labels.first}</dt><dd>{day(r.first_day)}</dd></div>
        <div><dt>Students who moved</dt><dd>{r.moved}</dd></div></dl>
      {r.unchanged.length > 0 && <><h3>Profiles to check ({r.unchanged.length})</h3>
        <p className="meta">These students moved, but the semester on their profile is not the class’s semester. {current.role === "admin" ? "Correct it in Student records if it is wrong." : "The college office can correct it if it is wrong."}</p>
        <ul className="items">{r.unchanged.map(s => <li key={s.id}>{s.name} <span className="meta">· {s.semester ? `semester ${s.semester}` : "no semester recorded"}</span></li>)}</ul></>}
      {r.students.length > 0 && <details className="sheet"><summary className="touch">Take a student out of {r.to}</summary>
        <p className="meta">For a student who moved by mistake. They stay in the old term’s class, and what they did in the new one is kept.</p>
        <ActionForm action={semesterRecordAction} context={current} operation="take-out" label="Take out" secondary>{move}
          <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose a student</option>{r.students.map(s => <option key={s.id} value={s.id}>{s.name}{s.usn ? ` · ${s.usn}` : ""}</option>)}</select></label>
          <label>Reason<select name="reason" required defaultValue=""><option value="" disabled>Choose a reason</option>{Object.entries(leaveReasons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label>Note (needed for another reason)<input name="note" maxLength={200} autoComplete="off" /></label>
        </ActionForm></details>}
    </section>
    <section className="panel stack" aria-labelledby="left-title">
      <h2 id="left-title">Without a class in {r.to} ({r.left_out.length})</h2>
      {r.left_out.length ? <><p className="meta">They keep the old term’s class and its exams, but have no class in the new semester. {current.role === "admin" ? "End the access of someone who left in College setup." : "The college office ends the access of someone who left."}</p>
        <ul className="items">{r.left_out.map(s => <li key={s.id} className="row spread"><span><strong>{s.name}</strong>{s.usn && <span className="meta"> · {s.usn}</span>}<br />
          <span className="meta">{leaveReasons[s.reason]}{s.note ? `: ${s.note}` : ""}</span></span>
          <ActionForm action={semesterRecordAction} context={current} operation="bring" label={`Move ${s.name} too`} secondary>{move}<input type="hidden" name="student" value={s.id} /></ActionForm></li>)}</ul></>
        : <p className="empty-state">Every student of the class moved.</p>}
    </section>
    <section className="panel stack" aria-labelledby="undo-title">
      <h2 id="undo-title">Undo</h2>
      {r.no_undo ? <p>{r.no_undo} Correct single things instead: rename or retire a subject on Class subjects, or take a student out above.</p> : <>
        <p className="meta">Nothing has been recorded in the new semester yet, so the class can still go back to {r.from}. The new subjects are removed, and the semester on profiles goes back.</p>
        <ActionForm action={semesterRecordAction} context={current} operation="undo" label="Undo the move" secondary confirmation={`Put ${r.name} back in ${r.from}? The new subjects of ${r.to} are removed for this class, and its old weekly classes come back.`}
          confirmationTitle="Undo the move" confirmationLabel="Put the class back">{move}</ActionForm></>}
    </section>
  </>;
}
