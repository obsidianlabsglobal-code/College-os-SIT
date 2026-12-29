import { Framed, PageFrame } from "../skeleton";
import { PageHeader } from "../page-header";
import Link from "next/link";
import { z } from "zod";
import { account, scope, workspaces, workspaceQuery, type Scope } from "../../lib/scope";
import { lastAudience, markNoticesRead, noticeBuildings, noticePage, NOTICES_SHOWN, noticeSections, noticeTargets } from "../../lib/connected";
import { alertsRightAway } from "../../lib/automation";
import { Chrome } from "../chrome";
import { DoneNotice } from "../done-notice";
import { Field } from "../field";
import { ActionForm } from "../forms";
import { prefill } from "../../lib/ask/prefill";
import { FilledNote } from "../search/filled-note";
import { connected } from "../actions/connected";
import { localeDateFormat } from "../../lib/locale-format";
import { documentAccept, documentHint } from "../../lib/files";
import styles from "./notices.module.css";

const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export const metadata = { title: "Notices" };

export default async function Notices({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [selection,user] = await Promise.all([searchParams,account()]);
  const current = await scope(selection.institution,selection.role);
  return <Chrome user={user} current={current} section="/notices" noticesRead={selection.filter !== "draft"}>
    <Framed fallback={<><PageHeader title="Notices" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }} /><PageFrame label="Loading notices" shape="list" /></>}>
      <Shown selection={selection} user={user} current={current} /></Framed>
  </Chrome>;
}

