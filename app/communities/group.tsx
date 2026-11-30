import type { GroupDetail } from "../../lib/faculty-communities";
import type { Scope } from "../../lib/scope";
import { facultyGroupAction } from "../actions/faculty-communities";
import { ActionForm } from "../forms";
import { viewerLocale } from "../../lib/locale-format";

const reviewLabel = { comment: "Comment", approve: "Approved", changes: "Asked for changes" };

export function FacultyGroup({ current, group, options }: { current: Scope; group: GroupDetail; options: { id: string; name: string }[] }) {
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const owner = group.owner_id === current.account;
  const hidden = <input type="hidden" name="group" value={group.id} />;
  return <>
    <section className="panel stack" aria-labelledby="members-title">
      <h2 id="members-title">Members</h2>
      <p className="meta">Run by {group.owner}. Only members can read this group.</p>
      <ul className="items">{group.members.map(person => <li key={person.id} className="row spread">
        <span>{person.name} <span className="meta">· {person.id === group.owner_id ? "Owner" : person.state === "active" ? "Member" : "Invited"}</span></span>
        {owner && person.id !== group.owner_id && <ActionForm action={facultyGroupAction} context={current} operation="remove" label={`Remove ${person.name}`} secondary
          confirmation={`${person.name} will lose access to this group straight away.`} confirmationTitle="Remove member" confirmationLabel="Remove">
          {hidden}<input type="hidden" name="member" value={person.id} /></ActionForm>}
      </li>)}</ul>
      {owner && (options.length ? <ActionForm action={facultyGroupAction} context={current} operation="invite" label="Send invitation">
        {hidden}
        <label>Colleague<select name="invitee" required defaultValue=""><option value="" disabled>Choose a colleague</option>
          {options.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
      </ActionForm> : <p>Every current colleague is already a member or invited.</p>)}
      {!owner && <ActionForm action={facultyGroupAction} context={current} operation="leave" label="Leave group" secondary
        confirmation="You will lose access to this group's posts and drafts." confirmationTitle="Leave group" confirmationLabel="Leave">{hidden}</ActionForm>}
    </section>
    <section className="panel stack" aria-labelledby="discussion-title">
      <h2 id="discussion-title">Discussion</h2>
      <ActionForm action={facultyGroupAction} context={current} operation="post" label="Post to group">
        {hidden}<label>Message<textarea name="body" required maxLength={2000} /></label>
      </ActionForm>
      {group.posts.length ? <ul className="items">{group.posts.map(post => <li key={post.id}>
        <p className="meta">{post.author} · {when.format(post.created_at)}</p><p className="prose-text">{post.body}</p>
      </li>)}</ul> : <p>No posts yet.</p>}
    </section>
    <section className="panel stack" aria-labelledby="drafts-title">
      <h2 id="drafts-title">Drafts for review</h2>
      <p className="meta">The owner can release a revision once a member other than its author and the owner approves it, and nobody has asked for changes. Released versions cannot be changed.</p>
      <details><summary>Share a draft</summary>
        <ActionForm action={facultyGroupAction} context={current} operation="submit" label="Send draft for review">
          {hidden}<label>Title<input name="title" required maxLength={160} /></label>
          <label>Draft text<textarea name="body" required maxLength={10000} /></label>
        </ActionForm>
      </details>
      {group.drafts.length ? <ul className="items">{group.drafts.map(draft => {
        const reviews = draft.reviews.filter(review => review.revision === draft.revision);
        const released = draft.releases.some(release => release.revision === draft.revision);
        return <li key={draft.id}><article aria-label={draft.title} className="stack">
          <div className="row spread"><h3>{draft.title}</h3>
            <span className={released ? "tag" : "tag tag-attention"}>{released ? `Released as version ${draft.releases[0].version}` : `In review · revision ${draft.revision}`}</span></div>
          <p className="meta">By {draft.author} · revision {draft.revision}</p>
          <p className="prose-text">{draft.body}</p>
          <h4>Reviews of revision {draft.revision}</h4>
          {reviews.length ? <ul className="items">{reviews.map(review => <li key={review.id}>
            <strong>{review.reviewer}</strong> <span className="meta">· {reviewLabel[review.kind]}</span>
            {review.comment && <p className="prose-text">{review.comment}</p>}
          </li>)}</ul> : <p>No reviews yet.</p>}
          {draft.author_id !== current.account && <ActionForm action={facultyGroupAction} context={current} operation="review" label="Save review">
            {hidden}<input type="hidden" name="draft" value={draft.id} /><input type="hidden" name="revision" value={draft.revision} />
            <label>Review<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
              <option value="comment">Comment only</option><option value="approve">Approve</option><option value="changes">Ask for changes</option></select></label>
            <label>Comment (needed unless you approve)<textarea name="comment" maxLength={1000} /></label>
          </ActionForm>}
          {draft.author_id === current.account && <details><summary>Revise this draft</summary>
            <ActionForm action={facultyGroupAction} context={current} operation="revise" label="Save new revision">
              {hidden}<input type="hidden" name="draft" value={draft.id} />
              <label>Revised text<textarea name="body" required maxLength={10000} defaultValue={draft.body} /></label>
            </ActionForm></details>}
          {owner && !released && <ActionForm action={facultyGroupAction} context={current} operation="release" label={`Release revision ${draft.revision}`}
            confirmation="The released version is final and cannot be changed." confirmationTitle="Release draft" confirmationLabel="Release">
            {hidden}<input type="hidden" name="draft" value={draft.id} /><input type="hidden" name="revision" value={draft.revision} />
          </ActionForm>}
          {draft.releases.length > 0 && <><h4>Released versions</h4>
            <ul className="items">{draft.releases.map(release => <li key={release.version}><details>
              <summary>Version {release.version} · from revision {release.revision} · released by {release.released_by}, {when.format(new Date(release.released_at))}</summary>
              <p className="prose-text">{release.body}</p>
            </details></li>)}</ul></>}
        </article></li>;
      })}</ul> : <p>No drafts yet.</p>}
    </section>
  </>;
}
