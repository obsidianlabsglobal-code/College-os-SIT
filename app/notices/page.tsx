import { PageHeader } from "../page-header";
import Link from "next/link";
import { account, scope, workspaces, workspaceQuery } from "../../lib/scope";
import { markNoticesRead, noticeBuildings, notices, noticeSections, noticeTargets } from "../../lib/connected";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { connected } from "../actions/connected";
import { viewerLocale } from "../../lib/locale-format";
import { documentAccept, documentHint } from "../../lib/files";

const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export default async function Notices({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string; filter?: string }> }) {
  const [selection,user] = await Promise.all([searchParams,account()]);
  const current = await scope(selection.institution,selection.role);
  const filter = selection.filter === "published" || selection.filter === "draft" ? selection.filter : "all";
  const [records,targets,sections,options,buildings] = await Promise.all([notices(current,filter),noticeTargets(current),noticeSections(current),
    workspaces(user.id),noticeBuildings(current)]);
  // Opening Notices reads them: the unread badge clears and the author's reach counts this member. "New" marks what was unread.
  await markNoticesRead(current);
  const timezone = options.find(option => option.id === current.institution)?.timezone ?? "UTC";
  const query = workspaceQuery(current);
  const collegeWide = current.role === "admin" || current.role === "principal";
  const canDraft = collegeWide || targets.length + sections.length > 0;
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  return <Chrome user={user} current={current} section="/notices">
    <PageHeader title="Notices" parent={{ href: `/?${query}`, label: "Today" }}
      context={canDraft ? "Post to the people you are responsible for. Everyone in the audience is told in the app, and on their phone if they turned phone alerts on."
        : "Notices from your teachers, your department, the office and the principal."} />
      <nav className="row" aria-label="Filter notices">
        {(["all","published",...(canDraft ? ["draft"] : [])]).map(value => <Link key={value}
          href={`/notices?${query}&filter=${value}`} aria-current={value === filter ? "page" : undefined}>
          {value === "all" ? "All notices" : value === "draft" ? "Drafts" : "Published"}</Link>)}
      </nav>
    <div className={canDraft ? "grid" : "stack"}>
      <section className="panel stack" aria-label="Notice list">
        {!records.length && <p className="empty-state">{filter === "draft" ? "You have no drafts." : canDraft
          ? "No notices yet. Your first notice appears here once you publish it."
          : "No notices yet. When your teachers, department or the principal post one, it appears here and you are told in the app."}</p>}
        {records.map(record => <article className="stack" id={`notice-${record.id}`} key={record.id}>
          <div><h2>{record.title}</h2>
            {record.unread && <span className="tag tag-attention">New</span>}
            {record.kind === "operational" && <span className="tag">Maintenance or closure</span>}{record.for_guardians && <span className="tag">Also shared with guardians</span>}
            <p className="meta">{record.expires_on ? `Until ${record.expires_on} · ` : ""}{record.author} · {record.audience} · {record.published_at ? when.format(record.published_at) : "Draft"}</p></div>
          <p className="prose-text">{record.body}</p>
          {record.files.length > 0 && <ul className="stack" aria-label="Attached files">{record.files.map(file => <li key={file.id}>
            <a href={`/notices/files/${file.id}?${query}`} download>{file.name}</a> <span className="meta">{size(file.size)}</span></li>)}</ul>}
          {record.mine && record.published_at && <p className="meta notice-reach">{record.reached
            ? `Reach: sent to ${record.reached} ${record.reached === 1 ? "person" : "people"} · ${record.opened} opened it`
            : "Reach: telling the audience in the app. This count updates within a minute."}</p>}
          {!record.published_at && <ActionForm action={connected} context={current} label="Publish notice" operation="publish-notice" secondary>
            <input type="hidden" name="id" value={record.id} />
          </ActionForm>}
        </article>)}
      </section>
      {canDraft && <section className="panel">
        <h2>Create notice</h2>
        <ActionForm action={connected} context={current} label="Post notice" operation="draft-notice">
          <label>Audience<select name="audience" required>
            {collegeWide && <option value="college">Whole college</option>}
            {targets.length > 0 && <optgroup label={current.role === "faculty" ? "Your courses" : "One department"}>{targets.map(target =>
              <option key={target.id} value={`${current.role === "faculty" ? "offering" : "department"}:${target.id}`}>{target.name}</option>)}</optgroup>}
            {sections.length > 0 && <optgroup label="One class">{sections.map(section =>
              <option key={section.id} value={`section:${section.id}`}>{section.name}</option>)}</optgroup>}
            {buildings.length > 0 && <optgroup label="One building">{buildings.map(name =>
              <option key={name} value={`building:${name}`}>Only people using {name}</option>)}</optgroup>}
          </select>{buildings.length > 0 && <span className="meta">A building notice must be a maintenance or closure notice. It reaches people with a class or an approved booking there in the next 14 days.</span>}</label>
          <label>Title<input name="title" required maxLength={160} /></label>
          <label>Notice<textarea name="body" required maxLength={8000} /></label>
          <label>Attach files (optional)<input type="file" name="files" multiple accept={documentAccept} />
            <span className="meta">Up to 3 files: {documentHint} in all. Everyone who can read this notice can download them.</span></label>
          <label>Kind<select name="kind"><option value="general">General</option><option value="operational">Maintenance or closure</option></select></label>
          <label>Show until (optional)<input type="date" name="expires" /></label>
          {current.role === "admin" && <><label><input type="checkbox" name="for-guardians" /> Also share with guardians</label>
            <p className="meta">Only for a notice to the whole college. Guardians see it only while guardian access is switched on and a student allows notices.</p></>}
          <label><input type="checkbox" name="draft-only" /> Save as a draft instead (nobody is told until you publish it)</label>
          <p className="meta">Publishing tells the audience in the app straight away. Notices are never sent by email.</p>
        </ActionForm>
      </section>}
    </div>
  </Chrome>;
}
