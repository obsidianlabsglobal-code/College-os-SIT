import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { publicationAction } from "../actions/publications";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { accessLabels, apa, ieee, manualSources, publicationDepartments, publicationKinds, searchInput, searchPublications, sharingLabels, sourceLabels } from "../../lib/publications";
import { indexLabels, indexStatus, searchIndex, type IndexSearch } from "../../lib/literature-index";

export const metadata = { title: "Publication library" };

// FC-022: search the department publication library and copy citations. When the deployment switches an external index
// on for this college, a teacher's keyword search also shows that index's records, labelled with their source and
// retrieval time, and a teacher may save one into the library with that provenance.
export default async function Publications({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["faculty", "hod", "principal"].includes(current.role)) notFound();
  const filters = { q: params.q, author: params.author, from: params.from, to: params.to };
  const parsed = searchInput.safeParse(Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined)));
  const [results, departments] = await Promise.all([parsed.success ? searchPublications(current, parsed.data) : [], publicationDepartments(current)]);
  const query = workspaceQuery(current);
  const searched = Object.values(filters).some(Boolean);
  const teacher = current.role === "faculty" || current.role === "hod";
  const status = indexStatus(current.institution);
  let outside: IndexSearch | null = null;
  if (teacher && status.provider && parsed.success && params.q?.trim()) {
    outside = await searchIndex(current, parsed.data).catch(() => ({ state: "unavailable" as const, label: status.label ?? "", results: [] as [],
      detail: "External index unavailable. The library results below are complete; try the external index again later." }));
  }
  return <Chrome user={user} current={current} section="/growth">
    <PageHeader title="Publication library" parent={{ href: `/growth?${query}`, label: "Development and research" }}
      context={status.provider && teacher
        ? `Publications your department recorded, and those other departments shared with the college. Keyword searches also look in ${status.label}; only your search words are sent.`
        : "Publications your department recorded, and those other departments shared with the college. Only this library is searched; no outside index or database is contacted."} />
    <section className="panel stack" aria-labelledby="search-title">
      <h2 id="search-title">Search</h2>
      <form method="get" className="form" aria-label="Search publications">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>Keywords<input name="q" maxLength={120} defaultValue={params.q ?? ""} /></label>
        <label>Author<input name="author" maxLength={80} defaultValue={params.author ?? ""} /></label>
        <div className="row">
          <label>From year<input name="from" type="number" min={1900} max={2100} defaultValue={params.from ?? ""} /></label>
          <label>To year<input name="to" type="number" min={1900} max={2100} defaultValue={params.to ?? ""} /></label>
        </div>
        <div><button className="button">Search</button></div>
      </form>
      {!parsed.success && <p className="error" role="alert">{parsed.error.issues[0]?.message?.startsWith("The first") ? parsed.error.issues[0].message : "Check the search details."}</p>}
    </section>
    <section className="panel stack" aria-labelledby="results-title">
      <h2 id="results-title">{searched ? `Results (${results.length}${results.length === 50 ? "+" : ""})` : "Recent publications"}</h2>
      {results.length ? <ul className="items">{results.map(p => <li key={p.id}><article aria-label={p.title} className="stack">
        <div className="row spread"><h3>{p.title}</h3><span className={p.access === "open" ? "tag" : "tag tag-attention"}>{accessLabels[p.access]}</span></div>
        <p>{p.authors.map(a => `${a.given} ${a.family}`.trim()).join(", ")} · {p.year} · {p.venue}</p>
        <p className="meta">{publicationKinds[p.kind]} · {p.department}{p.own ? ` · ${sharingLabels[p.sharing]}` : " · Shared with the college"}</p>
        <p className="meta">Added by {p.added_by} on {p.added_on}, from {p.index_provider ? `${indexLabels[p.index_provider]} (record ${p.index_id}, retrieved ${p.retrieved_on})`
          : sourceLabels[p.source]}{p.source_note ? ` (${p.source_note})` : ""}</p>
        <p className="meta">{p.doi ? `DOI ${p.doi}` : p.url}</p>
        <details><summary>Cite</summary>
          <p className="meta">IEEE</p><p className="prose-text" style={{ overflowWrap: "anywhere" }}>{ieee(p)}</p>
          <p className="meta">APA</p><p className="prose-text" style={{ overflowWrap: "anywhere" }}>{apa(p)}</p>
          <p className="meta">Plain text. Add italics for the venue or book title in your document.</p>
        </details>
        {p.removable && <ActionForm action={publicationAction} context={current} operation="remove" label="Remove from library" secondary
          confirmationTitle="Remove this publication?" confirmationLabel="Remove" confirmation="It will no longer appear in searches. The record of who added it stays.">
          <input type="hidden" name="publication" value={p.id} /></ActionForm>}
      </article></li>)}</ul> : <p>{searched ? "No publications match. Try fewer words." : "No publications yet."}</p>}
    </section>
    {teacher && <section className="panel stack" aria-labelledby="index-title">
      <h2 id="index-title">External index</h2>
      {!status.provider ? <p>{status.detail}</p> : !outside ? <p className="meta">{status.detail} Type keywords above to search it too.</p>
        : outside.state !== "ok" ? <p className={outside.state === "unavailable" || outside.state === "rate_limited" ? "error" : "meta"} role={outside.state === "unavailable" ? "alert" : undefined}>
          {outside.state === "unavailable" ? <><strong>External index unavailable.</strong> {outside.detail.replace(/^External index unavailable\. /, "")}</> : outside.detail}</p>
        : <>
          <p className="meta">{outside.results.length ? `${outside.results.length} from ${outside.label}${outside.results[0] ? `, retrieved ${outside.results[0].retrieved}` : ""}. Sent: “${outside.sentWords.join(" ")}”.`
            : `No matches in ${outside.label}. Sent: “${outside.sentWords.join(" ")}”.`} Only records marked open access are free to read.</p>
          {outside.results.length > 0 && <ul className="items">{outside.results.map(r => <li key={r.id}><article aria-label={r.title} className="stack">
            <div className="row spread"><h3>{r.title}</h3><span className={r.open ? "tag" : "tag tag-attention"}>{r.open ? "Open access" : "Access not confirmed"}</span></div>
            <p>{r.authors.map(a => `${a.given} ${a.family}`.trim()).join(", ")} · {r.year} · {r.venue}</p>
            <p className="meta">{publicationKinds[r.kind]} · From {indexLabels[r.provider]}, record {r.index_id}, retrieved {r.retrieved}</p>
            <p className="meta" style={{ overflowWrap: "anywhere" }}>{r.doi ? `DOI ${r.doi}` : r.url}</p>
            {r.oaUrl && <p className="meta" style={{ overflowWrap: "anywhere" }}>Free copy: {r.oaUrl}</p>}
            <details><summary>Cite</summary>
              <p className="meta">IEEE</p><p className="prose-text" style={{ overflowWrap: "anywhere" }}>{ieee(r)}</p>
              <p className="meta">APA</p><p className="prose-text" style={{ overflowWrap: "anywhere" }}>{apa(r)}</p>
              <p className="meta">Built from the {indexLabels[r.provider]} record {r.index_id}, retrieved {r.retrieved}. Check it against the publisher before you rely on it.</p>
            </details>
            {departments.length > 0 && <details><summary>Save to the library</summary>
              <ActionForm action={publicationAction} context={current} operation="save-index" label="Save to library">
                <input type="hidden" name="result" value={r.id} />
                <label>Department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
                {!r.open && <label>How readers can get it<select name="access" defaultValue="library">
                  <option value="library">{accessLabels.library}</option><option value="author">{accessLabels.author}</option></select></label>}
                <label>Who can find it<select name="sharing" defaultValue="department">{Object.entries(sharingLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              </ActionForm></details>}
          </article></li>)}</ul>}
        </>}
    </section>}
    {departments.length > 0 && <section className="panel stack" aria-labelledby="add-title">
      <h2 id="add-title">Add a publication</h2>
      <ActionForm action={publicationAction} context={current} operation="add" label="Add to library">
        <label>Department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Type<select name="kind" defaultValue="article">{Object.entries(publicationKinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Title<input name="title" required maxLength={300} /></label>
        <label>Authors<textarea name="authors" required maxLength={3000} aria-describedby="authors-help" /></label>
        <p className="meta" id="authors-help">One per line, or separated by semicolons. Write Family name, Given names (for example Sen, Asha).</p>
        <label>Year<input name="year" type="number" required min={1900} max={2100} /></label>
        <label>Journal, conference or publisher<input name="venue" required maxLength={300} /></label>
        <div className="row">
          <label>Volume (optional)<input name="volume" maxLength={20} /></label>
          <label>Issue (optional)<input name="issue" maxLength={20} /></label>
          <label>Pages (optional)<input name="pages" maxLength={17} /></label>
        </div>
        <label>DOI or https link<input name="identifier" required maxLength={500} /></label>
        <label>How readers can get it<select name="access" defaultValue="open">{Object.entries(accessLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Where you found it<select name="source" defaultValue="publisher">{manualSources.map(k => <option key={k} value={k}>{sourceLabels[k][0].toUpperCase() + sourceLabels[k].slice(1)}</option>)}</select></label>
        <label>Note on the source (optional)<input name="sourceNote" maxLength={300} /></label>
        <label>Who can find it<select name="sharing" defaultValue="department">{Object.entries(sharingLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </ActionForm>
    </section>}
  </Chrome>;
}
