"use client";

import { wallTime } from "../../../lib/time-format";
import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import type { GridSlot, SectionGrid } from "../../../lib/timetable-grid";
import { placeSlot, weekdays, type Period } from "../../../lib/timetable-periods";
import type { ActionState } from "../../actions/workflow";
import { timetableGridAction } from "./actions";
import styles from "./grid.module.css";
import { orLost } from "../../../lib/lost-answer";

type Context = { institution: string; role: string };
type Cell = { day: number; period: number; slot?: GridSlot };
const days = [1, 2, 3, 4, 5, 6];
const dayNames = weekdays;

function useResult(onDone: (message: string) => void) {
  const [state, invoke, pending] = useActionState(orLost(timetableGridAction, false), {} as ActionState);
  const seen = useRef(state);
  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state.message) onDone(state.message);
  }, [state, onDone]);
  return { state, pending, submit: (form: HTMLFormElement, submitter?: HTMLElement | null) => startTransition(() => invoke(new FormData(form, submitter))) };
}

export function GridEditor({ context, grid, periods }: { context: Context; grid: SectionGrid; periods: Period[] }) {
  const [cell, setCell] = useState<Cell | null>(null);
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const placed = grid.slots.map(slot => ({ slot, place: placeSlot(periods, slot.starts, slot.ends) }));
  const offGrid = placed.filter(p => !p.place).map(p => p.slot);
  const startsAt = (day: number, period: number) => placed.filter(p => p.slot.weekday === day && p.place?.period === period).map(p => p.slot);
  const covered = (day: number, period: number) => placed.some(p => p.slot.weekday === day && p.place && p.place.period < period && period < p.place.period + p.place.span);
  const spanAt = (day: number, period: number) => Math.max(1, ...placed.filter(p => p.slot.weekday === day && p.place?.period === period).map(p => p.place!.span));
  const open = (next: Cell) => { setCell(next); setNotice(""); requestAnimationFrame(() => dialog.current?.showModal()); };
  const close = () => dialog.current?.close();
  const done = (message: string) => { close(); setNotice(message); };
  const label = (p: Period) => `${p.label} · ${wallTime(p.start)}–${wallTime(p.end)}`;
  const who = (slot: GridSlot) => [slot.teacher, slot.room ?? "Room not set", slot.batch_name].filter(Boolean).join(" · ");

  const slotButton = (day: number, period: number, slot: GridSlot) => <button type="button" key={slot.series} className={styles.slot} data-state={slot.state}
    onClick={() => open({ day, period, slot })}
    aria-label={`${dayNames[day]} ${periods[period].label}: ${slot.course}, ${who(slot)}, ${slot.state === "draft" ? "draft, not published" : "published"}. Edit`}>
    <strong>{slot.course}</strong><span>{who(slot)}</span>
    <em>{slot.state === "draft" ? "Draft" : "Published"}</em>
  </button>;
  const addButton = (day: number, period: number, extra = false) => <button type="button" className={styles.add} onClick={() => open({ day, period })}
    aria-label={`${dayNames[day]} ${periods[period].label}, ${wallTime(periods[period].start)} to ${wallTime(periods[period].end)}: ${extra ? "add a class for another batch" : "free. Add a class"}`}>
    {extra ? "+ Batch class" : "+ Add"}</button>;
  const cellContent = (day: number, period: number) => {
    const here = startsAt(day, period);
    return <>{here.map(slot => slotButton(day, period, slot))}
      {!here.length ? addButton(day, period) : grid.batches.length > 0 && here.every(slot => slot.batch) && addButton(day, period, true)}</>;
  };

  return <>
    {notice && <p className="success" role="status">{notice}</p>}
    <div className="only-phone">
      {days.map(day => <section key={day} className={styles.dayCard} aria-label={dayNames[day]}>
        <h3>{dayNames[day]}</h3>
        <ol className={styles.periodList}>{periods.map((p, index) => p.kind === "break"
          ? <li key={index} className={styles.breakRow}><span>{p.label} · {wallTime(p.start)}–{wallTime(p.end)}</span></li>
          : covered(day, index) ? null
          : <li key={index}><span className={styles.periodName}>{label(p)}</span><div className={styles.cellStack}>{cellContent(day, index)}</div></li>)}</ol>
      </section>)}
    </div>
    <div className={`table-scroll only-laptop ${styles.tableWrap}`}>
      <table className={styles.grid} aria-label={`${grid.name} weekly timetable`}>
        <thead><tr><th scope="col">Day</th>{periods.map((p, i) => <th scope="col" key={i} data-break={p.kind === "break" || undefined}>
          <span>{p.label}</span><small>{wallTime(p.start)}–{wallTime(p.end)}</small></th>)}</tr></thead>
        <tbody>{days.map(day => <tr key={day}><th scope="row">{dayNames[day]}</th>
          {periods.map((p, index) => p.kind === "break" ? <td key={index} data-break><span className="sr-only">{p.label}</span></td>
            : covered(day, index) ? null
            : <td key={index} colSpan={spanAt(day, index)}><div className={styles.cellStack}>{cellContent(day, index)}</div></td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {offGrid.length > 0 && <section className={styles.offGrid} aria-labelledby="off-grid-title">
      <h3 id="off-grid-title">Classes outside the period times</h3>
      <p className="meta">These weekly classes do not start and end on the current period times. Remove one and add it again in a period to place it on the grid.</p>
      <ul className="items">{offGrid.map(slot => <li key={slot.series} className="row spread">
        <span><strong>{slot.course}</strong> · {dayNames[slot.weekday]} {wallTime(slot.starts)}–{wallTime(slot.ends)} · {who(slot)}</span>
        <button type="button" className="button secondary" onClick={() => open({ day: slot.weekday, period: -1, slot })}>Review</button>
      </li>)}</ul>
    </section>}
    <dialog ref={dialog} className={`review-dialog ${styles.dialog}`} aria-labelledby="cell-title" onClose={() => setCell(null)}>
      {cell && <CellForm key={`${cell.day}-${cell.period}-${cell.slot?.series ?? "new"}`} context={context} grid={grid} periods={periods} cell={cell} onDone={done} onCancel={close} />}
    </dialog>
  </>;
}

function CellForm({ context, grid, periods, cell, onDone, onCancel }: {
  context: Context; grid: SectionGrid; periods: Period[]; cell: Cell; onDone: (message: string) => void; onCancel: () => void }) {
  const slot = cell.slot;
  const [offering, setOffering] = useState(slot?.offering ?? (grid.offerings.length === 1 ? grid.offerings[0].id : ""));
  const [confirmRemove, setConfirmRemove] = useState(false);
  const save = useResult(onDone), remove = useResult(onDone);
  const teachers = grid.offerings.find(o => o.id === offering)?.teachers ?? [];
  const published = slot?.state === "published";
  const period = periods[cell.period];
  // Longest run of class periods from here without a break, up to 3.
  let maxSpan = 0;
  while (maxSpan < 3 && periods[cell.period + maxSpan]?.kind === "class") maxSpan++;
  const current = slot ? placeSlot(periods, slot.starts, slot.ends)?.span ?? 1 : 1;
  const title = period ? `${dayNames[cell.day]} · ${period.label} · ${wallTime(period.start)}–${wallTime(period.end)}` : `${dayNames[cell.day]} · ${wallTime(slot?.starts)}–${wallTime(slot?.ends)}`;
  const hidden = <><input type="hidden" name="institution" value={context.institution} /><input type="hidden" name="role" value={context.role} />
    <input type="hidden" name="section" value={grid.id} /></>;

  return <div className="stack">
    <h2 id="cell-title">{title}</h2>
    <p className="meta">{grid.name}{slot ? ` · ${published ? `Published, from ${slot.from}` : "Draft, not published yet"}` : " · New weekly class"}</p>
    {period && <form className="form" aria-busy={save.pending} onSubmit={event => { event.preventDefault(); save.submit(event.currentTarget); }}>
      {hidden}
      <input type="hidden" name="operation" value="slot" />
      <input type="hidden" name="day" value={cell.day} />
      <input type="hidden" name="period" value={cell.period} />
      {slot && <input type="hidden" name="series" value={slot.series} />}
      <fieldset disabled={save.pending} className="form-fields">
        {grid.offerings.length ? <label>Subject<select name="offering" required value={offering} onChange={event => setOffering(event.target.value)}>
          <option value="" disabled>Choose a subject</option>
          {grid.offerings.map(o => <option key={o.id} value={o.id}>{o.course}{o.phase === "next" ? " (next semester)" : ""}</option>)}</select></label>
          : <p className="empty-state">This class has no subjects yet. The office adds subjects and teachers in Courses.</p>}
        {offering && (teachers.length ? <label>Teacher<select name="faculty" required defaultValue={slot?.offering === offering && !slot.pending ? slot.faculty : teachers.length === 1 ? teachers[0].id : ""} key={offering}>
          <option value="" disabled>Choose a teacher</option>
          {teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          : <p className="error">No teacher is assigned to this subject yet. The office assigns teachers in Courses.</p>)}
        {published ? <input type="hidden" name="span" value={current} />
          : maxSpan > 1 && <label>Length<select name="span" defaultValue={current}>
            {Array.from({ length: maxSpan }, (_, i) => <option key={i} value={i + 1}>{i === 0 ? "1 period" : `${i + 1} periods (${period.label}–${periods[cell.period + i].label})`}</option>)}</select></label>}
        <label>Room <span className="meta">(optional)</span><input name="room" maxLength={60} defaultValue={slot?.room ?? ""} placeholder="For example Room 204 or EEE Lab 1" /></label>
        {grid.batches.length > 0 && <label>Who attends<select name="batch" defaultValue={slot?.batch ?? ""}>
          <option value="">Whole class</option>{grid.batches.map(b => <option key={b.id} value={b.id}>{b.name} only</option>)}</select></label>}
        <fieldset className={styles.days}>
          <legend>Also add on</legend>
          <div>{days.filter(day => day !== cell.day).map(day => <label key={day} className={styles.dayChoice}>
            <input type="checkbox" name="also" value={day} />{dayNames[day].slice(0, 3)}</label>)}</div>
        </fieldset>
        {published && <label>What changed <span className="meta">(students see this)</span>
          <input name="reason" maxLength={200} defaultValue="Timetable updated" required /></label>}
        {published && <p className="meta">Saving changes this class from the next one onward. Past classes and their attendance stay as they were.</p>}
        {!published && <p className="meta">Saved as a draft for the next 16 weeks. Students see it after you publish the week.</p>}
        <div className="row">
          <button className="button" disabled={!offering || !teachers.length}>{save.pending ? "Saving…" : published ? "Save change" : "Save draft"}</button>
          <button type="button" className="button secondary" onClick={onCancel}>Cancel</button>
        </div>
      </fieldset>
      {!save.pending && save.state.error && <p className="error" role="alert">{save.state.error}</p>}
    </form>}
    {slot && <form className={styles.remove} aria-busy={remove.pending} onSubmit={event => { event.preventDefault(); remove.submit(event.currentTarget); }}>
      {hidden}
      <input type="hidden" name="operation" value="clear" />
      <input type="hidden" name="series" value={slot.series} />
      {!confirmRemove ? <button type="button" className="button secondary" onClick={() => setConfirmRemove(true)}>Remove from timetable</button> : <>
        <p>{published ? "The coming classes are cancelled and students see the cancellation. Past classes keep their record." : "This draft is deleted. Nobody has seen it yet."}</p>
        {published && <label>Reason <span className="meta">(students see this)</span><input name="reason" maxLength={200} defaultValue="Removed from the timetable" required /></label>}
        <div className="row"><button className="button" disabled={remove.pending}>{remove.pending ? "Removing…" : published ? "Cancel coming classes" : "Delete draft"}</button>
          <button type="button" className="button secondary" onClick={() => setConfirmRemove(false)}>Keep it</button></div>
      </>}
      {!remove.pending && remove.state.error && <p className="error" role="alert">{remove.state.error}</p>}
    </form>}
  </div>;
}

/** The college's period times. Open until first saved; it stays open after a save in this visit so the confirmation shows. */
export function PeriodsForm({ context, periods, revision, suggested, saved, className }: { context: Context; periods: Period[]; revision: number;
  suggested: Period[]; saved: boolean; className: string }) {
  const [open, setOpen] = useState(!saved);
  const [rows, setRows] = useState(periods.map((p, i) => ({ ...p, key: i })));
  const [notice, setNotice] = useState("");
  const save = useResult(setNotice);
  const next = useRef(periods.length);
  const add = () => { const last = rows.at(-1); setRows([...rows, { label: `P${rows.filter(r => r.kind === "class").length + 1}`, start: last?.end ?? "09:00", end: last?.end ?? "09:55", kind: "class", key: next.current++ }]); };
  return <details className={className} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><h2>Period times</h2><span className="meta">{saved ? "Saved for the whole college" : "Suggested times — check and save them once for the whole college"}</span></summary>
    <form className="form" aria-busy={save.pending} onSubmit={event => { event.preventDefault(); setNotice(""); save.submit(event.currentTarget); }}>
    <input type="hidden" name="institution" value={context.institution} /><input type="hidden" name="role" value={context.role} />
    <input type="hidden" name="operation" value="periods" /><input type="hidden" name="revision" value={revision} />
    <fieldset disabled={save.pending} className="form-fields">
      {/* A table with one header row on laptops; each row becomes a card on phones. Every field keeps its own label, shown
          on phones and visually hidden under the column header on laptops. */}
      <table className={styles.periodRows} aria-label="Period times">
        <thead><tr><th scope="col">Name</th><th scope="col">Starts</th><th scope="col">Ends</th><th scope="col">Type</th><th scope="col"><span className="sr-only">Remove</span></th></tr></thead>
        <tbody>{rows.map((row, i) => <tr key={row.key}>
          <td><label><span className={styles.fieldName}>Name</span><input name="label" required maxLength={24} defaultValue={row.label} /></label></td>
          <td><label><span className={styles.fieldName}>Starts</span><input type="time" name="start" required defaultValue={row.start} /></label></td>
          <td><label><span className={styles.fieldName}>Ends</span><input type="time" name="end" required defaultValue={row.end} /></label></td>
          <td><label><span className={styles.fieldName}>Type</span><select name="kind" defaultValue={row.kind}><option value="class">Class</option><option value="break">Break</option></select></label></td>
          <td><button type="button" className="button secondary" onClick={() => setRows(rows.filter((_, j) => j !== i))} disabled={rows.length === 1}
            aria-label={`Remove ${row.label}`}>Remove</button></td>
        </tr>)}</tbody>
      </table>
      <div className="row">
        <button type="button" className="button secondary" onClick={add} disabled={rows.length >= 16}>Add a period</button>
        <button type="button" className="button secondary" onClick={() => setRows(suggested.map(p => ({ ...p, key: next.current++ })))}>Use the suggested times</button>
      </div>
      <p className="meta">Changing times does not move classes already on the timetable. Classes that no longer match a period are listed under the grid.</p>
      <div><button className="button">{save.pending ? "Saving…" : "Save period times"}</button></div>
    </fieldset>
    {!save.pending && save.state.error && <p className="error" role="alert">{save.state.error}</p>}
    {!save.pending && notice && <p className="success" role="status">{notice}</p>}
  </form></details>;
}
