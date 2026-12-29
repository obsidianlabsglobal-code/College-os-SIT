import { recordOpened } from "../../lib/record-access";
import { ActionForm } from "../forms";
import { financeAction } from "../actions/finance";
import { feeImports, feeRecords, feeRupees, feeStateLabels, feeTemplate, myFeePayments, paymentStatus, resolutionLabels, resultLabels,
  type FeeRecord, type ImportLine } from "../../lib/fee-office";
import type { Scope } from "../../lib/scope";
import { localeDateFormat } from "../../lib/locale-format";
import styles from "./fees.module.css";

// AD-013: fee records, the principal's decision, the office's fee-system import and its exceptions, and each student's own status.
const sampleFile = feeTemplate;
/** A day as it is said everywhere else in the app: "Fri, 15 Jan 2027". */
export const feeDay = () => {
  const format = localeDateFormat({ weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return (day: string) => format.format(new Date(`${day}T00:00:00Z`)).replace(/,(?= \d{4}$)/, "");
};

function FeeTable({ rows, label }: { rows: FeeRecord[]; label: string }) {
  const day = feeDay();
  return <>
    <ul className="items only-phone" aria-label={label}>{rows.map(r => <li key={r.id}><article className="stack" aria-label={`${r.label} · ${r.student}`}>
      <div className="row spread"><strong>{r.label}</strong>
        <span className={r.state === "approved" && r.reconciled_paise < r.amount_paise ? "tag tag-attention" : "tag"}>{r.state === "approved" ? paymentStatus(r.amount_paise, r.reconciled_paise) : feeStateLabels[r.state]}</span></div>
      <span className="meta">{r.student}{r.usn ? ` · USN ${r.usn}` : ""}</span>
      <span className="meta">Fee code {r.code} · Due {day(r.due_on)}</span>
      <span>{feeRupees(r.amount_paise)} · {feeRupees(r.reconciled_paise)} paid · {feeRupees(Math.max(r.amount_paise - r.reconciled_paise, 0))} left</span>
    </article></li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={label}><thead><tr>
      <th scope="col">Student</th><th scope="col">Fee</th><th scope="col">Due</th><th scope="col">Amount</th><th scope="col">Paid</th><th scope="col">Left</th><th scope="col">Status</th>
    </tr></thead><tbody>{rows.map(r => <tr key={r.id}>
      <td>{r.student}{r.usn ? <span className="meta"> · {r.usn}</span> : null}</td>
      <td>{r.label}<span className="meta"> · {r.code}</span></td><td>{day(r.due_on)}</td><td>{feeRupees(r.amount_paise)}</td><td>{feeRupees(r.reconciled_paise)}</td>
      <td>{feeRupees(Math.max(r.amount_paise - r.reconciled_paise, 0))}</td>
      <td>{r.state === "approved" ? paymentStatus(r.amount_paise, r.reconciled_paise) : feeStateLabels[r.state]}</td>
    </tr>)}</tbody></table></div>
  </>;
}

/** A student's money: what is left to pay first, then each fee with its day, then what was paid. Fees and payments come from the same record the office sees. */
export async function StudentFees({ actor }: { actor: Scope }) {
  const [rows, payments] = await Promise.all([feeRecords(actor), myFeePayments(actor)]);
  const left = (r: FeeRecord) => Math.max(r.amount_paise - r.reconciled_paise, 0), sum = (of: (r: FeeRecord) => number) => rows.reduce((n, r) => n + of(r), 0);
  const total = sum(r => r.amount_paise), open = sum(left), next = rows.filter(left).sort((a, b) => a.due_on.localeCompare(b.due_on))[0];
  const day = feeDay();
  if (!rows.length) return <section aria-label="Your fees"><p className="empty-state">No fees for you yet. They show here once the college sets them.</p></section>;
  return <section className={styles.mine} aria-label="Your fees">
    <div className={styles.left}>
      <h2>{open ? "Left to pay" : "All paid"}</h2>
      <p className={styles.sum}>{feeRupees(open || total)}</p>
      {open > 0 && <p className={styles.by}>{left(next) < open && `${feeRupees(left(next))} of it `}by {day(next.due_on)}</p>}
      <span className={styles.paid} role="img" aria-label={`${feeRupees(total - open)} paid of ${feeRupees(total)}`}><span style={{ inlineSize: `${Math.floor(100 * (total - open) / total)}%` }} /></span>
      <p className={styles.of}>{feeRupees(total - open)} paid of {feeRupees(total)}</p>
    </div>
    <ul className={styles.fees}>{rows.map(r => <li key={r.id}>
      <span className={styles.what}><strong>{r.label}</strong><span>{left(r) ? `Pay by ${day(r.due_on)}` : `Was due ${day(r.due_on)}`} · {r.code}</span></span>
      <span className={styles.much}><strong>{feeRupees(left(r) || r.amount_paise)}</strong><span className="tag" data-tone={left(r) ? "attention" : "success"}>{paymentStatus(r.amount_paise, r.reconciled_paise)}</span></span>
    </li>)}</ul>
    <h2 className={styles.head}>What you paid</h2>
    {payments.length ? <ul className={styles.fees} aria-label="What you paid">{payments.map(p => <li key={`${p.transaction_ref}:${p.fee}`}>
      <span className={styles.what}><strong>{p.fee}</strong><span>{day(p.paid_on)} · reference {p.transaction_ref}</span></span>
      <span className={styles.much}><strong>{feeRupees(p.amount_paise)}</strong></span></li>)}</ul>
      : <p className="empty-state">Nothing here yet. Paid a few days ago? The office adds payments when it gets the next file from the fee system.</p>}
    <p className="meta">You pay in the college&apos;s own fee system, not here. Only you, the office and the principal can see this page.</p>
  </section>;
}

export async function PrincipalFees({ actor }: { actor: Scope }) {
  const rows = await feeRecords(actor);
  await recordOpened(actor, "fees", rows.map(r => r.student_id));
  const pending = rows.filter(r => r.state === "proposed"), day = feeDay();
  const approved = rows.filter(r => r.state === "approved");
  const total = (list: FeeRecord[], key: "amount_paise" | "reconciled_paise") => list.reduce((sum, r) => sum + r[key], 0);
  return <section className="panel stack" aria-labelledby="fee-decisions-title">
    <h2 id="fee-decisions-title">Fees waiting for your decision</h2>
    <p className="meta">The office recorded these fees. Only approved fees are matched to payments and shown to students.</p>
    {pending.length ? <ul className="items">{pending.map(r => <li key={r.id} id={`item-${r.id}`}><article className="stack" aria-label={`${r.label} · ${r.student}`}>
      <div className="row spread"><h3>{r.label} · {r.student}</h3><span className="tag tag-attention">{feeStateLabels[r.state]}</span></div>
      <p className="meta">{r.usn ? `USN ${r.usn} · ` : ""}Fee code {r.code} · {feeRupees(r.amount_paise)} · Due {day(r.due_on)}</p>
      <ActionForm action={financeAction} context={actor} operation="fee-decide" label="Record decision">
        <input type="hidden" name="record" value={r.id} />
        <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve</option><option value="decline">Decline</option></select></label>
        <label>Reason<input name="reason" required minLength={8} maxLength={500} /></label>
      </ActionForm>
    </article></li>)}</ul> : <p className="empty-state">No fees are waiting for you.</p>}
    <dl className="row">
      <div><dt>Approved fees</dt><dd>{feeRupees(total(approved, "amount_paise"))}</dd></div>
      <div><dt>Paid so far</dt><dd>{feeRupees(total(approved, "reconciled_paise"))}</dd></div>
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
  const day = feeDay();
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
    {records.length ? <FeeTable rows={records} label="Fees recorded by the office" /> : <p className="empty-state">No fees recorded yet.</p>}
    <h3>Imports</h3>
    {batches.length ? <ul className="items">{batches.map(b => {
      const open = b.lines.filter(l => l.result !== "matched" && !l.resolution);
      return <li key={b.id}><article className="stack" aria-label={`Import ${b.file_name}`}>
        <div className="row spread"><strong>{b.file_name}</strong><span className={open.length ? "tag tag-attention" : "tag"}>{open.length ? `${open.length} to resolve` : "All settled"}</span></div>
        <p className="meta">Imported by {b.imported_by} · {b.lines.length} lines · {b.lines.filter(l => l.result === "matched").length} matched</p>
        <ul className="items" aria-label={`Lines in ${b.file_name}`}>{b.lines.map(l => <li key={l.line}><div className="stack">
          <div className="row spread"><span>Line {l.line} · {l.transaction_ref} · {feeRupees(l.amount_paise)}</span>
            <span className={l.result === "matched" || l.resolution ? "tag" : "tag tag-attention"}>{l.resolution ? resolutionLabels[l.resolution] : resultLabels[l.result]}</span></div>
          <span className="meta">USN {l.usn}{l.student ? ` (${l.student})` : ""} · fee code {l.fee_code}{l.record ? ` (${l.record})` : ""} · paid {day(l.paid_on)}</span>
          {l.resolution && <span className="meta">{resultLabels[l.result]}. {l.resolution === "applied" ? `Applied to ${l.applied_to}` : "Excluded"} by {l.resolved_by}: {l.resolution_reason}</span>}
          {l.result !== "matched" && !l.resolution && <details><summary>Resolve line {l.line}</summary><ResolveLine actor={actor} importId={b.id} line={l} records={records} /></details>}
        </div></li>)}</ul>
      </article></li>;
    })}</ul> : <p className="empty-state">No fee-system files imported yet.</p>}
  </section>;
}
