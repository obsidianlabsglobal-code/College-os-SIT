import type { Idea, Milestone } from "../../lib/ventures";
import { applicationLabel, milestoneLabel } from "../../lib/ventures";
import type { Scope } from "../../lib/scope";
import { ActionForm } from "../forms";
import { ideaAction, incubationAction } from "../actions/ventures";
import { viewerLocale } from "../../lib/locale-format";

const yesNo = (value: boolean | null) => value === null ? "Not answered yet" : value ? "Yes" : "No";
const when = (date: Date) => date.toLocaleDateString(viewerLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
export const sharingLabel = (idea: Pick<Idea, "share_mentor" | "share_incubation">) => idea.share_mentor && idea.share_incubation
  ? "Shared with your mentor and the incubation cell" : idea.share_mentor ? "Shared with your mentor"
    : idea.share_incubation ? "Shared with the incubation cell" : "Private to the founders";

function AnswerSelect({ name, label, value }: { name: string; label: string; value: boolean | null }) {
  return <label>{label}<select name={name} defaultValue={value === null ? "" : value ? "yes" : "no"}>
    <option value="">Not answered yet</option><option value="yes">Yes</option><option value="no">No</option></select></label>;
}

export function Declaration({ idea }: { idea: Idea }) {
  return <dl className="stack">
    <div><dt>College resources used</dt><dd>{yesNo(idea.resources_used)}{idea.resources_note ? ` · ${idea.resources_note}` : ""}</dd></div>
    <div><dt>College or grant funding used</dt><dd>{yesNo(idea.funding_used)}{idea.funding_note ? ` · ${idea.funding_note}` : ""}</dd></div>
    <div><dt>From a faculty research project</dt><dd>{yesNo(idea.project_linked)}{idea.project_title ? ` · ${idea.project_title}` : ""}</dd></div>
  </dl>;
}

export function Founders({ idea, actor, removable }: { idea: Idea; actor?: Scope; removable?: boolean }) {
  return <ul className="items" aria-label="Founders">{idea.members.map(person => <li key={person.account_id} className="stack">
    <div className="row spread"><strong>{person.name}</strong>
      <span className={person.accepted ? "tag" : "tag tag-attention"}>{person.owner ? "Owner" : person.accepted ? "Co-founder" : "Invitation pending"}</span></div>
    <p className="meta">{person.contribution ?? (person.accepted ? "No contribution described yet." : "Has not answered yet.")}</p>
    {removable && actor && !person.owner && <ActionForm action={ideaAction} context={actor} operation="remove" label={`Remove ${person.name}`} secondary>
      <input type="hidden" name="idea" value={idea.id} /><input type="hidden" name="account" value={person.account_id} /></ActionForm>}
  </li>)}</ul>;
}

export function Milestones({ milestones, title }: { milestones: Milestone[]; title: string }) {
  if (!milestones.length) return <p className="meta">No milestones set yet.</p>;
  const status = (m: Milestone) => m.overdue ? `${milestoneLabel[m.state]} · Overdue` : milestoneLabel[m.state];
  return <>
    <ul className="items only-phone" aria-label={`Milestones for ${title}`}>{milestones.map(m => <li key={m.id} className="stack">
      <div className="row spread"><strong>{m.title}</strong><span className={m.overdue ? "tag tag-attention" : "tag"}>{status(m)}</span></div>
      <p className="meta">Due {m.due_on}</p>
      {m.evidence && <p><strong>Evidence:</strong> {m.evidence}</p>}
      {m.review_note && <p className="meta">Reviewer note: {m.review_note}</p>}
    </li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={`Milestones for ${title}`}>
      <thead><tr><th scope="col">Milestone</th><th scope="col">Due</th><th scope="col">Status</th><th scope="col">Evidence</th><th scope="col">Reviewer note</th></tr></thead>
      <tbody>{milestones.map(m => <tr key={m.id}><th scope="row">{m.title}</th><td>{m.due_on}</td><td>{status(m)}</td>
        <td>{m.evidence ?? "None yet"}</td><td>{m.review_note ?? ""}</td></tr>)}</tbody></table></div>
  </>;
}

export function History({ idea }: { idea: Idea }) {
  const all = [...(idea.application ? [idea.application] : []), ...idea.past];
  if (!all.length) return null;
  return <details><summary>Incubation history</summary><ol className="items" aria-label="Incubation history">
    {all.flatMap(app => [...app.events].reverse().map((e, index) => <li key={`${app.id}:${index}`}>
      <strong>{applicationLabel[e.state]}</strong> <span className="meta">· {when(e.occurred_at)} · {e.actor}</span>{e.reason && <p>{e.reason}</p>}
    </li>))}</ol></details>;
}

/** An idea as its owner, a co-founder or an invitee sees it. */
export function FounderIdea({ idea, actor, projects }: { idea: Idea; actor: Scope; projects: { id: string; title: string }[] }) {
  const hidden = <input type="hidden" name="idea" value={idea.id} />;
  if (idea.access === "invited") return <article aria-label={idea.title} className="stack">
    <div className="row spread"><h3>{idea.title}</h3><span className="tag tag-attention">Invitation</span></div>
    <p>{idea.owner_name} invited you to join this idea as a co-founder. You will see the idea once you accept.</p>
    <div className="row">
      <ActionForm action={ideaAction} context={actor} operation="respond" label="Accept invitation">{hidden}<input type="hidden" name="accept" value="true" /></ActionForm>
      <ActionForm action={ideaAction} context={actor} operation="respond" label="Decline invitation" secondary>{hidden}<input type="hidden" name="accept" value="" /></ActionForm>
    </div>
  </article>;
  const owner = idea.access === "owner";
  const app = idea.application;
  const frozen = app !== null;
  const me = idea.members.find(m => m.account_id === actor.account);
  return <article aria-label={idea.title} className="stack">
    <div className="row spread"><h3>{idea.title}</h3><span className="tag">{sharingLabel(idea)}</span></div>
    <p style={{ whiteSpace: "pre-wrap" }}>{idea.summary}</p>
    <h4>Ownership declaration</h4>
    <Declaration idea={idea} />
    <Founders idea={idea} actor={actor} removable={owner && !frozen} />
    {idea.checks.length > 0 && <><h4>Still needed before you can apply for incubation</h4>
      <ul className="items" aria-label="Still needed">{idea.checks.map(check => <li key={check}>{check}</li>)}</ul></>}
    {frozen && <p className="meta">The founders and the declaration are locked while the incubation application is open.</p>}

    {owner && !frozen && <details><summary>Edit the idea and ownership declaration</summary>
      <ActionForm action={ideaAction} context={actor} operation="edit" label="Save idea">{hidden}
        <input type="hidden" name="revision" value={idea.revision} />
        <label>Idea name<input name="title" required maxLength={160} defaultValue={idea.title} /></label>
        <label>Summary<textarea name="summary" required maxLength={3000} defaultValue={idea.summary ?? ""} /></label>
        <AnswerSelect name="resources_used" label="Were college labs, equipment or other college resources used?" value={idea.resources_used} />
        <label>Which resources (if yes)<input name="resources_note" maxLength={1000} defaultValue={idea.resources_note ?? ""} /></label>
        <AnswerSelect name="funding_used" label="Was any college or grant funding used?" value={idea.funding_used} />
        <label>Which funding (if yes)<input name="funding_note" maxLength={1000} defaultValue={idea.funding_note ?? ""} /></label>
        <AnswerSelect name="project_linked" label="Does this idea come from a faculty research project?" value={idea.project_linked} />
        <label>Research project (if yes)<select name="project" defaultValue={idea.project_id ?? ""}>
          <option value="">Choose a project</option>{projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
      </ActionForm></details>}
    {me?.accepted && !frozen && <details><summary>Describe your contribution</summary>
      <ActionForm action={ideaAction} context={actor} operation="contribute" label="Save contribution">{hidden}
        <label>Your contribution<textarea name="contribution" required maxLength={1000} defaultValue={me.contribution ?? ""} /></label></ActionForm></details>}
    {owner && !frozen && <details><summary>Invite a co-founder</summary>
      <ActionForm action={ideaAction} context={actor} operation="invite" label="Send invitation">{hidden}
        <p className="meta">They must be a current student or teacher here, and they must accept before they can see the idea.</p>
        <label>College email<input name="email" type="email" required maxLength={254} /></label></ActionForm></details>}
    {owner && <details><summary>Choose who else can see this idea</summary>
      <ActionForm action={ideaAction} context={actor} operation="share" label="Save sharing choice">{hidden}
        <p className="meta">Leave both unticked to keep the idea private to the founders. You can change this at any time while no application is open.</p>
        {actor.role === "student" && <label className="row"><input type="checkbox" name="mentor" defaultChecked={idea.share_mentor} /> Share with my assigned mentor</label>}
        <label className="row"><input type="checkbox" name="incubation" defaultChecked={idea.share_incubation} /> Share with the incubation cell (office and principal)</label>
      </ActionForm></details>}

    <h4>Incubation</h4>
    {app ? <>
      <p><span className="tag">{applicationLabel[app.state]}</span> <span className="meta">· submitted {when(app.submitted_at)}</span></p>
      {app.decision_reason && <p><strong>Reason given:</strong> {app.decision_reason}</p>}
      {app.state === "accepted" && <Milestones milestones={app.milestones} title={idea.title} />}
      {app.state === "accepted" && app.milestones.filter(m => m.state !== "met").map(m => <details key={m.id}><summary>Send evidence for {m.title}</summary>
        <ActionForm action={incubationAction} context={actor} operation="evidence" label="Send evidence">
          <input type="hidden" name="milestone" value={m.id} /><input type="hidden" name="revision" value={m.revision} />
          <label>Evidence<textarea name="evidence" required maxLength={1000} defaultValue={m.evidence ?? ""} /></label></ActionForm></details>)}
      {owner && <ActionForm action={incubationAction} context={actor} operation="withdraw" label="Withdraw application" secondary
        confirmation="Withdraw this incubation application? The incubation cell keeps its record, and you can apply again later." confirmationTitle="Withdraw application" confirmationLabel="Withdraw">
        <input type="hidden" name="application" value={app.id} /></ActionForm>}
    </> : owner ? (idea.checks.length || !idea.share_incubation
      ? <p className="meta">{idea.checks.length ? "Complete the ownership declaration to apply." : "Share the idea with the incubation cell to apply."}</p>
      : <details><summary>Apply to the incubation cell</summary>
        <ActionForm action={incubationAction} context={actor} operation="submit" label="Submit application">{hidden}
          <label>What you are asking the incubation cell for<textarea name="pitch" required maxLength={2000} /></label></ActionForm></details>)
      : <p className="meta">No open incubation application.</p>}
    <History idea={idea} />
    {idea.access === "founder" && <ActionForm action={ideaAction} context={actor} operation="leave" label="Leave this idea" secondary
      confirmation="Leave this idea? You will no longer see it unless the owner invites you again." confirmationTitle="Leave idea" confirmationLabel="Leave">{hidden}</ActionForm>}
  </article>;
}

/** An idea as the incubation cell sees it, with the reviewer's actions. */
export function CellIdea({ idea, actor }: { idea: Idea; actor: Scope }) {
  const app = idea.application;
  const target = app && <><input type="hidden" name="application" value={app.id} /><input type="hidden" name="revision" value={app.revision} /></>;
  return <article id={app ? `item-${app.id}` : undefined} aria-label={idea.title} className="stack">
    <div className="row spread"><h3>{idea.title}</h3><span className="tag">{app ? applicationLabel[app.state] : "Shared, no application"}</span></div>
    <p className="meta">Owner: {idea.owner_name}</p>
    <p style={{ whiteSpace: "pre-wrap" }}>{idea.summary}</p>
    <Declaration idea={idea} />
    <Founders idea={idea} />
    {app && <><p><strong>Request:</strong> {app.pitch}</p>
      {app.state === "submitted" && <ActionForm action={incubationAction} context={actor} operation="review" label="Start review">{target}</ActionForm>}
      {["submitted", "under_review"].includes(app.state) && <details><summary>Record a decision</summary>
        <ActionForm action={incubationAction} context={actor} operation="decide" label="Record decision"
          confirmation="The founders will see this decision and your reason." confirmationTitle="Record incubation decision" confirmationLabel="Record">{target}
          <label>Decision<select name="decision" required defaultValue="">
            <option value="" disabled>Choose a decision</option><option value="accepted">Accept into incubation</option>
            <option value="returned">Return for changes</option><option value="declined">Do not accept</option></select></label>
          <label>Reason<textarea name="reason" required maxLength={1000} /></label></ActionForm></details>}
      {app.state === "accepted" && <>
        <Milestones milestones={app.milestones} title={idea.title} />
        {app.milestones.filter(m => m.state === "submitted").map(m => <details key={m.id} id={`item-${m.id}`}><summary>Review evidence for {m.title}</summary>
          <ActionForm action={incubationAction} context={actor} operation="assess" label="Save review">
            <input type="hidden" name="milestone" value={m.id} /><input type="hidden" name="revision" value={m.revision} />
            <p>{m.evidence}</p>
            <label>Outcome<select name="outcome" defaultValue="met"><option value="met">Milestone met</option><option value="open">Needs more evidence</option></select></label>
            <label>Note to the founders<input name="note" required maxLength={500} /></label></ActionForm></details>)}
        <details><summary>Add a milestone</summary>
          <ActionForm action={incubationAction} context={actor} operation="milestone" label="Add milestone"><input type="hidden" name="application" value={app.id} />
            <label>Milestone<input name="title" required maxLength={160} /></label>
            <label>Due date<input name="due" type="date" required /></label></ActionForm></details>
      </>}</>}
    <History idea={idea} />
  </article>;
}
