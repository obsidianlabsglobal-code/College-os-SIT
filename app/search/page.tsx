import Link from "next/link";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { searchAction } from "../actions/search";
import { ask } from "../../lib/ask";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { feesPreviewAvailable } from "../../lib/fees-preview";
import { recentSearches, relatedWords, rememberSearch, RELATED } from "../../lib/search";
import { AskField } from "./ask-field";
import { Results } from "./results";
import styles from "./ask.module.css";

export const metadata = { title: "Search" };

export default async function Search({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const q = (params.q ?? "").trim().slice(0, 200);
  const result = q.length >= 2 ? await ask(current, q, { fees: feesPreviewAvailable(current, user) }) : null;
  // Only a search for a record is kept in this person's recent list; an ask ("sick leave tomorrow") is not stored.
  if (result && !result.sure) await rememberSearch(current, q.slice(0, 120));
  const [recent, own] = await Promise.all([recentSearches(current), relatedWords(current)]);
  const query = workspaceQuery(current);
  const total = result ? (result.answer ? 1 : 0) + result.do.length + result.pages.length + result.records.length : 0;
  return <Chrome user={user} current={current} section="/search">
    <PageHeader title="Search" parent={{ href: `/?${query}`, label: "Today" }}
      context="Say what you need in your own words. It finds pages, people and records, answers from your own records, and opens forms already started. You only see what you could open on each page." />
    <section className="panel stack" aria-labelledby="search-title">
      <h2 id="search-title" className="sr-only">Search</h2>
      <form method="get" role="search" className={styles.bar}>
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <AskField defaultValue={q} key={q} /><button className="button">Find</button>
      </form>
      {!q && recent.length > 0 && <nav aria-label="Recent searches" className="row">
        <span className="meta">Recent:</span>{recent.map(r => <Link key={r} href={`/search?${query}&q=${encodeURIComponent(r)}`}>{r}</Link>)}</nav>}
    </section>
    {result && <section className="panel stack" aria-labelledby="results-title">
      <h2 id="results-title">{total ? result.sure ? "Found" : "Possible matches" : "No results"}</h2>
      {result.didYouMean && <p>Did you mean <Link href={`/search?${query}&q=${encodeURIComponent(result.didYouMean)}`}>{result.didYouMean}</Link>?</p>}
      <Results result={result} />
    </section>}
    {current.role === "admin" && <section className="panel stack" aria-labelledby="related-title">
      <h2 id="related-title">Related words</h2>
      <p className="meta">Words that should find each other in search. Built in: {RELATED.map(g => g.join(" / ")).join("; ")}.</p>
      {own.length > 0 && <ul className="items">{own.map(g => <li key={g.id}>{g.words.join(" / ")}
        <ActionForm action={searchAction} context={current} operation="related-remove" label="Remove" secondary><input type="hidden" name="id" value={g.id} /></ActionForm></li>)}</ul>}
      <ActionForm action={searchAction} context={current} operation="related-add" label="Add related words">
        <label>Words, separated by commas<input name="words" required maxLength={400} placeholder="e.g. seminar hall, auditorium" /></label>
      </ActionForm>
    </section>}
  </Chrome>;
}
