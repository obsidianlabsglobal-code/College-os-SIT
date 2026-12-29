import { ActionForm } from "../forms";
import { financeAction } from "../actions/finance";
import { feeRupees } from "../../lib/fee-office";
import { feeDay } from "./fees";
import { billablePurchases, invoices, invoiceStateLabels, invoiceStepLabels, invoiceSummary, type Invoice } from "../../lib/finance-invoices";
import type { Scope } from "../../lib/scope";

// AD-030: the office records invoices from fictional vendors, the principal approves or returns them with a reason, and the
// office marks approved invoices paid against a fictional reference and reconciles them against the statement.
function Steps({ invoice }: { invoice: Invoice }) {
  return <details><summary>History ({invoice.steps.length})</summary>
    <ol className="items" aria-label={`History of invoice ${invoice.invoice_number}`}>{invoice.steps.map(s => <li key={s.seq}>
      <span>{invoiceStepLabels[s.action]} · {s.actor}</span>{s.note && <span className="meta"> · {s.note}</span>}</li>)}</ol>
  </details>;
}

function Hidden({ invoice }: { invoice: Invoice }) {
  return <><input type="hidden" name="invoice" value={invoice.id} /><input type="hidden" name="expected" value={invoice.revision} /></>;
}

export async function FinanceInvoices({ actor }: { actor: Scope }) {
  const [rows, purchases] = await Promise.all([invoices(actor), billablePurchases(actor)]);
  const office = actor.role === "admin";
  const summary = invoiceSummary(rows), day = feeDay();
  return <section className="panel stack" aria-labelledby="invoices-title">
    <h2 id="invoices-title">Invoices</h2>
    <p className="meta">{office ? "Record each vendor invoice for the principal to approve. After approval, mark it paid with the payment reference and reconcile it against the statement line."
      : "Approve or return invoices the office recorded, with a reason."} An invoice for an authorized purchase request must match the vendor and amount the principal authorized. Nothing is paid or sent from NEXUS.</p>
    <dl className="row">
      <div><dt>Waiting for the principal</dt><dd>{summary.waiting}</dd></div>
      <div><dt>Approved, not yet paid</dt><dd>{feeRupees(summary.toPay)}</dd></div>
      <div><dt>Paid, not yet reconciled</dt><dd>{summary.unreconciled}</dd></div>
      <div><dt>Reconciled</dt><dd>{feeRupees(summary.reconciled)}</dd></div>
    </dl>
    {office && <details><summary>Record an invoice</summary>
      <ActionForm action={financeAction} context={actor} operation="invoice-record" label="Send to the principal">
        <label>Authorized purchase (optional)<select name="purchase" defaultValue="">
          <option value="">Not for a purchase request</option>
          {purchases.map(p => <option key={p.id} value={p.id}>{p.item} × {p.quantity} · {p.department} · {p.vendor} · {feeRupees(p.amount_paise)}</option>)}</select></label>
        <label>Vendor<input name="vendor" required maxLength={140} /></label>
        <label>Invoice number<input name="number" required maxLength={40} /></label>
        <label>What it is for<textarea name="description" required maxLength={1000} /></label>
        <label>Amount in rupees<input name="amount" required inputMode="decimal" pattern="\d{1,9}(\.\d{1,2})?" /></label>
        <label>Invoice date<input name="invoiceDate" type="date" required /></label>
        <label>Due date<input name="due" type="date" required /></label>
      </ActionForm>
    </details>}
    {rows.length ? <ul className="items">{rows.map(v => <li key={v.id} id={`item-${v.id}`}><article className="stack" aria-label={`${v.vendor} · ${v.invoice_number}`}>
      <div className="row spread"><h3>{v.vendor} · {v.invoice_number}</h3>
        <span className={["awaiting_approval", "returned", "paid"].includes(v.state) ? "tag tag-attention" : "tag"}>{invoiceStateLabels[v.state]}</span></div>
      <p>{v.description}</p>
      {v.purchase && <p className="meta">For the authorized purchase of {v.purchase.item} × {v.purchase.quantity} ({v.purchase.department}) from {v.purchase.vendor} at {feeRupees(v.purchase.amount_paise)}.
        Authorized by {v.purchase.authorized_by}: {v.purchase.reason}</p>}
      <p className="meta">{feeRupees(v.amount_paise)} · Invoice date {day(v.invoice_date)} · Due {day(v.due_on)}
        {v.payment_reference ? ` · Paid ${v.paid_on ? day(v.paid_on) : ""}, reference ${v.payment_reference}` : ""}{v.statement_line ? ` · Statement line ${v.statement_line}` : ""}</p>
      {!office && v.state === "awaiting_approval" && <div className="row">
        <ActionForm action={financeAction} context={actor} operation="invoice-approve" label="Approve">
          <Hidden invoice={v} /><label>Reason for approving<input name="note" required minLength={8} maxLength={500} /></label></ActionForm>
        <ActionForm action={financeAction} context={actor} operation="invoice-return" label="Return to the office" secondary>
          <Hidden invoice={v} /><label>What needs to change<input name="note" required minLength={8} maxLength={500} /></label></ActionForm>
      </div>}
      {office && v.state === "returned" && <details><summary>Correct and send again</summary>
        <ActionForm action={financeAction} context={actor} operation="invoice-resend" label="Send to the principal again">
          <Hidden invoice={v} />
          <label>What it is for<textarea name="description" required maxLength={1000} defaultValue={v.description} /></label>
          <label>Amount in rupees<input name="amount" required inputMode="decimal" defaultValue={String(v.amount_paise / 100)} /></label>
          <label>Due date<input name="due" type="date" required defaultValue={v.due_on} /></label>
          <label>What you changed<input name="note" required minLength={8} maxLength={500} /></label>
        </ActionForm></details>}
      {office && v.state === "approved" && <details><summary>Mark paid</summary>
        <ActionForm action={financeAction} context={actor} operation="invoice-pay" label="Mark paid">
          <Hidden invoice={v} />
          <label>Payment reference<input name="payment" required maxLength={40} /></label>
          <label>Payment date<input name="paidOn" type="date" required /></label>
        </ActionForm></details>}
      {office && v.state === "paid" && <details><summary>Reconcile with the statement</summary>
        <ActionForm action={financeAction} context={actor} operation="invoice-reconcile" label="Reconcile">
          <Hidden invoice={v} />
          <label>Statement line reference<input name="statement" required maxLength={40} /></label>
          <label>Payment reference on the statement<input name="payment" required maxLength={40} /></label>
          <label>Amount on the statement in rupees<input name="amount" required inputMode="decimal" /></label>
        </ActionForm></details>}
      {office && ["awaiting_approval", "returned", "approved"].includes(v.state) && <details><summary>Cancel this invoice</summary>
        <ActionForm action={financeAction} context={actor} operation="invoice-cancel" label="Cancel invoice" secondary>
          <Hidden invoice={v} /><label>Reason for cancelling<input name="note" required minLength={8} maxLength={500} /></label></ActionForm></details>}
      <Steps invoice={v} />
    </article></li>)}</ul> : <p className="empty-state">No invoices recorded yet.</p>}
  </section>;
}
