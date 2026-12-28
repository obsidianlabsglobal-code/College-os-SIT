import Link from "next/link";
import { actionLabel, auditAreas } from "../../lib/labels";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome, roleLabels } from "../chrome";
import { accessFilter, accessLog, officeWords } from "../../lib/record-access";
import { account, scope, workspaceQuery, workspaces, type Scope } from "../../lib/scope";
import { auditEvents, parseAuditFilter } from "../../lib/reporting";
import { localeDateFormat } from "../../lib/locale-format";
import { ColumnPicker } from "../experience/ui-kit";

type Params = { institution?: string; role?: string; action?: string; actor?: string; from?: string; to?: string; page?: string; view?: string; show?: string; name?: string };

export const metadata = { title: "Audit log" };

/** The two logs: what was changed, and whose private records were opened. */
function Kinds({ query, opened = false }: { query: string; opened?: boolean }) {
  return <nav className="status-tabs" aria-label="Which log">
    <Link href={`/audit?${query}`} aria-current={opened ? undefined : "page"}>Changes</Link>
    <Link href={`/audit?${query}&show=opened`} aria-current={opened ? "page" : undefined}>Records opened</Link>
  </nav>;
}

async function RecordsOpened({ user, current, selection }: { user: Awaited<ReturnType<typeof account>>; current: Scope; selection: Params }) {
  const filter = accessFilter(selection), log = await accessLog(current, filter), query = workspaceQuery(current);
  if (!log) notFound();
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const page = (n: number) => `/audit?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(query)), show: "opened", ...(filter.name && { name: filter.name }), ...(filter.from && { from: filter.from }), ...(filter.to && { to: filter.to }), page: String(n) })}`;
  return <Chrome user={user} current={current} section="/audit">
    <PageHeader title="Audit log" parent={{ href: `/?${query}`, label: "Today" }} />
    <Kinds query={query} opened />
    <section className="panel stack" aria-labelledby="opened-title">
      <h2 id="opened-title">Records opened</h2>
      <p className="meta">Who opened a student&apos;s private record, once per opening. Kept for one year. The student sees these on Your data, except a support case about them.</p>
      <form className="row" method="get">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} /><input type="hidden" name="show" value="opened" />
        <label>Student or staff name<input name="name" defaultValue={filter.name} maxLength={120} /></label>
        <label>From<input type="date" name="from" defaultValue={filter.from ?? undefined} /></label>
        <label>To<input type="date" name="to" defaultValue={filter.to ?? undefined} /></label>
        <div><button className="button">Search</button></div>
      </form>
      {log.rows.length ? <ul className="items">{log.rows.map(r => <li key={r.id}><strong>{r.reader}</strong> <span className="meta">{r.role === "guardian" ? "Parent or guardian" : roleLabels[r.role]}</span>
        <br />{officeWords[r.what]} of {r.subject}<br /><span className="meta">{when.format(r.opened_at)}</span></li>)}</ul> : <p className="empty-state">No openings match.</p>}
      {(filter.page > 1 || log.more) && <nav className="row" aria-label="Pages">{filter.page > 1 && <Link href={page(filter.page - 1)}>Newer</Link>}{log.more && <Link href={page(filter.page + 1)}>Older</Link>}</nav>}
    </section>
  </Chrome>;
}

