import { ActionForm } from "../forms";
import { equipmentAction } from "../actions/equipment";
import type { EquipmentRequest, LifecycleItem, Lifecycle, RequestableItem } from "../../lib/equipment";
import type { Scope } from "../../lib/scope";
import type { HistoryStep } from "../../lib/record-history";
import { RecordHistory } from "../record-history";
import { viewerLocale } from "../../lib/locale-format";

const requestState: Record<EquipmentRequest["state"], string> = { requested: "Requested", approved: "Approved", declined: "Declined", cancelled: "Cancelled",
  issued: "Handed over", returned: "Returned" };
const condition: Record<string, string> = { good: "good", damaged: "damaged", lost: "lost" };
export const lifecycleLabel: Record<Lifecycle, string> = { in_service: "In service", under_repair: "Under repair", retired: "Retired", disposed: "Disposed" };
const changeOptions: Record<Lifecycle, Lifecycle[]> = { in_service: ["under_repair", "retired"], under_repair: ["in_service", "retired"], retired: ["in_service", "disposed"], disposed: [] };
const changeLabel: Record<Lifecycle, string> = { in_service: "Return to service", under_repair: "Send for repair", retired: "Retire", disposed: "Propose disposal to the principal" };

/** OP-003: members ask for equipment for dates and a purpose; a supervising teacher endorses a student's request; the office
 * decides and hands it over, which opens the loan. */
