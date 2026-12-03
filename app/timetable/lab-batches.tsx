import { ActionForm } from "../forms";
import { timetableAction } from "./actions";
import type { SectionBatches } from "../../lib/lab-batches";
import type { Scope } from "../../lib/scope";

// SA-009: the office splits each section into lab batches and places students; batch classes reach only that batch.
export function LabBatches({ sections, current }: { sections: SectionBatches[]; current: Scope }) {
  return <section className="panel stack" aria-labelledby="batches-title">
    <h2 id="batches-title">Lab batches</h2>
    <p className="meta">Split a section into batches for lab classes. A class drafted for a batch appears only in that batch&rsquo;s timetables and roll sheet. Moving a student keeps classes already marked for them.</p>
    {sections.length ? sections.map(sec => {
      const name = (id: string | null) => sec.batches.find(b => b.id === id)?.name ?? "No batch";
      return <article key={sec.id} aria-label={`${sec.name} lab batches`} className="stack">
        <h3>{sec.name}</h3>
        <p className="meta">{sec.batches.length ? sec.batches.map(b => { const n = sec.students.filter(s => s.batch_id === b.id).length; return `${b.name}: ${n} student${n === 1 ? "" : "s"}`; }).join(" · ") : "No batches yet."}</p>
        <details><summary>Add a batch</summary>
          <ActionForm action={timetableAction} context={current} operation="batch-create" label="Add batch">
            <input type="hidden" name="section" value={sec.id} />
            <label>Batch number<input name="number" type="number" min={1} max={9} required defaultValue={sec.batches.length + 1} /></label>
            <label>Batch name<input name="name" required maxLength={40} defaultValue={`Batch ${sec.batches.length + 1}`} /></label>
          </ActionForm></details>
        {sec.batches.length > 0 && sec.students.length > 0 && <ActionForm action={timetableAction} context={current} operation="batch-place" label="Place student">
          <input type="hidden" name="section" value={sec.id} />
          <label>Student<select name="student" required defaultValue="">{[<option key="" value="" disabled>Choose</option>,
            ...sec.students.map(s => <option key={s.id} value={s.id}>{s.name} · {name(s.batch_id)}</option>)]}</select></label>
          <label>Batch<select name="batch" required defaultValue="">{[<option key="" value="" disabled>Choose</option>,
            ...sec.batches.map(b => <option key={b.id} value={b.id}>{b.name}</option>), <option key="none" value="none">No batch</option>]}</select></label>
        </ActionForm>}
      </article>;
    }) : <p className="empty-state">No sections yet.</p>}
  </section>;
}
