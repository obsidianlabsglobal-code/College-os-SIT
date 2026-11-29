import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { leadershipAction } from "../actions/leadership";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { agreements, partnershipChoices, type Agreement } from "../../lib/partnerships";

const stateLabel: Record<string, string> = { proposed: "Awaiting the principal", approved: "Approved", returned: "Returned" };

/** LE-013: industry agreements and who is responsible for what, by when. */
export default async function Partnerships({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role === "student") notFound();
  const [rows, choices] = await Promise.all([agreements(current), partnershipChoices(current)]);
  const admin = current.role === "admin";
  const tag = (a: Agreement) => <span className={a.state === "approved" ? "tag" : "tag tag-attention"}>
    {stateLabel[a.state]}{a.state === "approved" ? (a.active ? " · in force" : " · not in force") : ""}</span>;
  const open = rows.flatMap(a => a.responsibilities.filter(r => !r.done).map(r => ({ ...r, partner: a.partner })));
  return <Chrome user={user} current={current} section="/partnerships">
    <PageHeader title="Industry partnerships" parent={{ href: `/?${workspaceQuery(current)}`, label: "Workspace" }}
      context="Agreements the office records and the principal approves, with a named person responsible for each commitment." />
    {open.length > 0 && <section className="panel stack" aria-labelledby="commitments-title">
      <h2 id="commitments-title">Open commitments</h2>
      <ul className="items only-phone">{open.map(r => <li key={r.id} className="stack"><strong>{r.task}</strong>
        <span className="meta">{r.partner} · {r.owner} · Due {r.due_on}</span><span className={r.overdue ? "tag tag-attention" : "tag"}>{r.overdue ? "Overdue" : "Open"}</span></li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Open commitments">
        <thead><tr><th scope="col">Commitment</th><th scope="col">Partner</th><th scope="col">Responsible</th><th scope="col">Due</th><th scope="col">Status</th></tr></thead>
        <tbody>{open.map(r => <tr key={r.id}><td>{r.task}</td><td>{r.partner}</td><td>{r.owner}</td><td>{r.due_on}</td>
          <td><span className={r.overdue ? "tag tag-attention" : "tag"}>{r.overdue ? "Overdue" : "Open"}</span></td></tr>)}</tbody>
      </table></div>
    </section>}
    {admin && <section className="panel stack" aria-labelledby="record-title">
      <h2 id="record-title">Record an agreement</h2>
      <ActionForm action={leadershipAction} context={current} operation="agreement-record" label="Send to the principal">
        <label>Partner<input name="partner" required maxLength={160} /></label>
        <label>Purpose and terms<textarea name="purpose" required maxLength={1000} /></label>
        <label>Department<select name="department" defaultValue=""><option value="">Whole college</option>
          {choices.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Starts<input name="starts" type="date" required /></label>
        <label>Ends<input name="ends" type="date" required /></label>
      </ActionForm>
    </section>}
    <section className="panel stack" aria-labelledby="agreements-title">
      <h2 id="agreements-title">Agreements</h2>
      {rows.length ? <ul className="items">{rows.map(a => <li key={a.id}><article className="stack" aria-label={a.partner}>
        <div className="row spread"><h3>{a.partner}</h3>{tag(a)}</div>
        <p>{a.purpose}</p>
        <p className="meta">{a.department ?? "Whole college"} · {a.starts_on} to {a.ends_on} · Recorded by {a.recorded_by}{a.decided_by ? ` · ${a.decided_by}: ${a.decision_reason}` : ""}</p>
        {a.responsibilities.length > 0 && <ul className="items" aria-label={`Responsibilities for ${a.partner}`}>{a.responsibilities.map(r => <li key={r.id} className="row spread">
          <span><strong>{r.task}</strong> · {r.owner} · Due {r.due_on}</span>
          <span className="row"><span className={r.overdue ? "tag tag-attention" : "tag"}>{r.done ? "Done" : r.overdue ? "Overdue" : "Open"}</span>
            {r.mine && !r.done && <ActionForm action={leadershipAction} context={current} operation="responsibility-done" label="Mark done" secondary>
              <input type="hidden" name="responsibility" value={r.id} /></ActionForm>}</span></li>)}</ul>}
        {current.role === "principal" && a.state === "proposed" && !a.mine && <ActionForm action={leadershipAction} context={current} operation="agreement-decide" label="Record decision">
          <input type="hidden" name="agreement" value={a.id} />
          <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve</option><option value="return">Return</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>}
        {admin && a.state === "approved" && <details><summary className="touch">Assign a responsibility</summary>
          <ActionForm action={leadershipAction} context={current} operation="responsibility-assign" label="Assign">
            <input type="hidden" name="agreement" value={a.id} />
            <label>Commitment<input name="task" required maxLength={300} /></label>
            <label>Responsible<select name="owner" required defaultValue=""><option value="" disabled>Choose</option>
              {choices.owners.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
            <label>Due<input name="due" type="date" required min={a.starts_on} max={a.ends_on} /></label>
          </ActionForm></details>}
      </article></li>)}</ul> : <p>No agreements to show.</p>}
    </section>
  </Chrome>;
}
