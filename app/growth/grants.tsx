import { ActionForm } from "../forms";
import { grantAction } from "../actions/research-grants";
import type { Scope } from "../../lib/scope";
import { categories, grantApplications, grantCalls, rupees, stateLabels, stepLabels, type GrantApplication } from "../../lib/research-grants";
import { localeDateFormat } from "../../lib/locale-format";

// CR-034: funding calls, budgets, internal approval by the department head then the principal, and the funder's decision.
const when = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });

function Budget({ actor, item, editable }: { actor: Scope; item: GrantApplication; editable: boolean }) {
  const expected = <input type="hidden" name="expected" value={item.revision} />;
  const remove = (line: number, description: string) => editable && <ActionForm action={grantAction} context={actor} operation="remove-line" label={`Remove ${description}`} secondary>
    <input type="hidden" name="application" value={item.id} />{expected}<input type="hidden" name="line" value={line} /></ActionForm>;
  return <>
    {item.lines.length ? <>
      <ul className="items only-phone" aria-label={`Budget for ${item.title}`}>{item.lines.map(l => <li key={l.line} className="stack">
        <div className="row spread"><strong>{l.description}</strong><span>{rupees(l.amount_paise)}</span></div>
        <p className="meta">{categories[l.category]}</p>{remove(l.line, l.description)}
      </li>)}<li className="row spread"><strong>Total</strong><strong>{rupees(item.total_paise)}</strong></li></ul>
      <div className="only-laptop table-scroll"><table aria-label={`Budget table for ${item.title}`}>
        <thead><tr><th scope="col">Item</th><th scope="col">Category</th><th scope="col">Amount</th>{editable && <th scope="col">Change</th>}</tr></thead>
        <tbody>{item.lines.map(l => <tr key={l.line}><th scope="row">{l.description}</th><td>{categories[l.category]}</td><td>{rupees(l.amount_paise)}</td>
          {editable && <td>{remove(l.line, l.description)}</td>}</tr>)}</tbody>
        <tfoot><tr><th scope="row">Total</th><td></td><td><strong>{rupees(item.total_paise)}</strong></td>{editable && <td></td>}</tr></tfoot>
      </table></div></> : <p className="meta">No budget lines yet.</p>}
    <p className="meta">Limit for this call: {rupees(item.max_paise)}{item.total_paise > item.max_paise ? ` · over the limit by ${rupees(item.total_paise - item.max_paise)}` : ""}</p>
    {editable && <details><summary>Add a budget line</summary>
      <ActionForm action={grantAction} context={actor} operation="add-line" label="Add line">
        <input type="hidden" name="application" value={item.id} />{expected}
        <label>Category<select name="category" required defaultValue="equipment">{Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <label>Item<input name="description" required maxLength={200} /></label>
        <label>Amount in whole rupees<input name="amount" required inputMode="numeric" pattern="[1-9][0-9]{0,9}" /></label>
      </ActionForm></details>}
  </>;
}

function Application({ actor, item }: { actor: Scope; item: GrantApplication }) {
  const hidden = <><input type="hidden" name="application" value={item.id} /><input type="hidden" name="expected" value={item.revision} /></>;
  const applicant = actor.role === "faculty" && item.mine;
  const deciding = (actor.role === "hod" && item.state === "hod_review") || (actor.role === "principal" && item.state === "principal_review");
  return <li id={`item-${item.id}`}><article aria-label={item.title} className="stack">
    <div className="row spread"><h3>{item.title}</h3>
      <span className={["hod_review", "principal_review", "approved"].includes(item.state) ? "tag tag-attention" : "tag"}>{stateLabels[item.state]}</span></div>
    <p className="meta">{item.funder} · {item.call} · closes {item.closes_on} · {item.department} · Applicant {item.applicant}
      {item.awarded_paise !== null ? ` · Awarded ${rupees(item.awarded_paise)}` : ""}</p>
    <p style={{ whiteSpace: "pre-wrap" }}>{item.summary}</p>
    <Budget actor={actor} item={item} editable={applicant && item.state === "draft"} />
    {item.steps.length > 0 && <details><summary>Decision history ({item.steps.length})</summary>
      <ol className="items nx-timeline">{item.steps.map(s => <li key={s.seq}>{stepLabels[s.action]} · {s.actor} · {when.format(new Date(s.at))}{s.note ? ` · ${s.note}` : ""}</li>)}</ol></details>}
    {applicant && item.state === "draft" && <>
      <details><summary>Edit the draft</summary>
        <ActionForm action={grantAction} context={actor} operation="edit" label="Save draft">{hidden}
          <label>Title<input name="title" required maxLength={200} defaultValue={item.title} /></label>
          <label>Summary<textarea name="summary" required maxLength={3000} defaultValue={item.summary} /></label></ActionForm></details>
      <ActionForm action={grantAction} context={actor} operation="submit" label="Send to the department head">{hidden}</ActionForm>
    </>}
    {applicant && ["draft", "hod_review", "principal_review", "approved"].includes(item.state) &&
      <ActionForm action={grantAction} context={actor} operation="withdraw" label="Withdraw application" secondary
        confirmation="The application stops here and cannot be sent again." confirmationTitle="Withdraw application" confirmationLabel="Withdraw">{hidden}</ActionForm>}
    {deciding && <>
      <ActionForm action={grantAction} context={actor} operation="approve" label={actor.role === "hod" ? "Approve and send to the principal" : "Approve for the funder"}>{hidden}
        <label>Note (optional)<input name="note" maxLength={1000} /></label></ActionForm>
      <ActionForm action={grantAction} context={actor} operation="return" label="Return to the applicant" secondary>{hidden}
        <label>What needs to change<input name="note" required maxLength={1000} /></label></ActionForm>
    </>}
    {actor.role === "admin" && item.state === "approved" && <>
      <ActionForm action={grantAction} context={actor} operation="award" label="Record award">{hidden}
        <label>Amount awarded in whole rupees<input name="amount" required inputMode="numeric" pattern="[1-9][0-9]{0,9}" /></label>
        <label>Funder’s reference or letter<input name="note" required maxLength={1000} /></label></ActionForm>
      <ActionForm action={grantAction} context={actor} operation="not-award" label="Record not awarded" secondary>{hidden}
        <label>Funder’s reference or letter<input name="note" required maxLength={1000} /></label></ActionForm>
    </>}
  </article></li>;
}

export async function GrantApplications({ actor, departments }: { actor: Scope; departments: { id: string; name: string }[] }) {
  const [calls, applications] = await Promise.all([grantCalls(actor), grantApplications(actor)]);
  const open = calls.filter(c => c.open);
  return <section className="panel stack" aria-labelledby="grants-title">
    <h2 id="grants-title">Grant applications</h2>
    <p className="meta">The department head and then the principal approve an application before the office records the funder’s decision.
      NEXUS keeps the record only: it sends nothing to funders and moves no money.</p>
    <h3>Funding calls</h3>
    {calls.length ? <ul className="items">{calls.map(c => <li key={c.id} className="row spread">
      <span><strong>{c.title}</strong> <span className="meta">· {c.funder} · up to {rupees(c.max_paise)} · closes {c.closes_on}</span></span>
      <span className="row"><span className={c.open ? "tag" : "tag tag-attention"}>{c.open ? "Open" : "Closed"}</span>
        {actor.role === "admin" && <ActionForm action={grantAction} context={actor} operation="call-withdraw" label={`Withdraw ${c.title}`} secondary>
          <input type="hidden" name="call" value={c.id} /></ActionForm>}</span>
    </li>)}</ul> : <p className="empty-state">No funding calls recorded.</p>}
    {actor.role === "admin" && <details><summary>Record a funding call</summary>
      <ActionForm action={grantAction} context={actor} operation="call-create" label="Record call">
        <label>Funder<input name="funder" required maxLength={140} /></label>
        <label>Call<input name="title" required maxLength={160} /></label>
        <label>Closes on<input name="closes" type="date" required /></label>
        <label>Largest amount in whole rupees<input name="max" required inputMode="numeric" pattern="[1-9][0-9]{0,9}" /></label>
      </ActionForm></details>}
    {actor.role === "faculty" && open.length > 0 && departments.length > 0 && <details><summary>Start an application</summary>
      <ActionForm action={grantAction} context={actor} operation="create" label="Create draft">
        <label>Call<select name="call" required defaultValue={open[0].id}>{open.map(c => <option key={c.id} value={c.id}>{c.title} · {c.funder}</option>)}</select></label>
        <label>Department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Title<input name="title" required maxLength={200} /></label>
        <label>Summary<textarea name="summary" required maxLength={3000} /></label>
      </ActionForm></details>}
    <h3>{actor.role === "faculty" ? "My applications" : actor.role === "admin" ? "Waiting for or with a funder’s decision" : "Applications"}</h3>
    {applications.length ? <ul className="items">{applications.map(a => <Application key={a.id} actor={actor} item={a} />)}</ul> : <p className="empty-state">No grant applications to show.</p>}
  </section>;
}
