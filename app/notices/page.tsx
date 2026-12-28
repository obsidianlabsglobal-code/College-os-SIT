import { Framed, PageFrame } from "../skeleton";
import { PageHeader } from "../page-header";
import Link from "next/link";
import { z } from "zod";
import { account, scope, workspaces, workspaceQuery, type Scope } from "../../lib/scope";
import { markNoticesRead, noticeBuildings, noticePage, NOTICES_SHOWN, noticeSections, noticeTargets } from "../../lib/connected";
import { alertsRightAway } from "../../lib/automation";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { prefill } from "../../lib/ask/prefill";
import { FilledNote } from "../search/filled-note";
import { connected } from "../actions/connected";
import { localeDateFormat } from "../../lib/locale-format";
import { documentAccept, documentHint } from "../../lib/files";

const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export const metadata = { title: "Notices" };

export default async function Notices({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [selection,user] = await Promise.all([searchParams,account()]);
  const current = await scope(selection.institution,selection.role);
  return <Chrome user={user} current={current} section="/notices">
    <Framed fallback={<><PageHeader title="Notices" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }} /><PageFrame label="Loading notices" shape="list" /></>}>
      <Shown selection={selection} user={user} current={current} /></Framed>
  </Chrome>;
}

async function Shown({ selection, user, current }: { selection: Record<string, string | undefined>; user: { id: string }; current: Scope }) {
  const filter = selection.filter === "published" || selection.filter === "draft" ? selection.filter : "all";
  // PR-018: the newest notices and everything unread; "Show older" adds a page of older ones each time.
  const show = Math.min(3000, Math.max(NOTICES_SHOWN, Math.trunc(Number(selection.show)) || NOTICES_SHOWN));
  const linked = z.uuid().safeParse(selection.notice).data;
  const [{ records, older },targets,sections,options,buildings,quick] = await Promise.all([noticePage(current,filter,show,linked),noticeTargets(current),noticeSections(current),
    workspaces(user.id),noticeBuildings(current),alertsRightAway(current.institution)]);
  // Opening Notices reads them: the unread badge clears and the author's reach counts this member. "New" marks what was unread.
  // The drafts view shows no published notice, so it reads none.
  if (filter !== "draft") await markNoticesRead(current);
  const asked = prefill(selection, "notice"), choices = new Set([...targets.map(t => `${current.role === "faculty" ? "offering" : "department"}:${t.id}`), ...sections.map(s => `section:${s.id}`)]);
  // A class that was named but not found, or none named: the person chooses, so a notice never starts on the wrong audience.
  const audience = asked.audience && choices.has(asked.audience) ? asked.audience : asked.asked ? "" : undefined;
  const timezone = options.find(option => option.id === current.institution)?.timezone ?? "UTC";
  const query = workspaceQuery(current);
  const collegeWide = current.role === "admin" || current.role === "principal";
  const canDraft = collegeWide || targets.length + sections.length > 0;
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  return <>
    <PageHeader title="Notices" parent={{ href: `/?${query}`, label: "Today" }}
      context={canDraft ? "Post to the people you are responsible for. They can read a notice here as soon as you post it. "
        + (quick ? "The alert, in the app and on phones that have alerts on, usually follows within a minute. Phones stay silent from 9 PM to 7 AM and get it after 7 AM."
          : "The alert, in the app and on phones that have alerts on, is sent later and can take up to a day.")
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
          : "No notices yet. When your teachers, department or the principal post one, it appears here at once." + (quick ? "" : " The alert about it can come up to a day later.")}</p>}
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
            : quick ? "Reach: people can read this now. Their alert is on its way. This count starts when it is sent."
            : "Reach: people can read this now. Their alert has not been sent yet; it can take up to a day. This count starts after that."}</p>}
          {!record.published_at && <ActionForm action={connected} context={current} label="Publish notice" operation="publish-notice" secondary>
            <input type="hidden" name="id" value={record.id} />
          </ActionForm>}
        </article>)}
        {older && <p><Link className="button secondary" scroll={false} href={`/notices?${query}&filter=${filter}&show=${show + NOTICES_SHOWN}`}>Show older notices</Link></p>}
      </section>
      {canDraft && <section className="panel">
        <h2 id="create-title">Create notice</h2>
        <FilledNote show={asked.asked} button="Post notice" />
        <ActionForm key={JSON.stringify(asked)} action={connected} context={current} label="Post notice" operation="draft-notice">
          <label>Audience<select name="audience" required defaultValue={audience}>
            {asked.asked && <option value="" disabled>Choose who should read it</option>}
            {collegeWide && <option value="college">Whole college</option>}
            {targets.length > 0 && <optgroup label={current.role === "faculty" ? "Your courses" : "One department"}>{targets.map(target =>
              <option key={target.id} value={`${current.role === "faculty" ? "offering" : "department"}:${target.id}`}>{target.name}</option>)}</optgroup>}
            {sections.length > 0 && <optgroup label="One class">{sections.map(section =>
              <option key={section.id} value={`section:${section.id}`}>{section.name}</option>)}</optgroup>}
            {buildings.length > 0 && <optgroup label="One building">{buildings.map(name =>
              <option key={name} value={`building:${name}`}>Only people using {name}</option>)}</optgroup>}
          </select>{buildings.length > 0 && <span className="meta">A building notice must be a maintenance or closure notice. It reaches people with a class or an approved booking there in the next 14 days.</span>}</label>
          <label>Title<input name="title" required maxLength={160} defaultValue={asked.title} /></label>
          <label>Notice<textarea name="body" required maxLength={8000} /></label>
          <label>Attach files (optional)<input type="file" name="files" multiple accept={documentAccept} />
            <span className="meta">Up to 3 files: {documentHint} in all. Everyone who can read this notice can download them.</span></label>
          <label>Kind<select name="kind"><option value="general">General</option><option value="operational">Maintenance or closure</option></select></label>
          <label>Show until (optional)<input type="date" name="expires" /></label>
          {current.role === "admin" && <><label><input type="checkbox" name="for-guardians" /> Also share with guardians</label>
            <p className="meta">Only for a notice to the whole college. Guardians see it only while guardian access is switched on and a student allows notices.</p></>}
          <label><input type="checkbox" name="draft-only" /> Save as a draft instead (nobody is told until you publish it)</label>
          <p className="meta">People can read the notice here as soon as you publish it{quick ? ". Their alert usually follows within a minute, and phones get it after 7 AM if you publish at night." : ", but their alert can take up to a day."} If it is urgent, also tell them another way. Notices are never sent by email.</p>
        </ActionForm>
      </section>}
    </div>
  </>;
}