// Audit viewer: metadata only. Records are linked by identifier; their contents stay behind each workflow's own checks.
export default async function AuditLog({ searchParams }: { searchParams: Promise<Params> }) {
  const [selection, user] = await Promise.all([searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  if (current.role !== "admin") notFound();
  if (selection.show === "opened") return <RecordsOpened user={user} current={current} selection={selection} />;
  const parsed = parseAuditFilter({ action: selection.action, actor: selection.actor, from: selection.from, to: selection.to, page: selection.page });
  const filter = parsed.success ? parsed.data : { action: "", actor: "", page: 1 };
  const [result, options] = await Promise.all([auditEvents(current, filter), workspaces(user.id)]);
  if (!result) notFound();
  const query = workspaceQuery(current);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "medium", timeZone: options.find(option => option.id === current.institution)?.timezone ?? "Asia/Kolkata" });
  const pageLink = (page: number, view = selection.view === "timeline" ? "timeline" : "") => `/audit?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(query)),
    ...Object.fromEntries(Object.entries(filter).filter(([key, value]) => key !== "page" && value)), page: String(page), ...(view ? { view } : {}) })}`;
  return <Chrome user={user} current={current} section="/audit">
    <PageHeader title="Audit log" parent={{ href: `/?${query}`, label: "Today" }} />
    <Kinds query={query} />
    <section className="panel stack" aria-labelledby="audit-filter">
      <h2 id="audit-filter">Search events</h2>
      <p className="meta">Shows who changed which record and when. Record contents, marks, messages and files are never shown here.</p>
      {!parsed.success && <p role="alert">Some filters were invalid and have been cleared.</p>}
      <form className="row" method="get">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>Area<select name="action" defaultValue={filter.action}><option value="">All areas</option>
          {auditAreas.map(area => <option key={area.value} value={area.value}>{area.label}</option>)}</select></label>
        <label>Actor name<input name="actor" defaultValue={filter.actor} maxLength={120} /></label>
        <label>From<input type="date" name="from" defaultValue={filter.from} /></label>
        <label>To<input type="date" name="to" defaultValue={filter.to} /></label>
        <div><button className="button">Search</button></div>
      </form>
    </section>
    <section className="panel stack" aria-labelledby="audit-results">
      <h2 id="audit-results">Events{result.page > 1 ? ` · page ${result.page}` : ""}</h2>
      <nav className="status-tabs" aria-label="Show events as">
        <Link href={pageLink(result.page, "")} aria-current={selection.view !== "timeline" ? "page" : undefined}>Table</Link>
        <Link href={pageLink(result.page, "timeline")} aria-current={selection.view === "timeline" ? "page" : undefined}>Timeline</Link>
      </nav>
      {result.rows.length && selection.view === "timeline" ? <ol className="items nx-timeline">{result.rows.map(row => <li key={row.id}>
        <strong>{actionLabel(row.action)}</strong> <span className="meta">· {row.ref ?? "Record"}{row.revision !== null ? ` · revision ${row.revision}` : ""}</span>
        <p className="meta">{row.actor}{row.actor_role ? ` (${row.actor_role})` : ""} · <time dateTime={new Date(row.occurred_at).toISOString()}>{when.format(row.occurred_at)}</time></p>
      </li>)}</ol>
      // Bible p7 (row 380): the office can hide columns it does not need; the choice is kept on this phone.
      : result.rows.length ? <ColumnPicker storageKey="audit-events" columns={["When", "Action", "Actor", "Record"]}><div className="table-scroll" role="region" aria-label="Audit events" tabIndex={0}><table>
        <thead><tr><th scope="col">When</th><th scope="col">Action</th><th scope="col">Actor</th><th scope="col">Record</th></tr></thead>
        <tbody>{result.rows.map(row => <tr key={row.id}>
          <td>{when.format(row.occurred_at)}</td><td data-action={row.action}>{actionLabel(row.action)}</td>
          <td>{row.actor}{row.actor_role && <span className="meta"> · {row.actor_role}</span>}</td>
          <td data-record={row.entity_id}>{row.ref ?? "Record"}{row.revision !== null && <span className="meta"> · revision {row.revision}</span>}</td>
        </tr>)}</tbody>
      </table></div></ColumnPicker> : <p className="empty-state">No events match these filters.</p>}
      <nav className="row" aria-label="Audit pages">
        {result.page > 1 && <Link href={pageLink(result.page - 1)}>Newer events</Link>}
        {result.more && <Link href={pageLink(result.page + 1)}>Older events</Link>}
      </nav>
    </section>
  </Chrome>;
}