export function EquipmentRequests({ current, items, requests, teachers, steps }: { current: Scope; items: RequestableItem[]; requests: EquipmentRequest[];
  teachers: { id: string; name: string }[]; steps: Map<string, HistoryStep[]> }) {
  const admin = current.role === "admin";
  return <section className="panel stack" aria-labelledby="equipment-requests-title">
    <h2 id="equipment-requests-title">{admin ? "Equipment requests" : "Borrow equipment"}</h2>
    {!admin && current.role !== "principal" && items.length > 0 && <details><summary className="touch">Ask for equipment</summary>
      <ActionForm action={equipmentAction} context={current} operation="request" once label="Send request">
        <label>Equipment<select name="item" required defaultValue=""><option value="" disabled>Choose</option>
          {items.map(e => <option key={e.id} value={e.id}>{e.name} · {e.location}</option>)}</select></label>
        <label>Purpose<input name="purpose" required maxLength={300} /></label>
        <label>From<input type="date" name="from" required /></label>
        <label>Return by<input type="date" name="to" required /></label>
        {current.role === "student" && <label>Supervising teacher<select name="supervisor" required defaultValue=""><option value="" disabled>Choose</option>
          {teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
      </ActionForm></details>}
    {requests.length ? <ul className="items">{requests.map(r => <li key={r.id} id={`item-${r.id}`}><article aria-label={`${r.item} · ${r.purpose}`} className="stack">
      <div className="row spread"><h3>{r.item}</h3><span className={r.state === "requested" || r.hand_over_today ? "tag tag-attention" : "tag"}>
        {requestState[r.state]}{r.state === "returned" && r.condition ? ` · ${condition[r.condition]}` : ""}</span></div>
      <p className="meta">{r.from_on === r.to_on ? r.from_on : `${r.from_on} to ${r.to_on}`} · {r.purpose} · {r.requester}{r.supervisor ? ` · supervised by ${r.supervisor}` : ""} · {r.location}</p>
      {r.endorse_reason && <p className="meta">Supervisor: {r.endorse_reason}</p>}
      {r.awaiting_supervisor && <p className="meta">Waiting for the supervising teacher, then the office.</p>}
      {r.reason && <p className="meta">Decision: {r.reason}</p>}
      {r.supervising && r.awaiting_supervisor && <ActionForm action={equipmentAction} context={current} operation="endorse" label="Send to the office">
        <input type="hidden" name="request" value={r.id} />
        <label>Your decision<select name="decision" defaultValue="approved"><option value="approved">Endorse</option><option value="declined">Decline</option></select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>}
      {admin && r.state === "requested" && !r.awaiting_supervisor && <ActionForm action={equipmentAction} context={current} operation="decide" label="Record decision">
        <input type="hidden" name="request" value={r.id} />
        <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="declined">Decline</option></select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>}
      {admin && r.hand_over_today && <ActionForm action={equipmentAction} context={current} operation="hand-over" label="Hand over now">
        <input type="hidden" name="request" value={r.id} /></ActionForm>}
      {admin && r.state === "approved" && <details><summary className="touch">Withdraw the approval</summary>
        <p className="meta">For an item that broke, or a student whose induction lapsed, after approval. The dates are released and the student sees your reason.</p>
        <ActionForm action={equipmentAction} context={current} operation="decide" label="Withdraw approval" secondary>
          <input type="hidden" name="request" value={r.id} /><input type="hidden" name="decision" value="declined" />
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm></details>}
      {admin && r.state === "issued" && <p className="meta">Record the return and its condition under Loans and custody.</p>}
      {r.mine && (r.state === "requested" || r.state === "approved") && <ActionForm action={equipmentAction} context={current} operation="cancel" label="Cancel request" secondary>
        <input type="hidden" name="request" value={r.id} /></ActionForm>}
      <RecordHistory steps={steps.get(r.id)} />
    </article></li>)}</ul> : <p className="empty-state">No equipment requests.</p>}
  </section>;
}

/** OP-005: every item's lifecycle state, custodian and history. The office records changes; the principal decides disposals. */
export function EquipmentRegister({ current, items, steps }: { current: Scope; items: LifecycleItem[]; steps: Map<string, HistoryStep[]> }) {
  if (!items.length) return null;
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const proposals = items.filter(e => e.proposal);
  const changeable = items.filter(e => changeOptions[e.lifecycle].length > 0 && !e.proposal);
  const custody = (e: LifecycleItem) => e.custodian ? `With ${e.custodian} until ${e.due_on}` : "In the store";
  const history = (e: LifecycleItem) => <>{e.history.length > 0 && <details><summary className="touch">State changes of {e.name}</summary><ol className="items">{e.history.map((h, n) => <li key={n} className="meta">
    {when.format(new Date(h.at))} · {lifecycleLabel[h.from_state]} to {lifecycleLabel[h.to_state]}{h.state === "proposed" ? " (waiting for the principal)" : h.state === "declined" ? " (declined)" : ""} · {h.by}: {h.reason}
    {h.decider && ` · ${h.decider}: ${h.decision_reason}`}</li>)}</ol></details>}
    <RecordHistory steps={steps.get(e.id)} label={`Loans, moves and services of ${e.name}`} /></>;
  return <section className="panel stack" aria-labelledby="register-title">
    <h2 id="register-title">Equipment register</h2>
    <p className="meta">Where each item is, who holds it, and its state from service to disposal.</p>
    <ul className="items only-phone">{items.map(e => <li key={e.id} className="stack">
      <div className="row spread"><strong>{e.name}</strong><span className={e.lifecycle === "in_service" ? "tag" : "tag tag-attention"}>{lifecycleLabel[e.lifecycle]}</span></div>
      <span className="meta">{e.location} · {custody(e)}</span>{history(e)}</li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label="Equipment register">
      <thead><tr><th scope="col">Equipment</th><th scope="col">Location</th><th scope="col">Custody</th><th scope="col">State</th><th scope="col">History</th></tr></thead>
      <tbody>{items.map(e => <tr key={e.id}><th scope="row">{e.name}</th><td>{e.location}</td><td>{custody(e)}</td>
        <td><span className={e.lifecycle === "in_service" ? "tag" : "tag tag-attention"}>{lifecycleLabel[e.lifecycle]}</span></td>
        <td>{(steps.get(e.id)?.length ?? 0) + e.history.length ? `${(steps.get(e.id)?.length ?? 0)} recorded ${(steps.get(e.id)?.length ?? 0) === 1 ? "step" : "steps"}` : "—"}</td></tr>)}</tbody>
    </table>{items.some(e => e.history.length || steps.get(e.id)?.length) && <div className="stack">{items.map(e => <div key={e.id}>{history(e)}</div>)}</div>}</div>
    {proposals.length > 0 && <div className="stack" role="group" aria-label="Disposals waiting for the principal"><h3>Disposals waiting for the principal</h3>
      <ul className="items">{proposals.map(e => <li key={e.id} id={`item-${e.id}`}><article aria-label={`Disposal of ${e.name}`} className="stack">
        <p><strong>{e.name}</strong> · {e.location}</p><p className="meta">Proposed by {e.proposal!.proposer}: {e.proposal!.reason}</p>
        {current.role === "principal" && <ActionForm action={equipmentAction} context={current} operation="disposal" label="Record decision">
          <input type="hidden" name="change" value={e.proposal!.id} />
          <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve disposal</option><option value="declined">Keep it retired</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>}
      </article></li>)}</ul></div>}
    {current.role === "admin" && changeable.length > 0 && <details><summary className="touch">Change an item’s state</summary>
      <ActionForm action={equipmentAction} context={current} operation="lifecycle" label="Record change">
        <label>Equipment<select name="item" required defaultValue=""><option value="" disabled>Choose</option>
          {changeable.map(e => <option key={e.id} value={e.id}>{e.name} · {lifecycleLabel[e.lifecycle]}</option>)}</select></label>
        <label>Change<select name="to" required defaultValue=""><option value="" disabled>Choose</option>
          {(["under_repair", "in_service", "retired", "disposed"] as const).map(to => <option key={to} value={to}>{changeLabel[to]}</option>)}</select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm></details>}
  </section>;
}
