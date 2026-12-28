import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { deskAction } from "../../actions/desk";
import { operationsAction } from "../../actions/operations";
import { hasDuty, labOptions } from "../../../lib/delegation";
import { copiesOutOfUse, deskBorrowers, equipmentPlacement, labDesk, libraryDeskHolds, libraryDeskLoans, overdueLoans } from "../../../lib/lab-desk";
import { catalogueImports } from "../../../lib/library-import";
import { holdings } from "../../../lib/operations";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { localeDateFormat } from "../../../lib/locale-format";

const kindLabel = { service: "Service", calibration: "Calibration", fault: "Fault" };
const duplicateLabel = { none: "New", holding: "Already held", file: "Repeats an earlier line" };
const actionLabel = { add: "Add as a new holding", add_copies: "Add copies to the held book", skip: "Skip" };
const importState = { review: "Waiting for review", applied: "Applied", discarded: "Discarded" };

export const metadata = { title: "Lab and library desk" };

// AD-019 / AD-025 / AD-026: the library desk and lab staff desk. The office sees everything here; a staff member sees the
// library part while they hold the library-desk duty and only their own labs while they hold a lab-staff duty.
export default async function Desk({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["admin", "faculty", "hod"].includes(current.role)) notFound();
  const admin = current.role === "admin";
  const [library, labs] = await Promise.all([hasDuty(current, "library"), labDesk(current)]);
  if (!library && !labs.length && !admin) notFound();
  const [overdue, queue, outOfUse, imports, loans, books, people, placement, rooms] = await Promise.all([overdueLoans(current), library ? libraryDeskHolds(current) : [],
    library ? copiesOutOfUse(current) : [], library ? catalogueImports(current) : [], library ? libraryDeskLoans(current) : [],
    library ? holdings(current, "") : [], deskBorrowers(current), equipmentPlacement(current), labOptions(current)]);
  const query = workspaceQuery(current);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const plainDate = localeDateFormat({ dateStyle: "medium", timeZone: "UTC" });
  const on = (day: string) => plainDate.format(new Date(`${day}T00:00:00Z`));
  const ready = queue.filter(h => h.ready_on);
  const borrower = <label>Borrower<select name="borrower" required defaultValue=""><option value="" disabled>Choose</option>
    {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>;
  return <Chrome user={user} current={current} section="/facilities">
    <PageHeader title="Lab and library desk" parent={{ href: `/facilities?${query}`, label: "Rooms, labs and library" }}
      context={admin ? "Place equipment in labs, see each lab’s inventory and maintenance, and review library catalogue files before they reach the holdings."
        : "The desk duties the office lent you. You act only for the labs and desk named in your duty, until it ends."} />

    <section className="panel stack" aria-labelledby="overdue-title">
      <h2 id="overdue-title">Overdue</h2>
      {overdue.length ? <>
        <p className="meta">Borrowers are reminded in the app two days before, on the due date, the day after and then every week. NEXUS does not charge or record fines.</p>
        <ul className="items">{overdue.map(l => <li key={l.id}><article aria-label={`Overdue · ${l.item} · ${l.borrower}`} className="stack">
          <div className="row spread"><strong>{l.item}</strong><span className="tag tag-attention">{l.days === 1 ? "1 day late" : `${l.days} days late`}</span></div>
          <p className="meta">{l.borrower} · {l.kind === "book" ? "Book" : "Equipment"} · due {on(l.due_on)} · {!l.member ? "no longer an active member, so NEXUS cannot remind them"
            : l.reminded_on ? `last reminded ${on(l.reminded_on)}` : "not reminded yet"}</p>
        </article></li>)}</ul></> : <p className="empty-state">Nothing is overdue.</p>}
    </section>

    {admin && <section className="panel stack" aria-labelledby="place-title">
      <h2 id="place-title">Place equipment in a lab</h2>
      <p className="meta">Lab staff look after only the equipment placed in their lab. Lend the lab staff duty from College setup.</p>
      <ActionForm action={deskAction} context={current} operation="lab-place" label="Place equipment">
        <label>Equipment<select name="equipment" required defaultValue=""><option value="" disabled>Choose</option>
          {placement.map(e => <option key={e.id} value={e.id}>{e.name}{e.lab ? ` · now in ${e.lab}` : ""}</option>)}</select></label>
        <label>Lab<select name="lab" required defaultValue=""><option value="" disabled>Choose</option>{rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      </ActionForm>
    </section>}

    {labs.map(lab => <section key={lab.id} className="panel stack" aria-labelledby={`lab-${lab.id}`}>
      <h2 id={`lab-${lab.id}`}>{lab.name}</h2>
      <p className="meta">{lab.location}{lab.staff.length ? ` · lab staff: ${lab.staff.join(", ")}` : " · no lab staff named"}</p>
      <h3>Inventory</h3>
      {lab.items.length ? <ul className="items">{lab.items.map(item => <li key={item.id}><article aria-label={item.name} className="stack">
        <div className="row spread"><strong>{item.name}</strong><span className={item.state === "available" ? "tag" : "tag tag-attention"}>
          {item.state === "available" ? "Available" : item.state === "out of service" ? "Out of service" : item.state === "overdue" ? `Overdue since ${item.due_on}` : `On loan until ${item.due_on}`}</span></div>
        {(item.borrower || item.last_condition) && <p className="meta">{item.borrower ? `With ${item.borrower}` : ""}{item.borrower && item.last_condition ? " · " : ""}{item.last_condition ? `last returned ${item.last_condition}` : ""}</p>}
        {item.loan_id && <ActionForm action={operationsAction} context={current} operation="return" label="Record return" secondary>
          <input type="hidden" name="loan" value={item.loan_id} />
          <label>Condition<select name="condition" defaultValue="good"><option value="good">Good</option><option value="damaged">Damaged</option><option value="lost">Lost</option></select></label>
        </ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No equipment placed in this lab yet.</p>}
      <details><summary>Lend equipment</summary>
        <ActionForm action={operationsAction} context={current} operation="issue" label="Issue equipment">
          <label>Item<select name="item" required defaultValue=""><option value="" disabled>Choose</option>
            {lab.items.filter(i => i.state === "available").map(i => <option key={i.id} value={`equipment:${i.id}`}>{i.name}</option>)}</select></label>
          {borrower}<label>Due<input type="date" name="due" required /></label></ActionForm></details>
      <details><summary>Add an item to this lab</summary>
        <ActionForm action={deskAction} context={current} operation="lab-item" label="Add item">
          <input type="hidden" name="lab" value={lab.id} /><label>Item name<input name="name" required minLength={2} maxLength={120} /></label></ActionForm></details>
      <details><summary>Record maintenance or a fault</summary>
        <ActionForm action={deskAction} context={current} operation="lab-maintenance" label="Record maintenance">
          <label>Item<select name="equipment" required defaultValue=""><option value="" disabled>Choose</option>{lab.items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
          <label>Kind<select name="kind" defaultValue="service"><option value="service">Service</option><option value="calibration">Calibration</option><option value="fault">Fault</option></select></label>
          <label>Note<input name="note" required maxLength={500} /></label>
          <label className="row"><input type="checkbox" name="out_of_service" /> Out of service until closed</label>
        </ActionForm></details>
      <h3>Maintenance</h3>
      {lab.maintenance.length ? <ul className="items">{lab.maintenance.map(m => <li key={m.id}><article aria-label={`${kindLabel[m.kind]} · ${m.equipment}`} className="stack">
        <div className="row spread"><strong>{kindLabel[m.kind]} · {m.equipment}</strong><span className={m.state === "open" ? "tag tag-attention" : "tag"}>{m.state === "open" ? (m.out_of_service ? "Open · out of service" : "Open") : "Done"}</span></div>
        <p className="meta">{m.note} · {m.recorded_by} · {when.format(m.recorded_at)}{m.outcome ? ` · outcome: ${m.outcome}` : ""}</p>
        {m.state === "open" && <ActionForm action={deskAction} context={current} operation="lab-close" label="Close record" secondary>
          <input type="hidden" name="record" value={m.id} /><label>Outcome<input name="outcome" required maxLength={500} /></label></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No maintenance recorded.</p>}
      <h3>Booking requests for this lab</h3>
      {lab.requests.length ? <ul className="items">{lab.requests.map(b => <li key={b.id}><article aria-label={`${lab.name} request · ${b.purpose}`} className="stack">
        <p><strong>{when.format(b.starts_at)}</strong> · {b.purpose}</p>
        <p className="meta">{b.requester}{b.supervisor ? ` · supervised by ${b.supervisor}` : ""}</p>
        {b.awaiting_supervisor && <p className="meta">Waiting for the supervising teacher to endorse it before it can be approved.</p>}
        <ActionForm action={operationsAction} context={current} operation="decide" label="Record decision">
          <input type="hidden" name="booking" value={b.id} />
          <label>Decision<select name="decision" defaultValue={b.awaiting_supervisor ? "declined" : "approved"}>
            {!b.awaiting_supervisor && <option value="approved">Approve</option>}<option value="declined">Decline</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>
      </article></li>)}</ul> : <p className="empty-state">No requests waiting.</p>}
    </section>)}

    {library && <section className="panel stack" aria-labelledby="desk-loans-title">
      <h2 id="desk-loans-title">Library desk</h2>
      <details><summary>Lend a book</summary>
        <ActionForm action={operationsAction} context={current} operation="issue" label="Issue book">
          <label>Book<select name="item" required defaultValue=""><option value="" disabled>Choose</option>
            {books.filter(b => b.available > 0).map(b => <option key={b.id} value={`book:${b.id}`}>{b.title}</option>)}</select></label>
          {borrower}<label>Due<input type="date" name="due" required /></label></ActionForm></details>
      <div className="stack" role="group" aria-label="Ready to collect"><h3>Ready to collect</h3>
        {ready.length ? <><p className="meta">A copy is kept for each of these people. NEXUS told them in the app, unless they turned this alert off. Lend it with “Lend a book”.
          If someone does not come for it, release the hold: the copy goes to the next person waiting.</p>
          <ul className="items">{ready.map(h => <li key={h.id}><article aria-label={`Ready to collect · ${h.title} · ${h.member}`} className="stack">
            <div className="row spread"><span><strong>{h.title}</strong> · {h.member}</span><span className="tag tag-attention">Kept since {on(h.ready_on!)}</span></div>
            <details><summary className="touch">Release this hold</summary>
              <ActionForm action={operationsAction} context={current} operation="release-hold" label="Release this hold" secondary>
                <input type="hidden" name="hold" value={h.id} /><label>Reason (they will see it)<input name="reason" required maxLength={300} placeholder="e.g. Not collected for a week" /></label></ActionForm></details>
          </article></li>)}</ul></> : <p className="empty-state">No copy is waiting to be collected.</p>}</div>
      {queue.length > ready.length && <div className="stack" role="group" aria-label="Waiting for a copy"><h3>Waiting for a copy</h3>
        <ul className="items">{queue.filter(h => !h.ready_on).map(h => <li key={h.id} className="row spread"><span><strong>{h.title}</strong> · {h.member}</span>
          <span className="tag">Number {h.position} in line</span></li>)}</ul></div>}
      {outOfUse.length > 0 && <div className="stack" role="group" aria-label="Copies out of use"><h3>Copies out of use</h3>
        <p className="meta">Returned damaged or reported lost. They do not count as available until you put them back.</p>
        <ul className="items">{outOfUse.map(c => <li key={c.loan}><article aria-label={`Out of use · ${c.title}`} className="stack">
          <div className="row spread"><strong>{c.title}</strong><span className="tag tag-attention">{c.reason === "lost" ? "Lost" : "Damaged"} since {on(c.since)}</span></div>
          <ActionForm action={operationsAction} context={current} operation="restore-copy" label={c.reason === "lost" ? "Found: back on the shelf" : "Repaired: back on the shelf"} secondary>
            <input type="hidden" name="loan" value={c.loan} /></ActionForm>
        </article></li>)}</ul></div>}
      <h3>Books on loan</h3>
      {loans.length ? <ul className="items">{loans.map(l => <li key={l.id}><article aria-label={`${l.title} · ${l.borrower}`} className="stack">
        <div className="row spread"><strong>{l.title}</strong><span className={l.overdue ? "tag tag-attention" : "tag"}>{l.overdue ? "Overdue" : `Due ${l.due_on}`}</span></div>
        <p className="meta">{l.borrower}</p>
        <ActionForm action={operationsAction} context={current} operation="return" label="Record return" secondary>
          <input type="hidden" name="loan" value={l.id} />
          <label>Condition<select name="condition" defaultValue="good"><option value="good">Good</option><option value="damaged">Damaged</option><option value="lost">Lost</option></select></label>
        </ActionForm>
      </article></li>)}</ul> : <p className="empty-state">No books on loan.</p>}
    </section>}

    {library && <section className="panel stack" aria-labelledby="catalogue-title">
      <h2 id="catalogue-title">Import from another library’s catalogue</h2>
      <p className="meta">Load a catalogue file (CSV) exported from another library system. The first line names the columns: title, author, isbn and copies,
        or the catalogue field numbers 245a, 100a, 020a and copies. Books already held, or listed twice, are marked. Nothing is added until the office reviews and applies the file.</p>
      <ActionForm action={deskAction} context={current} operation="import-stage" label="Load for review">
        <label>Catalogue name<input name="source" required maxLength={120} placeholder="e.g. District reading room" /></label>
        <label>Catalogue file<input type="file" name="file" accept=".csv,text/csv" /></label>
        <label>Or paste the catalogue<textarea name="text" rows={5} /></label>
      </ActionForm>
      {imports.length > 0 && <ul className="items">{imports.map(f => <li key={f.id}><article aria-label={`Catalogue ${f.source}`} className="stack">
        <div className="row spread"><h3>{f.source}</h3><span className={f.state === "review" ? "tag tag-attention" : "tag"}>{importState[f.state]}</span></div>
        <p className="meta">{f.filename} · loaded by {f.uploaded_by} · {when.format(f.uploaded_at)}
          {f.state === "applied" ? ` · ${f.added} new, ${f.merged} added to held books, ${f.skipped} skipped` : ""}{f.decided_by ? ` · decided by ${f.decided_by}` : ""}</p>
        {f.rows.length > 0 && <ul className="items">{f.rows.map(r => <li key={r.line}><article aria-label={`Line ${r.line} · ${r.title}`} className="stack">
          <div className="row spread"><span><strong>{r.title}</strong> · {r.author}</span><span className={r.duplicate === "none" ? "tag" : "tag tag-attention"}>{duplicateLabel[r.duplicate]}</span></div>
          <p className="meta">Line {r.line} · {r.copies} {r.copies === 1 ? "copy" : "copies"}{r.isbn ? ` · ISBN ${r.isbn}` : ""}{r.match ? ` · matches “${r.match}”` : ""} · {actionLabel[r.action]}</p>
          {admin && r.duplicate !== "file" && <ActionForm action={deskAction} context={current} operation="import-row" label="Save choice" secondary>
            <input type="hidden" name="import" value={f.id} /><input type="hidden" name="line" value={r.line} />
            <label>Choice for line {r.line}<select name="action" defaultValue={r.action}>
              {(r.duplicate === "holding" ? ["add_copies", "skip"] as const : ["add", "skip"] as const).map(a => <option key={a} value={a}>{actionLabel[a]}</option>)}</select></label>
          </ActionForm>}
        </article></li>)}</ul>}
        {admin && f.state === "review" ? <div className="row">
          <ActionForm action={deskAction} context={current} operation="import-apply" label="Apply reviewed file"><input type="hidden" name="import" value={f.id} /></ActionForm>
          <ActionForm action={deskAction} context={current} operation="import-discard" label="Discard file" secondary><input type="hidden" name="import" value={f.id} /></ActionForm>
        </div> : f.state === "review" && <p className="meta">Waiting for the office to review and apply.</p>}
      </article></li>)}</ul>}
    </section>}
  </Chrome>;
}
