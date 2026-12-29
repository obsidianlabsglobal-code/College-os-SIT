import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { DoneNotice } from "../done-notice";

const doneMessages = { existing: "Already shared with this colleague.", approved: "Approved. Your colleague can now read it.", declined: "Not approved.", awaiting_approval: "Sent to the department head for approval.", active: "Shared.", revoked: "Access revoked." };
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { collaborationAction } from "../actions/faculty-collaboration";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { collaborationNetwork, collaboratorOptions, itemKindLabel, shareableItems, sharedItem, sharedWithMe, sharesAwaitingApproval, sharesByMe,
  shareStateLabel } from "../../lib/faculty-collaboration";
import { viewerLocale } from "../../lib/locale-format";
import { ResearchNetwork } from "../experience/research-charts";

export const metadata = { title: "Shared work" };

// FC-023: share selected work with approved collaborators.
export default async function Collaboration({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["faculty", "hod"].includes(current.role)) notFound();
  const query = workspaceQuery(current);
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const parent = { href: `/growth?${query}`, label: "Development and research" };
  if (current.role === "hod") {
    const pending = await sharesAwaitingApproval(current);
    return <Chrome user={user} current={current} section="/growth">
      <PageHeader title="Shared work" parent={parent}
        context="Teachers in your departments asking to share an item with a colleague outside the department. You see the title, not the content." />
      <DoneNotice done={params.done} messages={doneMessages} />
      <section className="panel stack" aria-labelledby="approvals-title">
        <h2 id="approvals-title">Awaiting your approval</h2>
        {pending.length ? <ul className="items">{pending.map(share => <li key={share.id} id={`item-${share.id}`}><article aria-label={share.title} className="stack">
          <div className="row spread"><h3>{share.title}</h3><span className="tag tag-attention">{itemKindLabel[share.kind]}</span></div>
          <p className="meta">{share.owner} wants to share this with {share.collaborator} · {share.department} · {when.format(share.created_at)}</p>
          {share.note && <p className="prose-text">{share.note}</p>}
          <ActionForm action={collaborationAction} context={current} operation="decide" label="Record sharing decision">
            <input type="hidden" name="share" value={share.id} />
            <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
              <option value="approve">Approve</option><option value="decline">Do not approve</option></select></label>
            <label>Reason<input name="reason" required maxLength={500} /></label>
          </ActionForm>
        </article></li>)}</ul> : <p className="empty-state">No sharing requests are waiting for you.</p>}
      </section>
    </Chrome>;
  }
  const [items, colleagues, mine, incoming, network] = await Promise.all([shareableItems(current), collaboratorOptions(current), sharesByMe(current),
    sharedWithMe(current), collaborationNetwork(current)]);
  const details = await Promise.all(incoming.map(share => sharedItem(current, share.id)));
  return <Chrome user={user} current={current} section="/growth">
    <PageHeader title="Shared work" parent={parent}
      context="Share one of your research projects, course materials or questions with a named colleague. Colleagues outside the item's department need the department head's approval first." />
    <DoneNotice done={params.done} messages={doneMessages} />
    {network.length > 0 && <section className="panel stack" aria-labelledby="network-title">
      <h2 id="network-title">Your research network</h2>
      <ResearchNetwork people={network} title="Colleagues you share work with" />
    </section>}
    <section className="panel stack" aria-labelledby="shared-with-me">
      <h2 id="shared-with-me">Shared with me</h2>
      {incoming.length ? <ul className="items">{incoming.map((share, n) => {
        const item = details[n];
        return <li key={share.id}><article aria-label={share.title} className="stack">
          <div className="row spread"><h3>{share.title}</h3><span className="tag">{itemKindLabel[share.kind]}</span></div>
          <p className="meta">Shared by {share.owner} · {when.format(share.created_at)}{item && ` · ${item.department}`}</p>
          {share.note && <p className="prose-text">{share.note}</p>}
          {item?.kind === "project" && <>
            <p className="meta">Project status: {item.state}</p>
            <p className="prose-text">{item.summary}</p>
            {item.milestones.length > 0 && <ul className="items">{item.milestones.map((m, i) => <li key={i}>{m.title} · due {m.due_on} · {m.done ? "Done" : "Open"}</li>)}</ul>}
          </>}
          {item?.kind === "material" && <>
            <p className="meta">Version {item.version} · {item.filename}{item.note && ` · ${item.note}`}</p>
            <p><a className="button secondary" href={`/collaboration/${share.id}/file?${query}`}>Download shared material</a></p>
          </>}
          {item?.kind === "question" && <>
            <p className="meta">Version {item.version} · {item.marks} marks</p>
            <p className="prose-text">{item.prompt}</p>
          </>}
        </article></li>;
      })}</ul> : <p className="empty-state">Nothing is shared with you right now.</p>}
    </section>
    <section className="panel stack" aria-labelledby="share-title">
      <h2 id="share-title">Share</h2>
      {items.length && colleagues.length ? <ActionForm action={collaborationAction} context={current} operation="share" label="Share with colleague">
        <label>Item<select name="item" required defaultValue=""><option value="" disabled>Choose one of your items</option>
          {items.map(item => <option key={item.id} value={`${item.kind}:${item.id}`}>{itemKindLabel[item.kind]}: {item.title} ({item.department})</option>)}</select></label>
        <label>Colleague<select name="collaborator" required defaultValue=""><option value="" disabled>Choose a colleague</option>
          {colleagues.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <label>Note for your colleague (optional)<textarea name="note" maxLength={500} /></label>
      </ActionForm> : <p>{items.length ? "No other faculty colleagues to share with yet." : "You have no research projects, course materials or questions to share yet."}</p>}
      <h3>Shared by you</h3>
      {mine.length ? <ul className="items">{mine.map(share => <li key={share.id}><article aria-label={`${share.title} with ${share.collaborator}`} className="stack">
        <div className="row spread"><strong>{share.title}</strong>
          <span className={share.state === "awaiting_approval" ? "tag tag-attention" : "tag"}>{shareStateLabel[share.state]}</span></div>
        <p className="meta">{itemKindLabel[share.kind]} · with {share.collaborator} · {when.format(share.created_at)}{share.decision_reason && ` · ${share.decision_reason}`}</p>
        {(share.state === "active" || share.state === "awaiting_approval") &&
          <ActionForm action={collaborationAction} context={current} operation="revoke" label={`Revoke access for ${share.collaborator}`} secondary
            confirmation={`${share.collaborator} will lose access to ${share.title} straight away.`} confirmationTitle="Revoke access" confirmationLabel="Revoke access">
            <input type="hidden" name="share" value={share.id} />
          </ActionForm>}
      </article></li>)}</ul> : <p>You have not shared anything yet.</p>}
    </section>
  </Chrome>;
}
