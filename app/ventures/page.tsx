import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { ideaAction, disclosureAction } from "../actions/ventures";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { linkableProjects, ventureIdeas } from "../../lib/ventures";
import { disclosures } from "../../lib/ip-disclosure";
import { CellIdea, Declaration, Founders, FounderIdea } from "./ideas";
import { InventorDisclosure, ReviewerDisclosure } from "./disclosures";
import { applicationLabel } from "../../lib/ventures";

export const metadata = { title: "Ideas and inventions" };

// CR-022 startup ideas, CR-023 incubation and CR-035 invention disclosures. Everything here is private by construction:
// the domain services return only what this workspace may read.
export default async function Ventures({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["student", "faculty", "admin", "principal"].includes(current.role)) notFound();
  const participant = current.role === "student" || current.role === "faculty";
  const [ideas, projects, filed] = await Promise.all([ventureIdeas(current), linkableProjects(current), disclosures(current)]);
  const mine = ideas.filter(i => ["owner", "founder", "invited"].includes(i.access));
  const mentored = ideas.filter(i => i.access === "mentor");
  const cell = ideas.filter(i => i.access === "cell");
  const back = current.role === "faculty" ? { href: `/growth?${workspaceQuery(current)}`, label: "Development and research" }
    : { href: `/careers?${workspaceQuery(current)}`, label: "Careers" };
  return <Chrome user={user} current={current} section={current.role === "faculty" ? "/growth" : "/careers"}>
    <PageHeader title="Ideas and inventions" parent={back}
      context={participant ? "Record startup ideas and invention disclosures privately. Only the people you invite, and who accept, can see them. Nothing here is public."
        : current.role === "principal" ? "Ideas the founders shared with the incubation cell, and invention disclosures filed for your review."
          : "Ideas the founders shared with the incubation cell. Decisions and milestones are recorded by the office or the principal."} />

    {participant && <section className="panel stack" aria-labelledby="ideas-title">
      <h2 id="ideas-title">My startup ideas</h2>
      <details><summary>Record a new idea</summary>
        <ActionForm action={ideaAction} context={current} operation="create" label="Save idea privately">
          <label>Idea name<input name="title" required maxLength={160} /></label>
          <label>Summary<textarea name="summary" required maxLength={3000} /></label>
        </ActionForm></details>
      {mine.length ? <ul className="items">{mine.map(idea => <li key={idea.id} id={`item-${idea.id}`}><FounderIdea idea={idea} actor={current} projects={projects} /></li>)}</ul>
        : <p className="empty-state">No ideas yet. A new idea is private until you choose to share it.</p>}
    </section>}

    {current.role === "faculty" && <section className="panel stack" aria-labelledby="mentor-ideas-title">
      <h2 id="mentor-ideas-title">Ideas shared with you as a mentor</h2>
      {mentored.length ? <ul className="items">{mentored.map(idea => <li key={idea.id}><article aria-label={idea.title} className="stack">
        <h3>{idea.title}</h3><p className="meta">From {idea.owner_name}</p>
        <p style={{ whiteSpace: "pre-wrap" }}>{idea.summary}</p><Declaration idea={idea} /><Founders idea={idea} />
      </article></li>)}</ul> : <p className="empty-state">No mentee has shared an idea with you.</p>}
    </section>}

    {(current.role === "admin" || current.role === "principal") && <section className="panel stack" aria-labelledby="cell-title">
      <h2 id="cell-title">Incubation cell</h2>
      <p className="meta">You see an idea only while its founders share it with the incubation cell.</p>
      {cell.length > 0 && <div className="table-scroll only-laptop"><table aria-label="Shared ideas">
        <thead><tr><th scope="col">Idea</th><th scope="col">Owner</th><th scope="col">Founders</th><th scope="col">Status</th><th scope="col">Milestones met</th></tr></thead>
        <tbody>{cell.map(idea => <tr key={idea.id}><th scope="row">{idea.title}</th><td>{idea.owner_name}</td><td>{idea.members.length}</td>
          <td>{idea.application ? applicationLabel[idea.application.state] : "No application"}</td>
          <td>{idea.application ? `${idea.application.milestones.filter(m => m.state === "met").length} of ${idea.application.milestones.length}` : ""}</td></tr>)}</tbody>
      </table></div>}
      {cell.length ? <ul className="items">{cell.map(idea => <li key={idea.id} id={`item-${idea.id}`}><CellIdea idea={idea} actor={current} /></li>)}</ul>
        : <p className="empty-state">No idea has been shared with the incubation cell.</p>}
    </section>}

    {participant && <section className="panel stack" aria-labelledby="ip-title">
      <h2 id="ip-title">Invention disclosures</h2>
      <p className="meta">A disclosure is seen only by its inventors and, once filed, by the principal.</p>
      <details><summary>Start a disclosure</summary>
        <ActionForm action={disclosureAction} context={current} operation="create" label="Save draft">
          <label>Invention title<input name="title" required maxLength={160} /></label>
          <label>Description<textarea name="description" required maxLength={5000} rows={6} /></label>
        </ActionForm></details>
      {filed.length ? <ul className="items">{filed.map(d => <li key={d.id} id={`item-${d.id}`}><InventorDisclosure d={d} actor={current} /></li>)}</ul>
        : <p className="empty-state">No disclosures yet.</p>}
    </section>}

    {current.role === "principal" && <section className="panel stack" aria-labelledby="ip-review-title">
      <h2 id="ip-review-title">Invention disclosures to review</h2>
      <p className="meta">Only you can review these. Each time this page shows a disclosure, the audit log records that you read it.</p>
      {filed.length ? <ul className="items">{filed.map(d => <li key={d.id} id={`item-${d.id}`}><ReviewerDisclosure d={d} actor={current} /></li>)}</ul>
        : <p className="empty-state">No disclosures are waiting.</p>}
    </section>}
  </Chrome>;
}
