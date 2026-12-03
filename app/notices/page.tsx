import { PageHeader } from "../page-header";
import Link from "next/link";
import { account, scope, workspaces, workspaceQuery } from "../../lib/scope";
import { noticeBuildings, notices, noticeTargets } from "../../lib/connected";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { connected } from "../actions/connected";
import { viewerLocale } from "../../lib/locale-format";

export default async function Notices({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string; filter?: string }> }) {
  const [selection,user] = await Promise.all([searchParams,account()]);
  const current = await scope(selection.institution,selection.role);
  const filter = selection.filter === "published" || selection.filter === "draft" ? selection.filter : "all";
  const [records,targets,options,buildings] = await Promise.all([notices(current,filter),noticeTargets(current),workspaces(user.id),noticeBuildings(current)]);
  const timezone = options.find(option => option.id === current.institution)?.timezone ?? "UTC";
  const query = workspaceQuery(current);
  const canDraft = current.role === "admin" || targets.length > 0;
  return <Chrome user={user} current={current} section="/notices">
    <PageHeader title="Notices" parent={{ href: `/?${query}`, label: "Workspace" }} />
      <nav className="row" aria-label="Filter notices">
        {(["all","published",...(canDraft ? ["draft"] : [])]).map(value => <Link key={value}
          href={`/notices?${query}&filter=${value}`} aria-current={value === filter ? "page" : undefined}>
          {value === "all" ? "All notices" : value === "draft" ? "Drafts" : "Published"}</Link>)}
      </nav>
    <div className={canDraft ? "grid" : "stack"}>
      <section className="panel stack" aria-label="Notice list">
        {!records.length && <p className="empty-state">No notices match this view.</p>}
        {records.map(record => <article className="stack" id={`notice-${record.id}`} key={record.id}>
          <div><h2>{record.title}</h2>{record.kind === "operational" && <span className="tag">Maintenance or closure</span>}{record.for_guardians && <span className="tag">Also shared with guardians</span>}<p className="meta">{record.expires_on ? `Until ${record.expires_on} · ` : ""}{record.author} · {record.audience} · {record.published_at
            ? new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(record.published_at) : "Draft"}</p></div>
          <p className="prose-text">{record.body}</p>
          {!record.published_at && <ActionForm action={connected} context={current} label="Publish notice" operation="publish-notice" secondary>
            <input type="hidden" name="id" value={record.id} />
          </ActionForm>}
        </article>)}
      </section>
      {canDraft && <section className="panel">
        <h2>Create notice</h2>
        <ActionForm action={connected} context={current} label="Save notice draft" operation="draft-notice">
          {current.role === "admin" ? <label>Audience<select name="building" defaultValue="">
            <option value="">Entire institution</option>
            {buildings.map(name => <option key={name} value={name}>Only people using {name}</option>)}
          </select><span className="meta">A building notice must be a maintenance or closure notice. It reaches people with a class or an approved booking there in the next 14 days.</span></label> : <label>Audience<select name="target" required>
            {targets.map(target => <option key={target.id} value={target.id}>{target.name}</option>)}
          </select></label>}
          <label>Title<input name="title" required maxLength={160} /></label>
          <label>Notice<textarea name="body" required maxLength={8000} /></label>
          <label>Kind<select name="kind"><option value="general">General</option><option value="operational">Maintenance or closure</option></select></label>
          <label>Show until (optional)<input type="date" name="expires" /></label>
          {current.role === "admin" && <><label><input type="checkbox" name="for-guardians" /> Also share with guardians</label>
            <p className="meta">Only for a notice to the whole college. Guardians see it only while guardian access is switched on and a student allows notices.</p></>}
        </ActionForm>
      </section>}
    </div>
  </Chrome>;
}
