import { recordOpened } from "../../lib/record-access";
import { ActionForm } from "../forms";
import { financeAction } from "../actions/finance";
import { feeImports, feeRecords, feeRupees, feeStateLabels, feeTemplate, myFeePayments, paymentStatus, resolutionLabels, resultLabels,
  type FeeRecord, type ImportLine } from "../../lib/fee-office";
import type { Scope } from "../../lib/scope";

// AD-013: fee records, the principal's decision, the office's fee-system import and its exceptions, and each student's own status.
const sampleFile = feeTemplate;

function FeeTable({ rows, label, showStudent }: { rows: FeeRecord[]; label: string; showStudent: boolean }) {
  return <>
    <ul className="items only-phone" aria-label={label}>{rows.map(r => <li key={r.id}><article className="stack" aria-label={`${r.label}${showStudent ? ` · ${r.student}` : ""}`}>
      <div className="row spread"><strong>{r.label}</strong>
        <span className={r.state === "approved" && r.reconciled_paise < r.amount_paise ? "tag tag-attention" : "tag"}>{r.state === "approved" ? paymentStatus(r.amount_paise, r.reconciled_paise) : feeStateLabels[r.state]}</span></div>
      {showStudent && <span className="meta">{r.student}{r.usn ? ` · USN ${r.usn}` : ""}</span>}
      <span className="meta">Fee code {r.code} · Due {r.due_on}</span>
      <span>Amount {feeRupees(r.amount_paise)} · Reconciled {feeRupees(r.reconciled_paise)} · Balance {feeRupees(Math.max(r.amount_paise - r.reconciled_paise, 0))}</span>
    </article></li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={label}><thead><tr>
      {showStudent && <th scope="col">Student</th>}<th scope="col">Fee</th><th scope="col">Due</th><th scope="col">Amount</th><th scope="col">Reconciled</th><th scope="col">Balance</th><th scope="col">Status</th>
    </tr></thead><tbody>{rows.map(r => <tr key={r.id}>
      {showStudent && <td>{r.student}{r.usn ? <span className="meta"> · {r.usn}</span> : null}</td>}
      <td>{r.label}<span className="meta"> · {r.code}</span></td><td>{r.due_on}</td><td>{feeRupees(r.amount_paise)}</td><td>{feeRupees(r.reconciled_paise)}</td>
      <td>{feeRupees(Math.max(r.amount_paise - r.reconciled_paise, 0))}</td>
      <td>{r.state === "approved" ? paymentStatus(r.amount_paise, r.reconciled_paise) : feeStateLabels[r.state]}</td>
    </tr>)}</tbody></table></div>
  </>;
}

export async function StudentFees({ actor }: { actor: Scope }) {
  const [rows, payments] = await Promise.all([feeRecords(actor), myFeePayments(actor)]);
  return <section className="panel stack" aria-labelledby="my-fees-title">
    <h2 id="my-fees-title">Your fees</h2>
    <p className="meta">Fees the principal approved for you, and the payments the office matched to them from the fee system. Only you, the finance office and the principal see this.</p>
    {rows.length ? <FeeTable rows={rows} label="Your fees" showStudent={false} /> : <p className="empty-state">No approved fees yet.</p>}
    <h3>Payments matched to your fees</h3>
    {payments.length ? <ul className="items" aria-label="Your matched payments">{payments.map(p => <li key={`${p.transaction_ref}:${p.fee}`}>
      <span>{feeRupees(p.amount_paise)} for {p.fee}</span> <span className="meta">· paid {p.paid_on} · reference {p.transaction_ref}</span></li>)}</ul>
      : <p className="empty-state">No payments matched yet. If you paid recently, the office matches it after the next fee-system file.</p>}
  </section>;
}

export async function PrincipalFees({ actor }: { actor: Scope }) {
  const rows = await feeRecords(actor);
  await recordOpened(actor, "fees", rows.map(r => r.student_id));
  const pending = rows.filter(r => r.state === "proposed");
  const approved = rows.filter(r => r.state === "approved");
  const total = (list: FeeRecord[], key: "amount_paise" | "reconciled_paise") => list.reduce((sum, r) => sum + r[key], 0);
  return <section className="panel stack" aria-labelledby="fee-decisions-title">
    <h2 id="fee-decisions-title">Fees waiting for your decision</h2>
    <p className="meta">The office recorded these fees. Only approved fees are matched to payments and shown to students.</p>
    {pending.length ? <ul className="items">{pending.map(r => <li key={r.id} id={`item-${r.id}`}><article className="stack" aria-label={`${r.label} · ${r.student}`}>
      <div className="row spread"><h3>{r.label} · {r.student}</h3><span className="tag tag-attention">{feeStateLabels[r.state]}</span></div>
      <p className="meta">{r.usn ? `USN ${r.usn} · ` : ""}Fee code {r.code} · {feeRupees(r.amount_paise)} · Due {r.due_on}</p>
      <ActionForm action={financeAction} context={actor} operation="fee-decide" label="Record decision">
        <input type="hidden" name="record" value={r.id} />
        <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve</option><option value="decline">Decline</option></select></label>
        <label>Reason<input name="reason" required minLength={8} maxLength={500} /></label>
      </ActionForm>
    </article></li>)}</ul> : <p className="empty-state">No fees are waiting for you.</p>}
    <dl className="row">
      <div><dt>Approved fees</dt><dd>{feeRupees(total(approved, "amount_paise"))}</dd></div>
      <div><dt>Reconciled</dt><dd>{feeRupees(total(approved, "reconciled_paise"))}</dd></div>
    </dl>
  </section>;
}

function ResolveLine({ actor, importId, line, records }: { actor: Scope; importId: string; line: ImportLine; records: FeeRecord[] }) {
  const choices = records.filter(r => r.state === "approved" && (!line.student_id || r.student_id === line.student_id) && r.reconciled_paise < r.amount_paise);
  return <div className="stack">
    {line.result !== "duplicate" && choices.length > 0 && <ActionForm action={financeAction} context={actor} operation="fee-resolve" label="Apply to this fee">
      <input type="hidden" name="import" value={importId} /><input type="hidden" name="line" value={line.line} /><input type="hidden" name="resolution" value="apply" />
      <label>Approved fee<select name="record" required defaultValue={choices[0].id}>{choices.map(r => <option key={r.id} value={r.id}>
        {r.student} · {r.label} · {feeRupees(r.amount_paise - r.reconciled_paise)} due</option>)}</select></label>
      <label>Reason<input name="reason" required minLength={8} maxLength={500} /></label>
    </ActionForm>}
    <ActionForm action={financeAction} context={actor} operation="fee-resolve" label="Exclude this line" secondary>
      <input type="hidden" name="import" value={importId} /><input type="hidden" name="line" value={line.line} /><input type="hidden" name="resolution" value="exclude" />
      <label>Reason for excluding<input name="reason" required minLength={8} maxLength={500} /></label>
    </ActionForm>
  </div>;
}

export async function OfficeFees({ actor }: { actor: Scope }) {
  const [records, batches] = await Promise.all([feeRecords(actor), feeImports(actor)]);
  await recordOpened(actor, "fees", records.map(r => r.student_id));
  return <section className="panel stack" aria-labelledby="office-fees-title">
    <h2 id="office-fees-title">Fee reconciliation</h2>
    <p className="meta">Record each student&apos;s fee for the principal to approve, then import the fee system&apos;s transaction file. NEXUS matches each line to a student and an approved fee; anything else waits here for you to apply or exclude with a reason. No money moves in NEXUS.</p>
    <details><summary>Record a fee</summary>
      <ActionForm action={financeAction} context={actor} operation="fee-record" label="Send to the principal">
        <label>Student USN<input name="usn" required maxLength={24} autoCapitalize="characters" autoCorrect="off" spellCheck={false} /></label>
        <label>Fee code<input name="code" required maxLength={40} placeholder="TUITION-2026" /></label>
        <label>Fee name<input name="label" required maxLength={120} /></label>
        <label>Amount in rupees<input name="amount" required inputMode="decimal" pattern="\d{1,9}(\.\d{1,2})?" /></label>
        <label>Due date<input name="due" type="date" required /></label>
      </ActionForm>
    </details>
    <details><summary>Import a fee-system file</summary>
      <p className="meta">Use a comma-separated file from the college fee system whose first line is exactly <code>{feeTemplate}</code>. Amounts are in rupees and dates are year-month-day. Up to 200 lines; one bad line rejects the whole file.</p>
      <ActionForm action={financeAction} context={actor} operation="fee-import" label="Import transactions">
        <label>Transaction file<input name="file" type="file" accept=".csv,text/csv,text/plain" /></label>
        <label>Or paste the file<textarea name="contents" rows={4} maxLength={40000} placeholder={sampleFile} /></label>
      </ActionForm>
    </details>
    <h3>Fees</h3>
    {records.length ? <FeeTable rows={records} label="Fees recorded by the office" showStudent /> : <p className="empty-state">No fees recorded yet.</p>}
    <h3>Imports</h3>
    {batches.length ? <ul className="items">{batches.map(b => {
      const open = b.lines.filter(l => l.result !== "matched" && !l.resolution);
      return <li key={b.id}><article className="stack" aria-label={`Import ${b.file_name}`}>
        <div className="row spread"><strong>{b.file_name}</strong><span className={open.length ? "tag tag-attention" : "tag"}>{open.length ? `${open.length} to resolve` : "All settled"}</span></div>
        <p className="meta">Imported by {b.imported_by} · {b.lines.length} lines · {b.lines.filter(l => l.result === "matched").length} matched</p>
        <ul className="items" aria-label={`Lines in ${b.file_name}`}>{b.lines.map(l => <li key={l.line}><div className="stack">
          <div className="row spread"><span>Line {l.line} · {l.transaction_ref} · {feeRupees(l.amount_paise)}</span>
            <span className={l.result === "matched" || l.resolution ? "tag" : "tag tag-attention"}>{l.resolution ? resolutionLabels[l.resolution] : resultLabels[l.result]}</span></div>
          <span className="meta">USN {l.usn}{l.student ? ` (${l.student})` : ""} · fee code {l.fee_code}{l.record ? ` (${l.record})` : ""} · paid {l.paid_on}</span>
          {l.resolution && <span className="meta">{resultLabels[l.result]}. {l.resolution === "applied" ? `Applied to ${l.applied_to}` : "Excluded"} by {l.resolved_by}: {l.resolution_reason}</span>}
          {l.result !== "matched" && !l.resolution && <details><summary>Resolve line {l.line}</summary><ResolveLine actor={actor} importId={b.id} line={l} records={records} /></details>}
        </div></li>)}</ul>
      </article></li>;
    })}</ul> : <p className="empty-state">No fee-system files imported yet.</p>}
  </section>;
}
