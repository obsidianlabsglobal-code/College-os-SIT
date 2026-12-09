import type { DraftTurnaround, FileLink, GroupDetail, Turnaround } from "../../lib/faculty-communities";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { facultyGroupAction } from "../actions/faculty-communities";
import { ActionForm } from "../forms";
import { viewerLocale } from "../../lib/locale-format";
import { duration } from "./duration";
import { documentAccept, documentHint } from "../../lib/files";

const reviewLabel = { comment: "Comment", approve: "Approved", changes: "Asked for changes" };
const fileTypes = documentAccept;
const fileField = <label>File (optional: {documentHint})<input type="file" name="file" accept={fileTypes} /></label>;
const circleOnly = "Only the author, the owner and members who reviewed this draft can read its full text and files.";

function Download({ file, query }: { file: FileLink | null; query: string }) {
  return file && <p><a href={`/communities/files/${file.id}?${query}`}>Download {file.filename}</a></p>;
}

const currentState = (draft: DraftTurnaround) => draft.waiting ? `Waiting ${duration(draft.oldest_wait_seconds).toLowerCase()}`
  : draft.current_seconds === null ? "Not waiting" : `First review after ${duration(draft.current_seconds).toLowerCase()}`;

/** FC-024: the owner's view of how long revisions wait for a first review. */
function ReviewTurnaround({ overall, drafts }: { overall: Turnaround; drafts: DraftTurnaround[] }) {
  return <section className="panel stack" aria-labelledby="turnaround-title">
    <h2 id="turnaround-title">Review turnaround</h2>
    <p className="meta">Measured from when a revision is shared to its first review. Only you see the numbers for each draft.</p>
    <dl className="metrics" aria-label="Group review turnaround">
      <div><dt>Median time to first review</dt><dd>{duration(overall.median_seconds)}</dd></div>
      <div><dt>Waiting for a first review</dt><dd>{overall.waiting}</dd></div>
      <div><dt>Longest wait now</dt><dd>{overall.waiting ? duration(overall.oldest_wait_seconds) : "Nobody waiting"}</dd></div>
      <div><dt>Revisions reviewed</dt><dd>{overall.reviewed} of {overall.requests}</dd></div>
    </dl>
    {drafts.length ? <>
      <ul className="items only-phone">{drafts.map(draft => <li key={draft.id} className="stack">
        <strong>{draft.title}</strong>
        <p className="meta">Revision {draft.revision} · {currentState(draft)}</p>
        <p className="meta">Median {duration(draft.median_seconds)} · {draft.reviewed} of {draft.requests} revisions reviewed</p>
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Review turnaround by draft">
        <thead><tr><th scope="col">Draft</th><th scope="col">Current revision</th><th scope="col">Median to first review</th><th scope="col">Revisions reviewed</th></tr></thead>
        <tbody>{drafts.map(draft => <tr key={draft.id}><th scope="row">{draft.title}</th><td>{draft.revision} · {currentState(draft)}</td>
          <td>{duration(draft.median_seconds)}</td><td>{draft.reviewed} of {draft.requests}</td></tr>)}</tbody>
      </table></div>
    </> : <p className="empty-state">No drafts yet.</p>}
  </section>;
}

export function FacultyGroup({ current, group, options, turnaround }: { current: Scope; group: GroupDetail; options: { id: string; name: string }[];
  turnaround: { overall: Turnaround; drafts: DraftTurnaround[] } | null }) {
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const owner = group.owner_id === current.account;
  const query = workspaceQuery(current);
  const hidden = <input type="hidden" name="group" value={group.id} />;
  return <>
    {owner && turnaround && <ReviewTurnaround overall={turnaround.overall} drafts={turnaround.drafts} />}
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
        {hidden}<label>Message<textarea name="body" required maxLength={2000} /></label>{fileField}
      </ActionForm>
      {group.posts.length ? <ul className="items">{group.posts.map(post => <li key={post.id}>
        <p className="meta">{post.author} · {when.format(post.created_at)}</p><p className="prose-text">{post.body}</p>
        <Download file={post.attachment} query={query} />
      </li>)}</ul> : <p className="empty-state">No posts yet.</p>}
    </section>
    <section className="panel stack" aria-labelledby="drafts-title">
      <h2 id="drafts-title">Drafts for review</h2>
      <p className="meta">The owner can release a revision once a member other than its author and the owner approves it, and nobody has asked for changes.
        A version can be released in full, or as an abstract only that keeps the text and files with the author, the owner and the reviewers. Released versions cannot be changed.</p>
      <details><summary>Share a draft</summary>
        <ActionForm action={facultyGroupAction} context={current} operation="submit" label="Send draft for review">
          {hidden}<label>Title<input name="title" required maxLength={160} /></label>
          <label>Draft text<textarea name="body" required maxLength={10000} /></label>{fileField}
        </ActionForm>
      </details>
      {group.drafts.length ? <ul className="items">{group.drafts.map(draft => {
        const reviews = draft.reviews.filter(review => review.revision === draft.revision);
        const released = draft.releases.some(release => release.revision === draft.revision);
        return <li key={draft.id}><article aria-label={draft.title} className="stack">
          <div className="row spread"><h3>{draft.title}</h3>
            <span className={released ? "tag" : "tag tag-attention"}>{released ? `Released as version ${draft.releases[0].version}` : `In review · revision ${draft.revision}`}</span></div>
          <p className="meta">By {draft.author} · revision {draft.revision}</p>
          {draft.body === null ? <p>{circleOnly}</p> : <>
            <p className="prose-text">{draft.body}</p>
            <Download file={draft.attachment} query={query} />
            <h4>Reviews of revision {draft.revision}</h4>
            {reviews.length ? <ul className="items">{reviews.map(review => <li key={review.id}>
              <strong>{review.reviewer}</strong> <span className="meta">· {reviewLabel[review.kind]}</span>
              {review.comment && <p className="prose-text">{review.comment}</p>}
            </li>)}</ul> : <p className="empty-state">No reviews yet.</p>}
          </>}
          {draft.author_id !== current.account && draft.body !== null && <ActionForm action={facultyGroupAction} context={current} operation="review" label="Save review">
            {hidden}<input type="hidden" name="draft" value={draft.id} /><input type="hidden" name="revision" value={draft.revision} />
            <label>Review<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
              <option value="comment">Comment only</option><option value="approve">Approve</option><option value="changes">Ask for changes</option></select></label>
            <label>Comment (needed unless you approve)<textarea name="comment" maxLength={1000} /></label>
          </ActionForm>}
          {draft.author_id === current.account && <details><summary>Revise this draft</summary>
            <ActionForm action={facultyGroupAction} context={current} operation="revise" label="Save new revision">
              {hidden}<input type="hidden" name="draft" value={draft.id} />
              <label>Revised text<textarea name="body" required maxLength={10000} defaultValue={draft.body ?? ""} /></label>{fileField}
            </ActionForm></details>}
          {owner && !released && <ActionForm action={facultyGroupAction} context={current} operation="release" label={`Release revision ${draft.revision}`}
            confirmation="The released version is final and cannot be changed." confirmationTitle="Release draft" confirmationLabel="Release">
            {hidden}<input type="hidden" name="draft" value={draft.id} /><input type="hidden" name="revision" value={draft.revision} />
            <label>Release as<select name="kind" defaultValue="full"><option value="full">Full text</option><option value="abstract">Abstract only</option></select></label>
            <label>Abstract (needed for an abstract-only release)<textarea name="abstract" maxLength={1500} /></label>
          </ActionForm>}
          {draft.releases.length > 0 && <><h4>Released versions</h4>
            <ul className="items">{draft.releases.map(release => <li key={release.version}><details>
              <summary>Version {release.version}{release.kind === "abstract" ? " · abstract only" : ""} · from revision {release.revision} · released by {release.released_by},{" "}
                {when.format(new Date(release.released_at))}</summary>
              {release.abstract && <><h5>Abstract</h5><p className="prose-text">{release.abstract}</p></>}
              {release.body === null ? <p className="meta">{circleOnly}</p> : <>
                {release.kind === "abstract" && <h5>Full text</h5>}
                <p className="prose-text">{release.body}</p>
                <Download file={release.attachment} query={query} />
              </>}
            </details></li>)}</ul></>}
        </article></li>;
      })}</ul> : <p className="empty-state">No drafts yet.</p>}
    </section>
  </>;
}
