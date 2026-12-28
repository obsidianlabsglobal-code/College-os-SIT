import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { clubs, ownClubMemberships } from "../../lib/club-views";
import { communityDiscussion, myReports, type CommunityPost } from "../../lib/community-discussions";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import { studentLifeAction } from "../actions/student-life";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { PageHeader } from "../page-header";
import { ReportPost, ReportQueue } from "./moderation";
import { localeDateFormat } from "../../lib/locale-format";

const roleText: Record<string, string> = { faculty: " · Teacher", admin: " · Office" };

function Post({ post, current, moderate, when }: { post: CommunityPost; current: Scope; moderate: boolean; when: (d: Date) => string }) {
  return <div className="stack">
    <p className="meta">{post.author}{roleText[post.author_role] ?? ""}{post.mine ? " · You" : ""} · {when(post.created_at)}</p>
    {post.hidden && <p><span className="tag">Removed by a moderator</span>{moderate && post.hidden_reason ? ` Reason: ${post.hidden_reason}` : ""}</p>}
    {post.body !== null && <p className="prose-text">{post.body}</p>}
    {current.role === "student" && !post.mine && !post.hidden && (post.reported ? <p className="meta">You reported this post.</p> : <ReportPost current={current} kind="community" post={post.id} />)}
    {moderate && !post.hidden && <details><summary>Hide this post</summary>
      <ActionForm action={studentLifeAction} context={current} operation="discussion-hide" label="Hide post" secondary>
        <input type="hidden" name="post" value={post.id} />
        <label>Reason (only moderators see it)<input name="reason" required maxLength={300} /></label>
      </ActionForm>
    </details>}
  </div>;
}

export const metadata = { title: "Discussions" };

// SL-017: campus-wide discussions, and a discussion space for each club its members can open.
export default async function Discussions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["student", "faculty", "admin"].includes(current.role)) notFound();
  const club = params.club && z.uuid().safeParse(params.club).success ? params.club : null;
  if (params.club && !club) notFound();
  const [space, memberships, directory, reports] = await Promise.all([communityDiscussion(current, club), ownClubMemberships(current),
    clubs(current, "", ""), myReports(current)]);
  if (!space) notFound();
  const query = workspaceQuery(current);
  const mine = directory.recognized.filter(c => memberships.some(m => m.club_id === c.id && m.state === "active"));
  const name = club ? directory.recognized.find(c => c.id === club)?.name ?? "Club" : null;
  const date = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const when = (d: Date) => date.format(d);
  const here = club ? `/discussions?club=${club}` : "/discussions";
  return <Chrome user={user} current={current} section={current.role === "student" ? "/groups" : undefined}>
    <PageHeader title={club ? `${name} discussion` : "Campus discussions"} parent={club ? { href: `/discussions?${query}`, label: "Campus discussions" } : { href: `/?${query}`, label: "Today" }}
      context={club ? "Only active members of this club read and post. Club leads and officers moderate." : "Open to every current student, teacher and the office. The office moderates; report a post that breaks the rules."} />
    {(mine.length > 0 || club) && <nav aria-label="Discussion spaces" className="row">
      <Link href={`/discussions?${query}`} aria-current={!club ? "page" : undefined} className={!club ? "button" : "button secondary"}>Campus</Link>
      {mine.map(c => <Link key={c.id} href={`/discussions?${query}&club=${c.id}`} aria-current={c.id === club ? "page" : undefined}
        className={c.id === club ? "button" : "button secondary"}>{c.name}</Link>)}
    </nav>}
    <ReportQueue current={current} only={space.moderate ? here : undefined} />
    <section className="panel stack" aria-labelledby="new-thread">
      <h2 id="new-thread">Start a thread</h2>
      <ActionForm action={studentLifeAction} context={current} operation="discussion-start" label="Post thread">
        {club && <input type="hidden" name="club" value={club} />}
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Message<textarea name="body" required maxLength={4000} /></label>
      </ActionForm>
    </section>
    <section className="panel stack" aria-labelledby="threads-title">
      <h2 id="threads-title">Threads</h2>
      {!space.threads.length && <p className="meta">No threads yet.</p>}
      {space.threads.map(thread => <article key={thread.id} className="stack" aria-label={thread.title ?? "Removed thread"}>
        <h3>{thread.title ?? "Removed thread"}</h3>
        <Post post={thread} current={current} moderate={space.moderate} when={when} />
        {thread.replies.length > 0 && <ul className="items" aria-label="Replies">{thread.replies.map(reply => <li key={reply.id}>
          <Post post={reply} current={current} moderate={space.moderate} when={when} /></li>)}</ul>}
        {!thread.hidden && <details><summary>Reply</summary>
          <ActionForm action={studentLifeAction} context={current} operation="discussion-reply" label="Post reply">
            <input type="hidden" name="thread" value={thread.id} />
            <label>Your reply<textarea name="body" required maxLength={4000} /></label>
          </ActionForm>
        </details>}
      </article>)}
    </section>
    {reports.length > 0 && <section className="panel stack" aria-labelledby="my-reports">
      <h2 id="my-reports">Your reports</h2>
      <ul className="items">{reports.map(r => <li key={r.id}>{r.reason} · <span className="tag">{r.outcome === "hidden" ? "Post removed" : r.outcome === "kept" ? "Post kept" : "Waiting for a moderator"}</span></li>)}</ul>
    </section>}
  </Chrome>;
}
