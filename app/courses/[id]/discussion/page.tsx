import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { offerings } from "../../../../lib/assignments";
import { courseDiscussion, type DiscussionPost } from "../../../../lib/discussions";
import { account, scope, workspaceQuery, type Scope } from "../../../../lib/scope";
import { Chrome } from "../../../chrome";
import { PageHeader } from "../../../page-header";
import { ActionForm } from "../../../forms";
import { discussionAction } from "../../../actions/discussions";
import { ReportPost, ReportQueue } from "../../../discussions/moderation";
import { localeDateFormat } from "../../../../lib/locale-format";

const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;

function Post({ post, current, teacher, when }: { post: DiscussionPost; current: Scope; teacher: boolean; when: (d: Date) => string }) {
  return <div className="stack">
    <p className="meta">{post.author}{post.author_role === "faculty" ? " · Teacher" : ""}{post.mine ? " · You" : ""} · {when(post.created_at)}</p>
    {post.hidden && <p><span className="tag">Removed by the course teacher</span>{teacher && post.hidden_reason ? ` Reason: ${post.hidden_reason}` : ""}</p>}
    {post.body !== null && <p className="prose-text">{post.body}</p>}
    {current.role === "student" && !post.mine && !post.hidden && <ReportPost current={current} kind="course" post={post.id} />}
    {teacher && !post.hidden && <details><summary>Hide this post</summary>
      <ActionForm action={discussionAction} context={current} operation="hide" label="Hide from students" secondary>
        {hidden("post", post.id)}
        <label>Reason (students do not see it)<input name="reason" required maxLength={300} /></label>
      </ActionForm>
    </details>}
  </div>;
}

export const metadata = { title: "Course discussion" };

// SL-017: a discussion space for one course. Only people on its active roster read and post; teachers moderate.
export default async function CourseDiscussion({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ institution?: string; role?: string }>;
}) {
  const [{ id }, selection, user] = await Promise.all([params, searchParams, account()]);
  if (!z.uuid().safeParse(id).success) notFound();
  const current = await scope(selection.institution, selection.role);
  const [course] = await offerings(current, id);
  if (!course) notFound();
  const threads = (await courseDiscussion(current, id)) ?? [];
  const teacher = current.role === "faculty";
  const query = workspaceQuery(current);
  const date = localeDateFormat({ timeZone: course.timezone, dateStyle: "medium", timeStyle: "short" });
  const when = (d: Date) => date.format(d);
  return <Chrome user={user} current={current} title="Courses">
    <PageHeader title="Course discussion" parent={{ href: `/courses/${id}?${query}`, label: course.course }}
      context={`${course.section} · Visible only to students and teachers on this course.${teacher ? " You can hide posts that break course rules." : " Teachers may remove posts that break course rules."}`} />

    {teacher && <ReportQueue current={current} only={`/courses/${id}/discussion`} />}
    <p><Link href={`/discussions?${query}`}>Campus and club discussions</Link></p>
    <section className="panel stack" aria-labelledby="new-thread">
      <h2 id="new-thread">Start a thread</h2>
      <ActionForm action={discussionAction} context={current} operation="start" label="Post thread">
        {hidden("offering", id)}
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Message<textarea name="body" required maxLength={4000} /></label>
      </ActionForm>
    </section>

    <section className="panel stack" aria-labelledby="threads-title">
      <h2 id="threads-title">Threads</h2>
      {!threads.length && <p className="meta">No threads yet. Ask a question or share a useful note with your class.</p>}
      {threads.map(thread => <article key={thread.id} className="stack" aria-label={thread.title ?? "Removed thread"}>
        <h3>{thread.title ?? "Removed thread"}</h3>
        <Post post={thread} current={current} teacher={teacher} when={when} />
        {thread.replies.length > 0 && <ul className="items" aria-label="Replies">{thread.replies.map(reply => <li key={reply.id}>
          <Post post={reply} current={current} teacher={teacher} when={when} />
        </li>)}</ul>}
        {!thread.hidden && <details><summary>Reply</summary>
          <ActionForm action={discussionAction} context={current} operation="reply" label="Post reply">
            {hidden("thread", thread.id)}
            <label>Your reply<textarea name="body" required maxLength={4000} /></label>
          </ActionForm>
        </details>}
      </article>)}
    </section>
  </Chrome>;
}
