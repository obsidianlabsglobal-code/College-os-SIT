import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { procurementAction } from "../actions/procurement";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import { MIN_PROPOSALS, purchaseRequests, requestDepartments, type PurchaseRequest } from "../../lib/procurement";
import { invoiceStateLabels } from "../../lib/finance-invoices";
import { rupees as fromPaise } from "../../lib/budgets";
import { localeNumberFormat } from "../../lib/locale-format";

const stateLabel: Record<PurchaseRequest["state"], string> = { open: "Office collecting proposals", submitted: "With the principal",
  authorized: "Authorized", declined: "Declined", withdrawn: "Withdrawn" };
const rupees = localeNumberFormat({ style: "currency", currency: "INR" });

/** AD-015: what the principal sees of the department's approved budget before authorizing, and what was recorded after. */
function BudgetLine({ r }: { r: PurchaseRequest }) {
  const b = r.balance;
  if (b) return <p className="meta">{!b.approved
    ? "No budget is approved for this financial year. An authorization will be recorded as outside a budget."
    : b.available_paise === null ? "No head of this year's approved budget covers this department, so no proposal can be authorized."
      : `Remaining budget balance: ${fromPaise(b.available_paise)} (largest head: ${b.head}). A proposal above this cannot be authorized.`}</p>;
  if (r.budget_check === "within" && r.budget_available_paise) return <p className="meta">Authorized within the budget balance of {fromPaise(r.budget_available_paise)} at the time.</p>;
  if (r.budget_check === "no_budget") return <p className="meta">Authorized outside a budget: none was approved for that financial year.</p>;
  return null;
}

