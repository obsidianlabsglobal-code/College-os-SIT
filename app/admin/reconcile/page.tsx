import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { reconcileAction } from "../../actions/reconcile";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { RECONCILE_COLUMNS, reconciliationRun, reconciliationRuns, type Field, type Outcome, type ReconciliationRow } from "../../../lib/import-reconciliation";
import { localeDateFormat } from "../../../lib/locale-format";

const outcomes: Outcome[] = ["differs", "only_outside", "only_nexus", "matched"];
const outcomeLabel: Record<Outcome, string> = { matched: "Same in both", differs: "Details differ", only_outside: "Only in the outside list", only_nexus: "Only in NEXUS" };
const fieldLabel: Record<Field, string> = { name: "name", email: "email", usn: "USN" };
const countOf = (run: Record<Outcome, number>, o: Outcome) => run[o];

/** What the row says, in plain words: which details differ, or which side has the student. */
function rowLabel(row: ReconciliationRow) {
  return row.outcome === "differs" ? `Details differ: ${row.fields.map(f => fieldLabel[f]).join(", ")}` : outcomeLabel[row.outcome];
}
/** The details shown for a row: NEXUS's record where there is one, the outside list's where there is not. */
function details(row: ReconciliationRow) {
  if (row.outcome === "only_outside") return { name: row.outside_name!, email: row.outside_email!, usn: row.outside_usn! };
  return { name: row.name || row.email || "—", email: row.email ?? "—", usn: row.usn ?? "no USN in NEXUS" };
}
function outsideNote(row: ReconciliationRow) {
  if (row.outcome !== "differs") return null;
  const value = { name: row.outside_name, email: row.outside_email, usn: row.outside_usn };
  return `Outside list: ${row.fields.map(f => `${fieldLabel[f]} ${value[f]}`).join("; ")}`;
}

export const metadata = { title: "Compare an outside student list" };

export default async function Reconcile({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin") notFound();
  const query = workspaceQuery(current);
  const [runs, chosen] = await Promise.all([reconciliationRuns(current).catch(() => []), params.run ? reconciliationRun(current, params.run).catch(() => null) : null]);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const shown: Outcome = chosen ? (outcomes.includes(params.show as Outcome) ? params.show as Outcome : outcomes.find(o => countOf(chosen.run, o)) ?? "matched") : "matched";
  const rows = chosen?.rows.filter(r => r.outcome === shown) ?? [];
  return <Chrome user={user} current={current} section="/admin">
    <PageHeader title="Compare an outside student list" parent={{ href: `/admin/roster-import?${query}`, label: "Import teachers and students" }}
      context="Upload the university's or another outside system's student list. NEXUS compares it with this college's active students and keeps the report. Nothing about any student changes." />
    <section className="panel stack" aria-labelledby="compare-title">
      <h2 id="compare-title">Outside list</h2>
      <p className="meta">The first line must name the columns <code>{RECONCILE_COLUMNS.join(",")}</code>, in any order. Other columns are ignored and not kept. At most 400 students per list.</p>
      <ActionForm action={reconcileAction} context={current} label="Compare with NEXUS">
        <label>Where the list came from<input name="source_system" required minLength={2} maxLength={120} placeholder="For example: VTU student list" /></label>
        <label>Authorized by (name and post)<input name="authorized_by" required minLength={2} maxLength={120} placeholder="For example: A. Kumar, Registrar" /></label>
        <label>List file (CSV)<input type="file" name="file" accept=".csv,text/csv" /></label>
        <label>Or paste the list<textarea name="csv" rows={6} /></label>
      </ActionForm>
    </section>
    {chosen && <section className="panel stack" aria-labelledby="run-title">
      <h2 id="run-title">Comparison with {chosen.run.source_system}</h2>
      <p className="meta">Authorized by {chosen.run.authorized_by} · run by {chosen.run.run_by} · {when.format(chosen.run.run_at)} · {chosen.run.outside_rows} {chosen.run.outside_rows === 1 ? "row" : "rows"} in the outside list</p>
      <dl className="metrics" aria-label="Comparison counts">
        {outcomes.map(o => <div key={o}><dt>{outcomeLabel[o]}</dt><dd>{countOf(chosen.run, o)}</dd></div>)}
      </dl>
      <nav aria-label="Rows by outcome" className="status-tabs">
        {outcomes.map(o => <Link key={o} href={`/admin/reconcile?${query}&run=${chosen.run.id}&show=${o}`} aria-current={o === shown ? "page" : undefined}>
          {outcomeLabel[o]} <span className="count">{countOf(chosen.run, o)}</span></Link>)}
      </nav>
      {rows.length ? <>
        <ul className="items only-phone" aria-label={`${outcomeLabel[shown]} rows`}>{rows.map(r => { const d = details(r); const note = outsideNote(r); return <li key={r.position} className="stack">
          <div className="row spread"><strong>{d.name}</strong><span className={r.outcome === "matched" ? "tag" : "tag tag-attention"}>{rowLabel(r)}</span></div>
          <p className="meta">{d.email} · {d.usn}{r.line ? ` · line ${r.line}` : ""}</p>
          {note && <p className="meta">{note}</p>}
        </li>; })}</ul>
        <div className="table-scroll only-laptop" role="region" aria-label={`${outcomeLabel[shown]} table`} tabIndex={0}><table className="standings">
          <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">USN</th><th scope="col">Line</th><th scope="col">Outcome</th><th scope="col">Outside list says</th></tr></thead>
          <tbody>{rows.map(r => { const d = details(r); const note = outsideNote(r); return <tr key={r.position}><th scope="row">{d.name}</th><td>{d.email}</td><td>{d.usn}</td>
            <td>{r.line ?? "—"}</td><td>{rowLabel(r)}</td><td>{note ? note.replace(/^Outside list: /, "") : "—"}</td></tr>; })}</tbody>
        </table></div>
      </> : <p className="empty-state">No rows here.</p>}
      <p className="meta">This is a report only. Fix differences in NEXUS through student records, or ask the outside system to correct its list.</p>
    </section>}
    <section className="panel stack" aria-labelledby="runs-title">
      <h2 id="runs-title">Recent comparisons</h2>
      {runs.length ? <ul className="items">{runs.map(r => <li key={r.id}>
        <Link href={`/admin/reconcile?${query}&run=${r.id}`}>{r.source_system}</Link>
        <p className="meta">{when.format(r.run_at)} · by {r.run_by} · authorized by {r.authorized_by} · {r.matched} same, {r.differs} differ, {r.only_outside} only outside, {r.only_nexus} only in NEXUS</p>
      </li>)}</ul> : <p className="empty-state">No comparisons yet.</p>}
    </section>
  </Chrome>;
}