async function Shown({ selection, user, current }: { selection: Record<string, string | undefined>; user: { id: string }; current: Scope }) {
  const filter = selection.filter === "published" || selection.filter === "draft" ? selection.filter : "all";
  // PR-018: the newest notices and everything unread; "Show older" adds a page of older ones each time.
  const show = Math.min(3000, Math.max(NOTICES_SHOWN, Math.trunc(Number(selection.show)) || NOTICES_SHOWN));
  const linked = z.uuid().safeParse(selection.notice).data;
  const [{ records, older },targets,sections,options,buildings,quick,last] = await Promise.all([noticePage(current,filter,show,linked),noticeTargets(current),noticeSections(current),
    workspaces(user.id),noticeBuildings(current),alertsRightAway(current.institution),lastAudience(current)]);
  // Opening Notices reads them: the unread badge clears and the author's reach counts this member. "New" marks what was unread.
  // The drafts view shows no published notice, so it reads none.
  if (filter !== "draft") await markNoticesRead(current);
  const asked = prefill(selection, "notice"), choices = new Set([...targets.map(t => `${current.role === "faculty" ? "offering" : "department"}:${t.id}`), ...sections.map(s => `section:${s.id}`)]);
  // A class that was named but not found, or none named: the person chooses, so a notice never starts on the wrong audience.
  const audience = asked.audience && choices.has(asked.audience) ? asked.audience : asked.asked ? "" : last && (choices.has(last) || (last === "college" && (current.role === "admin" || current.role === "principal"))) ? last : undefined;
  const timezone = options.find(option => option.id === current.institution)?.timezone ?? "UTC";
  const query = workspaceQuery(current);
  const collegeWide = current.role === "admin" || current.role === "principal";
  const canDraft = collegeWide || targets.length + sections.length > 0;
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const dayOf = localeDateFormat({ day: "numeric", timeZone: timezone }), monthOf = localeDateFormat({ month: "short", timeZone: timezone });
  const untilDay = localeDateFormat({ weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const posted = (at: Date | null) => at ? <><strong>{dayOf.format(at)}</strong> {monthOf.format(at)}</> : "Draft";
  return <>
    <PageHeader title="Notices" parent={{ href: `/?${query}`, label: "Today" }}
      context={canDraft ? "Post to the people you are responsible for. They can read a notice here as soon as you post it. "
        + (quick ? "The alert, in the app and on phones that have alerts on, usually follows within a minute. Phones stay silent from 9 PM to 7 AM and get it after 7 AM."
          : "The alert, in the app and on phones that have alerts on, is sent later and can take up to a day.")
        : "Notices from your teachers, your department, the office and the principal."} />
    <DoneNotice done={selection.done} messages={{ withdrawn: "Withdrawn. Nobody new can read it and its alerts have stopped. People who had read it see that it was withdrawn." }} />
      {/* A reader has one list, so nothing to choose; a person who writes also has drafts. */}
      {canDraft && <p className="nx-page-links"><a className="button" href="#create-title">Write a notice</a></p>}
      {canDraft && <nav className="status-tabs" aria-label="Filter notices">
        {["all", "published", "draft"].map(value => <Link key={value}
          href={`/notices?${query}&filter=${value}`} aria-current={value === filter ? "page" : undefined}>
          {value === "all" ? "All notices" : value === "draft" ? "Drafts" : "Published"}</Link>)}
      </nav>}
    <div className={canDraft ? "grid" : "stack"}>
      <section className={styles.list} aria-label="Notice list">
        {!records.length && <p className="empty-state">{filter === "draft" ? "You have no drafts." : canDraft
          ? "No notices yet. Your first notice appears here once you publish it."
          : "No notices yet. When your teachers, department or the principal post one, it appears here at once." + (quick ? "" : " The alert about it can come up to a day later.")}</p>}
        {records.map(record => <article className={styles.notice} id={`notice-${record.id}`} key={record.id}>
          {/* The day stands in the margin; the line under the headline says it in full, with the time. */}
          <p className={styles.date} aria-hidden="true">{posted(record.published_at ?? record.first_posted_at)}</p>
          <div className={styles.text}><div><h2>{record.title}</h2>
            <span className={styles.tags}>{record.withdrawn_at && <span className="tag tag-attention">Withdrawn</span>}{record.unread && <span className="tag tag-attention">New</span>}
            {record.kind === "operational" && <span className="tag">Maintenance or closure</span>}{record.for_guardians && <span className="tag">Also shared with guardians</span>}</span>
            <p className="meta">{record.expires_on ? `Until ${untilDay.format(new Date(`${record.expires_on}T00:00:00Z`))} · ` : ""}{record.author} · {record.audience} · {record.published_at ? when.format(record.published_at) : record.withdrawn_at ? `${record.first_posted_at ? `Posted ${when.format(record.first_posted_at)} · ` : ""}withdrawn ${when.format(record.withdrawn_at)}` : "Draft"}</p></div>
          {record.withdrawn_at && <p>{record.mine ? "You withdrew this notice. Only you can still see its words." : `${record.author} withdrew this notice. Please do not follow it.`}</p>}
          {record.body && <p className="prose-text">{record.body}</p>}
          {record.files.length > 0 && <ul className="stack" aria-label="Attached files">{record.files.map(file => <li key={file.id}>
            <a href={`/notices/files/${file.id}?${query}`} download>{file.name}</a> <span className="meta">{size(file.size)}</span></li>)}</ul>}
          {record.mine && record.published_at && <p className="meta notice-reach">{record.reached
            ? `Reach: sent to ${record.reached} ${record.reached === 1 ? "person" : "people"} · ${record.opened} opened it`
            : quick ? "Reach: people can read this now. Their alert is on its way. This count starts when it is sent."
            : "Reach: people can read this now. Their alert has not been sent yet; it can take up to a day. This count starts after that."}</p>}
          {record.mine && record.published_at && <ActionForm action={connected} context={current} label="Withdraw notice" operation="withdraw-notice" secondary
            confirmationTitle={`Withdraw "${record.title}"?`} confirmationLabel="Withdraw" confirmation="Nobody new will be able to read it, and alerts not sent yet stop. People who already read it will see that you withdrew it.">
            <input type="hidden" name="id" value={record.id} />
          </ActionForm>}
          {!record.published_at && !record.withdrawn_at && <ActionForm action={connected} context={current} label="Publish notice" operation="publish-notice" secondary>
            <input type="hidden" name="id" value={record.id} />
          </ActionForm>}
        </div></article>)}
        {older && <p><Link className="button secondary" scroll={false} href={`/notices?${query}&filter=${filter}&show=${show + NOTICES_SHOWN}`}>Show older notices</Link></p>}
      </section>
      {canDraft && <section className="panel">
        <h2 id="create-title">Create notice</h2>
        <FilledNote show={asked.asked} button="Post notice" />
        <ActionForm key={JSON.stringify(asked)} action={connected} context={current} label="Post notice" operation="draft-notice" once>
          <Field label="Audience" name="audience" as="select" missing="Choose who should read it." required defaultValue={audience}
            hint={buildings.length > 0 ? "A building notice must be a maintenance or closure notice. It reaches people with a class or an approved booking there in the next 14 days." : undefined}>
            {asked.asked && <option value="" disabled>Choose who should read it</option>}
            {collegeWide && <option value="college">Whole college</option>}
            {targets.length > 0 && <optgroup label={current.role === "faculty" ? "Your courses" : "One department"}>{targets.map(target =>
              <option key={target.id} value={`${current.role === "faculty" ? "offering" : "department"}:${target.id}`}>{target.name}</option>)}</optgroup>}
            {sections.length > 0 && <optgroup label="One class">{sections.map(section =>
              <option key={section.id} value={`section:${section.id}`}>{section.name}</option>)}</optgroup>}
            {buildings.length > 0 && <optgroup label="One building">{buildings.map(name =>
              <option key={name} value={`building:${name}`}>Only people using {name}</option>)}</optgroup>}
          </Field>
          <Field label="Title" name="title" missing="Give the notice a title." required maxLength={160} defaultValue={asked.title} />
          <Field label="Notice" name="body" as="textarea" missing="Write the notice." required maxLength={8000} />
          <details><summary>More choices: files, an end date, a draft</summary><div className="form-fields">
            <Field label="Attach files (optional)" name="files" type="file" multiple accept={documentAccept} hint={`Up to 3 files: ${documentHint} in all. Everyone who can read this notice can download them.`} />
            <Field label="Kind" name="kind" as="select"><option value="general">General</option><option value="operational">Maintenance or closure</option></Field>
            <Field label="Show until (optional)" name="expires" type="date" />
            {current.role === "admin" && <><label className="row"><input type="checkbox" name="for-guardians" /> Also share with guardians</label>
              <p className="meta">Only for a notice to the whole college. Guardians see it only while guardian access is switched on and a student allows notices.</p></>}
            <label className="row"><input type="checkbox" name="draft-only" /> Save as a draft instead (nobody is told until you publish it)</label>
          </div></details>
          <p className="meta">People can read the notice here as soon as you post it{quick ? ". Their alert usually follows within a minute, and phones get it after 7 AM if you post at night." : ", but their alert can take up to a day."} If it is urgent, also tell them another way. Notices are never sent by email.</p>
        </ActionForm>
      </section>}
    </div>
  </>;
}
