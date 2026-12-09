import { ActionForm } from "../forms";
import { employerAction } from "../actions/employers";
import { linkableDrives, placementEmployers } from "../../lib/placement-employers";
import type { Scope } from "../../lib/scope";

// AD-028: employers behind placement drives. The office keeps contacts; the principal sees names and outcomes only.
export async function PlacementEmployers({ actor }: { actor: Scope }) {
  const office = actor.role === "admin";
  const [employers, drives] = await Promise.all([placementEmployers(actor), linkableDrives(actor)]);
  return <section className="panel stack" aria-labelledby="employers-title">
    <h2 id="employers-title">Placement employers</h2>
    <p className="meta">{office ? "Employer records the office keeps. Contact details are visible to the office only; NEXUS sends nothing to employers."
      : "Employers behind placement drives and the outcomes the office recorded. Contact details stay with the office."} Applied counts students who sent an application; offers count office-recorded offers.</p>
    {office && <details><summary>Add an employer</summary>
      <ActionForm action={employerAction} context={actor} operation="create" label="Add employer">
        <label>Employer name<input name="name" required maxLength={140} /></label>
        <label>Sector<input name="sector" required maxLength={80} /></label>
        <label>Contact person<input name="contactName" required maxLength={120} /></label>
        <label>Contact email<input name="contactEmail" type="email" required maxLength={200} /></label>
        <label>Contact phone (optional)<input name="contactPhone" type="tel" maxLength={24} /></label>
      </ActionForm>
    </details>}
    {office && employers.length > 0 && drives.length > 0 && <details><summary>Link a placement drive to an employer</summary>
      <ActionForm action={employerAction} context={actor} operation="link" label="Link drive">
        <label>Placement drive<select name="listing" required defaultValue={drives[0].id}>{drives.map(d => <option key={d.id} value={d.id}>
          {d.title} · {d.deadline}{d.employer_id ? ` · now ${employers.find(e => e.id === d.employer_id)?.name ?? "another employer"}` : ""}</option>)}</select></label>
        <label>Employer<select name="employer" required defaultValue={employers[0].id}>{employers.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
      </ActionForm>
    </details>}
    {employers.length ? <>
      <ul className="items only-phone" aria-label="Employers">{employers.map(e => <li key={e.id}><article className="stack" aria-label={e.name}>
        <div className="row spread"><strong>{e.name}</strong><span className="tag">{e.offers} {e.offers === 1 ? "offer" : "offers"}</span></div>
        <span className="meta">{e.sector} · {e.drives.length} {e.drives.length === 1 ? "drive" : "drives"} · {e.applicants} applied · {e.shortlisted} shortlisted</span>
        {office && <span className="meta">{e.contact_name} · {e.contact_email}{e.contact_phone ? ` · ${e.contact_phone}` : ""}</span>}
      </article></li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Employers"><thead><tr><th scope="col">Employer</th><th scope="col">Sector</th>
        {office && <th scope="col">Contact</th>}<th scope="col">Drives</th><th scope="col">Applied</th><th scope="col">Shortlisted</th><th scope="col">Offers</th></tr></thead>
        <tbody>{employers.map(e => <tr key={e.id}><th scope="row">{e.name}</th><td>{e.sector}</td>
          {office && <td>{e.contact_name}<br /><span className="meta">{e.contact_email}{e.contact_phone ? ` · ${e.contact_phone}` : ""}</span></td>}
          <td>{e.drives.length ? e.drives.map(d => d.title).join("; ") : "None yet"}</td><td>{e.applicants}</td><td>{e.shortlisted}</td><td>{e.offers}</td></tr>)}</tbody></table></div>
    </> : <p className="empty-state">No employers recorded yet.</p>}
    {office && employers.length > 0 && <details><summary>Update or archive an employer</summary>
      <ul className="items">{employers.map(e => <li key={e.id}><div className="stack">
        <strong>{e.name}</strong>
        <ActionForm action={employerAction} context={actor} operation="update" label={`Save ${e.name}`}>
          <input type="hidden" name="employer" value={e.id} />
          <label>Sector<input name="sector" required maxLength={80} defaultValue={e.sector} /></label>
          <label>Contact person<input name="contactName" required maxLength={120} defaultValue={e.contact_name} /></label>
          <label>Contact email<input name="contactEmail" type="email" required maxLength={200} defaultValue={e.contact_email} /></label>
          <label>Contact phone (optional)<input name="contactPhone" type="tel" maxLength={24} defaultValue={e.contact_phone ?? ""} /></label>
        </ActionForm>
        <ActionForm action={employerAction} context={actor} operation="archive" label={`Archive ${e.name}`} secondary
          confirmation="The employer leaves the list. Drives keep their history." confirmationTitle="Archive this employer?" confirmationLabel="Archive">
          <input type="hidden" name="employer" value={e.id} /></ActionForm>
      </div></li>)}</ul>
    </details>}
  </section>;
}
