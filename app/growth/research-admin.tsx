import { researchAdministration } from "../../lib/research-admin";
import { rupees } from "../../lib/research-grants";
import type { Scope } from "../../lib/scope";

// AD-027: research administration overview — grants, invention disclosures and project milestones, each as the role may read them.
export async function ResearchAdministration({ actor }: { actor: Scope }) {
  const view = await researchAdministration(actor);
  if (!view) return null;
  return <section className="panel stack" aria-labelledby="research-admin-title">
    <h2 id="research-admin-title">Research administration</h2>
    <p className="meta">{actor.role === "admin" ? "Grant applications the college approved, and the funders' decisions. Project records stay with departments and the principal."
      : actor.role === "hod" ? "Grant applications and approved projects in your departments, with milestones that are past due."
      : "Grant applications department heads approved, invention disclosures you review (counts only), and milestones on projects disclosed to the institution."}</p>
    <h3>Grants</h3>
    {view.grants.rows.length ? <dl className="row">{view.grants.rows.map(row => <div key={row.state}><dt>{row.label}</dt><dd>{row.count}</dd></div>)}</dl> : <p className="empty-state">No grant applications to show.</p>}
    <p className="meta">Requested in applications sent for approval: {rupees(view.grants.requested_paise)} · Awarded by funders: {rupees(view.grants.awarded_paise)}</p>
    {view.disclosures && <><h3>Invention disclosures</h3>
      <dl className="row">
        <div><dt>Waiting for your review</dt><dd>{view.disclosures.awaiting}</dd></div>
        <div><dt>Returned for more information</dt><dd>{view.disclosures.returned}</dd></div>
        <div><dt>Recommended for protection</dt><dd>{view.disclosures.protect}</dd></div>
        <div><dt>Released to the inventors</dt><dd>{view.disclosures.release}</dd></div>
      </dl></>}
    {view.projects && <><h3>Project milestones</h3>
      {view.projects.length ? <>
        <ul className="items only-phone" aria-label="Project milestones">{view.projects.map(p => <li key={p.id}><article className="stack" aria-label={p.title}>
          <div className="row spread"><strong>{p.title}</strong><span className={p.overdue ? "tag tag-attention" : "tag"}>{p.overdue ? `${p.overdue} past due` : "On track"}</span></div>
          <span className="meta">{p.department} · {p.lead} · {p.done} of {p.total} milestones done</span></article></li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Project milestones"><thead><tr><th scope="col">Project</th><th scope="col">Department</th>
          <th scope="col">Lead</th><th scope="col">Done</th><th scope="col">Past due</th></tr></thead>
          <tbody>{view.projects.map(p => <tr key={p.id}><th scope="row">{p.title}</th><td>{p.department}</td><td>{p.lead}</td><td>{p.done} of {p.total}</td><td>{p.overdue}</td></tr>)}</tbody></table></div>
      </> : <p className="empty-state">No approved projects to show.</p>}
      {view.overdue.length > 0 && <><h4>Milestones past due</h4>
        <ul className="items" aria-label="Milestones past due">{view.overdue.map(m => <li key={`${m.project}:${m.title}:${m.due_on}`}>
          <span>{m.title} · {m.project}</span> <span className="meta">· due {m.due_on}, {m.days} {m.days === 1 ? "day" : "days"} ago</span></li>)}</ul></>}
    </>}
  </section>;
}
