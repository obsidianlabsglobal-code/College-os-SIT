import type { ReactNode } from "react";
import type { Scope } from "../../lib/scope";
import type { clubFinance } from "../../lib/club-finance";
import type { clubEquipment } from "../../lib/club-equipment";
import { ActionForm } from "../forms";
import { clubFinanceAction } from "../actions/club-finance";
import styles from "./event-operations.module.css";
import { viewerLocale } from "../../lib/locale-format";
import { BudgetBreakdown, ExpenseLedger } from "../experience/campus-life-charts";

function FinanceForm({current,operation,label,fields,children}:{
  current:Scope; operation:string; label:string; fields:Record<string,string>; children:ReactNode;
}) {
  return <ActionForm action={clubFinanceAction} context={current} operation={operation} label={label} secondary>
    {Object.entries(fields).map(([name,value])=><input type="hidden" key={name} name={name} value={value}/>)}
    {children}
  </ActionForm>;
}
const amount=(value:number)=>new Intl.NumberFormat(viewerLocale(),{style:"currency",currency:"INR"}).format(value/100);
const AmountField=()=> <label>Amount in rupees<input name="amount" inputMode="decimal" placeholder="500.00" required maxLength={11}/></label>;

export function ClubFinancePanel({current,club,officer,records}:{
  current:Scope; club:string; officer:boolean; records:Awaited<ReturnType<typeof clubFinance>>;
}) {
  if (!officer && current.role!=="admin") return null;
  return <section className="panel stack" aria-label="Club finances">
    <h2>Club finances</h2>
    <p className="meta">Approvals and evidence are recorded here. This page does not make payments or send messages to sponsors.</p>
    {!records.length&&<p className="empty-state">No budget or sponsorship proposals yet.</p>}
    <BudgetBreakdown money={amount} lines={records.filter(r=>r.kind==="budget").map(r=>({id:r.id,title:r.title,amount:r.amount_paise,
      spent:r.evidence.reduce((n,e)=>n+e.amount_paise,0),state:r.decision==="approved"?"approved" as const:r.decision==="declined"?"declined" as const:"waiting" as const}))}/>
    {records.map(record=><article key={record.id} id={`item-${record.id}`} className={`stack ${styles.detail}`}>
      <h3>{record.title}</h3>
      <p>{record.kind==="budget"?"Budget":"Sponsorship proposal"} · {amount(record.amount_paise)} · {record.decision==="approved"?"Approved":record.decision==="declined"?"Declined":"Awaiting office decision"}</p>
      <p className="prose-text">{record.justification}</p>
      {record.reason&&<p>Office note: {record.reason}</p>}
      {record.kind==="sponsorship" && record.sponsor_message && <div className="stack">
        <p><strong>Message to {record.sponsor_name}</strong></p>
        <p className="prose-text">{record.sponsor_message}</p>
        <p className="meta">{record.sent_at ? `Sent to the sponsor, recorded ${new Intl.DateTimeFormat(viewerLocale(),{dateStyle:"medium",timeZone:"Asia/Kolkata"}).format(record.sent_at)}.`
          : record.decision==="approved" ? "Approved. You can now send this exact message to the sponsor yourself."
          : record.decision==="declined" ? "Declined. Do not contact the sponsor about this proposal."
          : "Do not contact the sponsor until the college office approves this message."}</p>
        {officer && record.decision==="approved" && !record.sent_at &&
          <FinanceForm current={current} operation="sponsor-sent" label="Record that I sent this message" fields={{club,id:record.id}}>{null}</FinanceForm>}
      </div>}
      {record.kind==="budget" && record.decision==="approved" && <ExpenseLedger title={`Expense ledger · ${record.title}`} budget={record.amount_paise} money={amount}
        entries={record.evidence.map(e=>({key:e.office_reference,day:e.day,reference:e.office_reference,summary:e.summary,amount:e.amount_paise}))}/>}
      {record.evidence.length>0 && !(record.kind==="budget" && record.decision==="approved") && <ul className="items">{record.evidence.map(e=><li key={e.office_reference}>
        {amount(e.amount_paise)} · {e.office_reference}<p>{e.summary}</p>
      </li>)}</ul>}
      {current.role==="admin" && !record.decision && <FinanceForm current={current} operation="finance-review" label="Record office decision" fields={{club,id:record.id}}>
        <label>Decision<select name="decision"><option value="approved">Approve proposal</option><option value="declined">Decline proposal</option></select></label>
        <label>Reason<textarea name="reason" required maxLength={1200}/></label>
      </FinanceForm>}
      {current.role==="admin" && record.kind==="budget" && record.decision==="approved" && <details>
        <summary>Add spending evidence</summary>
        <FinanceForm current={current} operation="finance-evidence" label="Record expenditure evidence" fields={{club,id:record.id}}>
          <AmountField/><label>Office reference<input name="reference" required maxLength={120}/></label>
          <label>What was documented?<textarea name="summary" required maxLength={1200}/></label>
        </FinanceForm>
      </details>}
    </article>)}
    {officer && <details className={styles.detail}>
      <summary>Prepare a budget or sponsorship proposal</summary>
      <FinanceForm current={current} operation="finance-request" label="Submit to college office" fields={{club}}>
        <label>Proposal type<select name="kind"><option value="budget">Budget</option><option value="sponsorship">Sponsorship proposal</option></select></label>
        <label>Proposal title<input name="title" required maxLength={120}/></label>
        <AmountField/>
        <label>Purpose and breakdown<textarea name="purpose" required maxLength={2000}/></label>
        <label>Sponsor organization (sponsorship only)<input name="sponsor" maxLength={160}/></label>
        <label>Message to the sponsor (sponsorship only)<textarea name="message" maxLength={4000}/></label>
        <p className="meta">The college office approves a sponsorship message before anyone contacts the sponsor.</p>
      </FinanceForm>
    </details>}
  </section>;
}