function Proposals({ r }: { r: PurchaseRequest }) {
  if (!r.proposals.length) return <p className="meta">No proposals recorded yet.</p>;
  const note = (p: PurchaseRequest["proposals"][number]) => [p.lowest && "Lowest price", p.chosen && "Authorized", p.note].filter(Boolean).join(" · ");
  return <>
    <ul className="items only-phone" aria-label={`Proposals for ${r.item}`}>{r.proposals.map(p => <li key={p.id} className="stack">
      <strong>{p.vendor}</strong><span>{rupees.format(Number(p.amount))} · {p.delivery_days} days to deliver</span>
      {note(p) && <span className="meta">{note(p)}</span>}</li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={`Proposals for ${r.item}`}>
      <thead><tr><th scope="col">Vendor</th><th scope="col">Quoted amount</th><th scope="col">Days to deliver</th><th scope="col">Notes</th></tr></thead>
      <tbody>{r.proposals.map(p => <tr key={p.id}><td>{p.vendor}</td><td>{rupees.format(Number(p.amount))}</td><td>{p.delivery_days}</td><td>{note(p)}</td></tr>)}</tbody>
    </table></div>
  </>;
}

/** AD-015: the purchase order the office issued, the goods' receipt and the invoice that bills the request. */
function OrderLine({ r, current }: { r: PurchaseRequest; current: Scope }) {
  if (r.state !== "authorized") return null;
  const canReceive = r.order_reference && !r.received_on && (current.role === "admin" || r.mine);
  return <div className="stack" aria-label={`Order for ${r.item}`}>
    <p className="meta">{r.order_reference ? `Order ${r.order_reference} issued on ${r.ordered_on} by ${r.ordered_by}.` : "The office has not recorded the order yet."}</p>
    {r.received_on && <p className="meta">Received on {r.received_on}, recorded by {r.received_by}: {r.received_note}</p>}
    {r.invoice && <p className="meta">Invoice {r.invoice.invoice_number}: {invoiceStateLabels[r.invoice.state]}.</p>}
    {current.role === "admin" && !r.order_reference && <ActionForm action={procurementAction} context={current} operation="order" label="Record order">
      <input type="hidden" name="request" value={r.id} />
      <label>Order reference<input name="reference" required maxLength={40} pattern="[A-Za-z0-9][A-Za-z0-9/_\-]{1,39}" /></label>
      <label>Order date<input name="ordered_on" type="date" required /></label>
    </ActionForm>}
    {canReceive && <ActionForm action={procurementAction} context={current} operation="receive" label="Record receipt">
      <input type="hidden" name="request" value={r.id} />
      <label>Date received<input name="received_on" type="date" required /></label>
      <label>What arrived<input name="note" required maxLength={500} /></label>
    </ActionForm>}
  </div>;
}

export const metadata = { title: "Purchase requests" };

/** AD-015: purchase requests, the office's comparison of vendor proposals, and the principal's authorization. */
export default async function Procurement({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["faculty", "hod", "admin", "principal"].includes(current.role)) notFound();
  const [requests, departments] = await Promise.all([purchaseRequests(current), requestDepartments(current)]);
  return <Chrome user={user} current={current} section="/procurement">
    <PageHeader title="Purchase requests" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context={`The office compares at least ${MIN_PROPOSALS} vendor proposals for each request. The principal authorizes one, or declines, with a reason. The office then records the order it issued and the goods' receipt, and payment is recorded on the finance invoice. NEXUS sends nothing to vendors and moves no money.`} />

    {departments.length > 0 && <section className="panel stack" aria-labelledby="request-title">
      <h2 id="request-title">Request goods</h2>
      <ActionForm action={procurementAction} context={current} operation="request" once label="Send request">
        <label>Department<select name="department" required defaultValue={departments.length === 1 ? departments[0].id : ""}>
          {departments.length > 1 && <option value="" disabled>Choose</option>}
          {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Item<input name="item" required maxLength={160} /></label>
        <label>Quantity<input name="quantity" type="number" min={1} max={10000} required /></label>
        <label>Purpose<textarea name="purpose" required maxLength={1000} rows={3} /></label>
        <label>Needed by<input name="needed_by" type="date" required /></label>
      </ActionForm>
    </section>}

    <section className="panel stack" aria-labelledby="requests-title">
      <h2 id="requests-title">{current.role === "principal" ? "Requests sent for authorization" : "Requests"}</h2>
      {requests.length ? <ul className="items">{requests.map(r => <li key={r.id} id={`purchase-${r.id}`}><article className="stack" aria-label={r.item}>
        <div className="row spread"><h3>{r.item} × {r.quantity}</h3>
          <span className={r.state === "submitted" || r.state === "open" ? "tag tag-attention" : "tag"}>{stateLabel[r.state]}</span></div>
        <p>{r.purpose}</p>
        <p className="meta">{r.department} · Requested by {r.requester} · Needed by {r.needed_by}</p>
        <Proposals r={r} />
        <BudgetLine r={r} />
        {r.recommendation && <p className="meta">Office recommendation from {r.submitted_by}: {r.recommendation}</p>}
        {r.decision_reason && <p className="meta">{r.decided_by}: {r.decision_reason}</p>}
        <OrderLine r={r} current={current} />
        {current.role === "admin" && r.state === "open" && <>
          <details><summary>Add a proposal</summary>
            <ActionForm action={procurementAction} context={current} operation="proposal" label="Record proposal">
              <input type="hidden" name="request" value={r.id} />
              <label>Vendor<input name="vendor" required maxLength={160} /></label>
              <label>Quoted amount in rupees<input name="amount" required inputMode="decimal" pattern="[0-9]{1,10}(\.[0-9]{1,2})?" /></label>
              <label>Days to deliver<input name="delivery_days" type="number" min={0} max={365} required /></label>
              <label>Note (optional)<input name="note" maxLength={500} /></label>
            </ActionForm></details>
          {r.proposals.length >= MIN_PROPOSALS && <ActionForm action={procurementAction} context={current} operation="submit" label="Send to the principal">
            <input type="hidden" name="request" value={r.id} />
            <label>Recommendation<input name="recommendation" required maxLength={500} /></label>
          </ActionForm>}
        </>}
        {current.role === "principal" && r.state === "submitted" && <ActionForm action={procurementAction} context={current} operation="decide" label="Record decision">
          <input type="hidden" name="request" value={r.id} />
          <label>Decision<select name="choice" required defaultValue=""><option value="" disabled>Choose</option>
            {r.proposals.map(p => <option key={p.id} value={p.id}>Authorize {p.vendor} ({rupees.format(Number(p.amount))})</option>)}
            <option value="decline">Decline the request</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>}
        {r.mine && ["open", "submitted"].includes(r.state) && <ActionForm action={procurementAction} context={current} operation="withdraw" label="Withdraw request" secondary>
          <input type="hidden" name="request" value={r.id} /></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No purchase requests yet.</p>}
    </section>
  </Chrome>;
}
