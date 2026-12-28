import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { oversightAction } from "../actions/oversight";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { budgetDepartments, budgets, chargeableRequests, rupees, type Budget } from "../../lib/budgets";
import { Meter, Waterfall } from "../experience/design-charts";

const stateLabel: Record<Budget["state"], string> = { submitted: "Awaiting the principal", approved: "Approved", returned: "Returned for changes" };
const HEAD_ROWS = 8;
const asRupees = (paise: string) => { const v = BigInt(paise); return `${v / 100n}${v % 100n ? `.${String(v % 100n).padStart(2, "0")}` : ""}`; };

function HeadFields({ departments, budget }: { departments: { id: string; name: string }[]; budget?: Budget }) {
  return <>{Array.from({ length: HEAD_ROWS }, (_, n) => {
    const head = budget?.heads[n];
    const department = head ? departments.find(d => d.name === head.department)?.id ?? "" : "";
    return <fieldset key={n} className="stack" style={{ minWidth: 0 }}><legend>Budget head {n + 1}{n === 0 ? "" : " (optional)"}</legend>
      <label>Head<input name={`head${n + 1}`} required={n === 0} maxLength={120} defaultValue={head?.name} /></label>
      <label>Department<select name={`department${n + 1}`} defaultValue={department}><option value="">Whole college</option>
        {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      <label>Amount in rupees<input name={`amount${n + 1}`} required={n === 0} inputMode="decimal" pattern="[0-9,]{1,15}(\.[0-9]{1,2})?" maxLength={18}
        defaultValue={head ? asRupees(head.allocated_paise) : undefined} /></label>
    </fieldset>;
  })}</>;
}

export const metadata = { title: "Budgets and spending" };

/** LE-006: approved budgets with committed and spent amounts per head, each figure traced to the records it adds up. */
export default async function Budgets({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["principal", "admin", "hod"].includes(current.role)) notFound();
  const [rows, departments, requests] = await Promise.all([budgets(current), budgetDepartments(current), chargeableRequests(current)]);
  const office = current.role === "admin", principal = current.role === "principal";
  const waiting = principal ? rows.filter(b => b.state === "submitted") : [];
  const approved = rows.filter(b => b.state === "approved");
  const drafts = office ? rows.filter(b => b.state !== "approved") : [];
  return <Chrome user={user} current={current} section="/budgets">
    <PageHeader title="Budgets and spending" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context="Budgets the principal has approved, with what is committed by authorized purchases and what has been spent under each head. Figures are recorded in NEXUS by the office; no accounts system is connected." />
    {office && <section className="panel stack" aria-labelledby="draft-title">
      <h2 id="draft-title">Draft a budget</h2>
      <ActionForm action={oversightAction} context={current} operation="budget-draft" label="Send to the principal">
        <label>Financial year (April to March)<input name="financial_year" required placeholder="2026-27" pattern="[0-9]{4}-[0-9]{2}" maxLength={7} /></label>
        <label>Budget title<input name="title" required maxLength={160} /></label>
        <HeadFields departments={departments} />
      </ActionForm>
    </section>}
    {waiting.length > 0 && <section className="panel stack" aria-labelledby="waiting-title">
      <h2 id="waiting-title">Awaiting your decision</h2>
      <ul className="items">{waiting.map(b => <li key={b.id}><article className="stack" aria-label={`Decide ${b.title}`}>
        <h3>{b.title}</h3><p className="meta">Financial year {b.financial_year} · Version {b.revision} · Drafted by {b.drafted_by} · Total {rupees(b.totals.allocated)}</p>
        <ul className="items">{b.heads.map(h => <li key={h.id} className="row spread"><span>{h.name} · {h.department ?? "Whole college"}</span><strong>{rupees(h.allocated_paise)}</strong></li>)}</ul>
        <ActionForm action={oversightAction} context={current} operation="budget-decide" label="Record decision">
          <input type="hidden" name="budget" value={b.id} /><input type="hidden" name="revision" value={b.revision} />
          <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve</option><option value="return">Return for changes</option></select></label>
          <label>Reason (needed to return)<input name="reason" maxLength={500} /></label>
        </ActionForm>
      </article></li>)}</ul>
    </section>}
    {drafts.length > 0 && <section className="panel stack" aria-labelledby="drafts-title">
      <h2 id="drafts-title">Budgets not yet approved</h2>
      <ul className="items">{drafts.map(b => <li key={b.id}><article className="stack" aria-label={b.title}>
        <div className="row spread"><h3>{b.title}</h3><span className="tag tag-attention">{stateLabel[b.state]}</span></div>
        <p className="meta">Financial year {b.financial_year} · Version {b.revision} · Total {rupees(b.totals.allocated)}{b.decision_reason ? ` · ${b.decided_by}: ${b.decision_reason}` : ""}</p>
        <details><summary className="touch">Revise and send again</summary>
          <ActionForm action={oversightAction} context={current} operation="budget-revise" label="Send revised budget">
            <input type="hidden" name="budget" value={b.id} /><input type="hidden" name="revision" value={b.revision} />
            <label>Budget title<input name="title" required maxLength={160} defaultValue={b.title} /></label>
            <HeadFields departments={departments} budget={b} />
          </ActionForm></details>
      </article></li>)}</ul>
    </section>}
    {approved.length ? approved.map(b => <section key={b.id} className="panel stack" aria-labelledby={`budget-${b.id}`}>
      <h2 id={`budget-${b.id}`}>{b.title} · {b.financial_year}</h2>
      <p className="meta">Approved by {b.decided_by}{b.decision_reason ? `: ${b.decision_reason}` : ""} · Version {b.revision}{current.role === "hod" ? " · Heads of your department only" : ""}</p>
      <dl className="metrics" aria-label={`Totals for ${b.title}`}>
        <div><dt>Allocated</dt><dd>{rupees(b.totals.allocated)}</dd></div><div><dt>Committed</dt><dd>{rupees(b.totals.committed)}</dd></div>
        <div><dt>Spent</dt><dd>{rupees(b.totals.spent)}</dd></div><div><dt>Remaining</dt><dd>{rupees(b.totals.remaining)}</dd></div></dl>
      <Waterfall title={`Where the ${b.title} money has gone`} total={Number(b.totals.allocated)} money={v => rupees(BigInt(Math.round(v)))}
        steps={b.heads.map(h => ({ label: h.name, spent: Number(h.spent_paise), committed: Number(h.committed_paise) }))} />
      <ul className="items only-phone" aria-label={`Heads of ${b.title}`}>{b.heads.map(h => <li key={h.id} className="stack">
        <div className="row spread"><strong>{h.name}</strong>{h.over && <span className="tag tag-attention">Over budget</span>}</div>
        <span className="meta">{h.department ?? "Whole college"}</span>
        <span>Allocated {rupees(h.allocated_paise)} · Committed {rupees(h.committed_paise)} · Spent {rupees(h.spent_paise)} · Remaining {rupees(h.remaining_paise)}</span>
        <Meter value={Number(h.spent_paise)} second={Number(h.committed_paise)} max={Math.max(Number(h.allocated_paise), Number(h.spent_paise) + Number(h.committed_paise))} target={Number(h.allocated_paise)}
          family={h.over ? "rose" : "mint"} label={`${h.name}: spent ${rupees(h.spent_paise)} and committed ${rupees(h.committed_paise)} of ${rupees(h.allocated_paise)}`} />
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label={`Budget heads for ${b.title}`}>
        <thead><tr><th scope="col">Head</th><th scope="col">Department</th><th scope="col">Allocated</th><th scope="col">Committed</th><th scope="col">Spent</th><th scope="col">Remaining</th></tr></thead>
        <tbody>{b.heads.map(h => <tr key={h.id}><td>{h.name}</td><td>{h.department ?? "Whole college"}</td><td>{rupees(h.allocated_paise)}</td>
          <td>{rupees(h.committed_paise)}</td><td>{rupees(h.spent_paise)}</td>
          <td>{rupees(h.remaining_paise)}{h.over && <> <span className="tag tag-attention">Over budget</span></>}
            <Meter value={Number(h.spent_paise)} second={Number(h.committed_paise)} max={Math.max(Number(h.allocated_paise), Number(h.spent_paise) + Number(h.committed_paise))} target={Number(h.allocated_paise)}
              family={h.over ? "rose" : "mint"} label={`${h.name}: spent ${rupees(h.spent_paise)} and committed ${rupees(h.committed_paise)} of ${rupees(h.allocated_paise)}`} /></td></tr>)}</tbody>
      </table></div>
      {b.heads.map(h => <details key={h.id}><summary className="touch">Where the figures for {h.name} come from</summary>
        <section className="stack" aria-label={`Sources for ${h.name}`}>
          <h3>Committed by authorized purchases</h3>
          {h.commitments.length ? <ul className="items">{h.commitments.map(c => <li key={c.request} className="stack">
            <strong>{c.item} · {c.vendor}</strong>
            <span className="meta">{c.department} · authorized by {c.authorized_by} on {c.authorized_on} for {rupees(c.authorized_paise)} · spent so far {rupees(c.spent_paise)} · still committed {rupees(c.outstanding_paise)}</span>
          </li>)}</ul> : <p className="meta">No authorized purchase is charged to this head.</p>}
          <h3>Spending recorded by the office</h3>
          {h.expenditures.length ? <ul className="items">{h.expenditures.map(x => <li key={x.id} className="stack">
            <div className="row spread"><strong>{x.reference} · {x.spent_on}</strong><span className={x.voided ? "tag tag-attention" : "tag"}>{x.voided ? `Voided · ${rupees(x.amount_paise)}` : rupees(x.amount_paise)}</span></div>
            <span className="meta">{x.description}{x.request_item ? ` · against the purchase of ${x.request_item}` : ""} · recorded by {x.recorded_by}{x.voided ? ` · voided: ${x.void_reason}` : ""}</span>
            {office && !x.voided && <ActionForm action={oversightAction} context={current} operation="budget-void" label="Void entry" secondary>
              <input type="hidden" name="entry" value={x.id} /><label>Reason for voiding<input name="reason" required maxLength={300} /></label></ActionForm>}
          </li>)}</ul> : <p className="meta">No spending recorded under this head.</p>}
        </section></details>)}
      {office && <div className="stack">
        {requests.length > 0 && <details><summary className="touch">Charge an authorized purchase to a head</summary>
          <ActionForm action={oversightAction} context={current} operation="budget-charge" label="Charge purchase">
            <label>Authorized purchase<select name="request" required defaultValue=""><option value="" disabled>Choose</option>
              {requests.map(r => <option key={r.id} value={r.id}>{r.item} · {r.department} · {r.vendor} · {rupees(r.authorized_paise)} · authorized {r.authorized_on}</option>)}</select></label>
            <label>Budget head<select name="head" required defaultValue=""><option value="" disabled>Choose</option>
              {b.heads.map(h => <option key={h.id} value={h.id}>{h.name} · {h.department ?? "Whole college"}</option>)}</select></label>
          </ActionForm></details>}
        <details><summary className="touch">Record spending under a head</summary>
          <ActionForm action={oversightAction} context={current} operation="budget-spend" label="Record spending">
            <label>Budget head<select name="head" required defaultValue=""><option value="" disabled>Choose</option>
              {b.heads.map(h => <option key={h.id} value={h.id}>{h.name} · {h.department ?? "Whole college"}</option>)}</select></label>
            <label>Amount in rupees<input name="amount" required inputMode="decimal" pattern="[0-9,]{1,15}(\.[0-9]{1,2})?" maxLength={18} /></label>
            <label>Date spent<input name="spent_on" type="date" required /></label>
            <label>Voucher or invoice reference<input name="reference" required maxLength={80} /></label>
            <label>What it was for<input name="description" required maxLength={300} /></label>
            <label>Against an authorized purchase (optional)<select name="request" defaultValue=""><option value="">None</option>
              {b.heads.flatMap(h => h.commitments.map(c => <option key={c.request} value={c.request}>{c.item} · {h.name}</option>))}</select></label>
          </ActionForm></details>
      </div>}
    </section>) : <section className="panel"><p>No approved budget to show.</p></section>}
  </Chrome>;
}