export function EquipmentCustody({current,booking,custodian,custody,date}:{
  current:Scope; booking:{id:string;state:string;own:boolean}; custodian:boolean;
  custody:Awaited<ReturnType<typeof clubEquipment>> extends Map<string,infer T>?T|undefined:never;
  date:Intl.DateTimeFormat;
}) {
  if (!custody) return null;
  const canCheckout=booking.state==="confirmed" && !custody.checked_out_at && custody.near_slot;
  const canReturn=!!custody.checked_out_at && !custody.returned_at;
  const canAct=custodian && !booking.own;
  return <div className={styles.detail}>
    {custody.checked_out_at && <p>Handed over {date.format(custody.checked_out_at)} · {custody.checkout_note}</p>}
    {custody.returned_at && <p>Returned {date.format(custody.returned_at)} · {custody.condition==="ready"?"Ready to use":custody.inspection_cleared_at?"Inspection cleared":"Needs inspection"} · {custody.return_note}</p>}
    {canAct && custody.condition==="inspection" && !custody.inspection_cleared_at &&
      <FinanceForm current={current} operation="equipment-clear" label="Confirm inspection cleared" fields={{booking:booking.id}}>{null}</FinanceForm>}
    {canAct && canCheckout && <FinanceForm current={current} operation="equipment-checkout" label="Record equipment handover" fields={{booking:booking.id}}>
      <label>Handover condition<textarea name="note" required maxLength={600}/></label>
    </FinanceForm>}
    {canAct && canReturn && <FinanceForm current={current} operation="equipment-return" label="Record equipment return" fields={{booking:booking.id}}>
      <label>Return condition<select name="condition"><option value="ready">Ready to use</option><option value="inspection">Needs inspection</option></select></label>
      <label>Reconciliation note<textarea name="note" required maxLength={600}/></label>
    </FinanceForm>}
  </div>;
}
