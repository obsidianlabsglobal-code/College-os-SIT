import Link from "next/link";
import { moderationQueue } from "../../lib/community-discussions";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { studentLifeAction } from "../actions/student-life";
import { ActionForm } from "../forms";
import { viewerLocale } from "../../lib/locale-format";

/** SL-017: a student's report control for a post they can read and did not write. */
export function ReportPost({ current, kind, post }: { current: Scope; kind: "course" | "community"; post: string }) {
  return <details><summary>Report this post</summary>
    <ActionForm action={studentLifeAction} context={current} operation="discussion-report" label="Send report" secondary>
      <input type="hidden" name="kind" value={kind} /><input type="hidden" name="post" value={post} />
      <label>What is wrong with it?<input name="reason" required maxLength={300} /></label>
    </ActionForm>
  </details>;
}

/** SL-017: open reports the caller moderates, optionally limited to one discussion page. */
export async function ReportQueue({ current, only }: { current: Scope; only?: string }) {
  const reports = (await moderationQueue(current)).filter(r => !only || r.link === only);
  if (!reports.length) return null;
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  return <section className="panel stack" aria-labelledby="reports-title">
    <h2 id="reports-title">Reported posts</h2>
    <p className="meta">Students reported these posts. Hide a post with a reason, or keep it with a note.</p>
    <ul className="items">{reports.map(r => <li key={r.id}><article aria-label={`Report on ${r.title ?? "a reply"}`} className="stack">
      <div className="row spread"><strong>{r.title ?? "Reply"}</strong><span className="tag tag-attention">{r.place}</span></div>
      <p className="prose-text">{r.body}</p>
      <p className="meta">Written by {r.author} · reported by {r.reporter} on {when.format(r.created_at)}: {r.reason}</p>
      {!only && <Link href={`${r.link}${r.link.includes("?") ? "&" : "?"}${workspaceQuery(current)}`}>Open the discussion</Link>}
      <ActionForm action={studentLifeAction} context={current} operation="discussion-resolve" label="Record moderation">
        <input type="hidden" name="report" value={r.id} />
        <label>Decision<select name="outcome" required defaultValue=""><option value="" disabled>Choose</option>
          <option value="hidden">Hide the post</option><option value="kept">Keep the post</option></select></label>
        <label>Reason or note<input name="note" required maxLength={300} /></label>
      </ActionForm>
    </article></li>)}</ul>
  </section>;
}
