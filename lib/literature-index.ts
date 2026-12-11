import { createHash } from "node:crypto";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Env, FetchLike } from "./channel-transport";
import { approvedColleges, externalGet, ExternalFetchError, localOrFictional } from "./external-fetch";
import { parseAuthors, publicationOwnDepartments, searchInput, type Author } from "./publications";
import type { Scope } from "./scope";

// FC-022: one adapter to an outside publication index, chosen only by environment variables:
//
//   nothing set                                   -> off: the library page says the external index is not switched on
//   NEXUS_LITERATURE_INDEX=openalex
//     + NEXUS_LITERATURE_INDEX_INSTITUTIONS (ids) -> the OpenAlex works API (free, no key), for the listed colleges only
//   NEXUS_LITERATURE_INDEX=fixture                -> a built-in set of fictional records, only on a local database or the
//                                                    fictional pilot; it answers in the OpenAlex shape and never leaves
//                                                    this process
//
// What leaves the college: the search words a teacher typed (emails, links, handles and long numbers are dropped), and
// the year range. Never the author box, a name, an email, the college or the member. Each member may run a limited number
// of outside searches an hour. A timeout or failure shows "External index unavailable" and the library search still works.
// Tests never call OpenAlex: they pass a stub fetch.

export type IndexProvider = "openalex" | "fixture";
export type IndexStatus = { state: "not_configured" | "test" | "live"; provider: IndexProvider | null; label: string | null; detail: string };
export const indexLabels: Record<IndexProvider, string> = { openalex: "OpenAlex", fixture: "Test index (fictional records)" };
export const OPENALEX_WORKS = "https://api.openalex.org/works";
export const HOURLY_SEARCHES = 20;
const TIMEOUT_MS = 6000;
const MAX_BYTES = 1_000_000;
const PER_PAGE = 10;
const REUSE_MINUTES = 10;

export type IndexDeps = { env?: Env; fetch?: FetchLike; timeoutMs?: number };

/** Whether this college may search an outside index, and which. Safe to show: no key, no query. */
export function indexStatus(institution: string | null, env: Env = process.env): IndexStatus {
  const provider = (env.NEXUS_LITERATURE_INDEX ?? "").trim();
  if (!provider) return { state: "not_configured", provider: null, label: null, detail: "The external index is not switched on. Only the college library is searched." };
  if (provider === "fixture") return localOrFictional(env)
    ? { state: "test", provider: "fixture", label: indexLabels.fixture, detail: "Test index: fictional records for local and pilot use. No outside service is contacted." }
    : { state: "not_configured", provider: null, label: null, detail: "The external index is not switched on. The test index works only on a local or fictional pilot database." };
  if (provider === "openalex") return institution && approvedColleges(env.NEXUS_LITERATURE_INDEX_INSTITUTIONS).includes(institution)
    ? { state: "live", provider: "openalex", label: indexLabels.openalex, detail: "Results also come from OpenAlex, an open index of scholarly works. Only your search words are sent." }
    : { state: "not_configured", provider: null, label: null, detail: "The external index is not switched on for this college." };
  return { state: "not_configured", provider: null, label: null, detail: "The external index is not switched on. The server names an index NEXUS does not support." };
}

const email = /\S+@\S+/;
const link = /^(https?:|www\.)/i;
const longNumber = /\d{6,}/;
/** The words sent outside: letters, digits and simple joiners only, at most six; nothing that looks like contact details. */
export function externalTerms(q: string | undefined) {
  // Phone numbers may be typed with spaces; any run with ten or more digits is removed before the words are split.
  return (q ?? "").replace(/\+?\d[\d\s().-]{7,}\d/g, run => run.replace(/\D/g, "").length >= 10 ? " " : run).split(/\s+/).filter(Boolean)
    .filter(word => !email.test(word) && !link.test(word) && !word.startsWith("@") && !longNumber.test(word.replace(/[\s+().-]/g, "")))
    .map(word => word.normalize("NFKC").replace(/[^\p{L}\p{N}'-]/gu, ""))
    .filter(word => word.length >= 2 && word.length <= 40).slice(0, 6);
}

export type IndexRecord = { kind: "article" | "conference" | "book" | "chapter" | "report"; title: string; authors: Author[]; year: number; venue: string;
  volume: string | null; issue: string | null; pages: string | null; doi: string | null; url: string | null; open: boolean; oaUrl: string | null; indexUrl: string };

const clean = (value: unknown, max: number) => typeof value === "string"
  ? value.replace(/<[^>]*>/g, "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) || null : null;
const httpsUrl = (value: unknown) => {
  if (typeof value !== "string" || value.length > 500) return null;
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null; } catch { return null; }
};
const kindOf = (type: unknown, crossref: unknown): IndexRecord["kind"] =>
  crossref === "proceedings-article" ? "conference" : type === "book" ? "book" : type === "book-chapter" ? "chapter" : type === "report" ? "report" : "article";

/** Maps one OpenAlex work to a citable record, or null when it lacks what a citation needs. */
export function mapWork(work: unknown): { id: string; record: IndexRecord } | null {
  if (!work || typeof work !== "object") return null;
  const w = work as Record<string, unknown>;
  const id = typeof w.id === "string" ? w.id.match(/^https:\/\/openalex\.org\/(W\d{1,15})$/)?.[1] : undefined;
  const title = clean(w.display_name ?? w.title, 300);
  const year = Number(w.publication_year);
  if (!id || !title || !Number.isInteger(year) || year < 1900 || year > 2100) return null;
  const authors = (Array.isArray(w.authorships) ? w.authorships : []).slice(0, 30)
    .map(a => clean((a as { author?: { display_name?: unknown } })?.author?.display_name, 160))
    .filter((name): name is string => !!name && !/[<>{}]/.test(name))
    .flatMap(name => parseAuthors(name.replace(/[;,]/g, " "))).filter(a => a.family.length <= 80 && a.given.length <= 80);
  if (!authors.length) return null;
  const location = (w.primary_location ?? {}) as { source?: { display_name?: unknown; host_organization_name?: unknown } | null; landing_page_url?: unknown };
  const venue = clean(location.source?.display_name, 300) ?? clean(location.source?.host_organization_name, 300) ?? "Venue not stated";
  const biblio = (w.biblio ?? {}) as Record<string, unknown>;
  const first = clean(biblio.first_page, 8), last = clean(biblio.last_page, 8);
  const pages = first && /^[0-9A-Za-z]{1,8}$/.test(first) ? (last && last !== first && /^[0-9A-Za-z]{1,8}$/.test(last) ? `${first}–${last}` : first) : null;
  const doiText = typeof w.doi === "string" ? w.doi.replace(/^https:\/\/doi\.org\//i, "") : "";
  const doi = /^10\.\d{4,9}\/\S+$/.test(doiText) && doiText.length <= 200 ? doiText : null;
  const oa = (w.open_access ?? {}) as { is_oa?: unknown; oa_url?: unknown };
  const indexUrl = `https://openalex.org/${id}`;
  return { id, record: {
    kind: kindOf(w.type, w.type_crossref), title, authors, year, venue,
    volume: clean(biblio.volume, 20), issue: clean(biblio.issue, 20), pages, doi,
    url: doi ? null : httpsUrl(location.landing_page_url) ?? indexUrl,
    open: oa.is_oa === true, oaUrl: oa.is_oa === true ? httpsUrl(oa.oa_url) : null, indexUrl,
  } };
}

/** The OpenAlex request for some search words and years. Nothing else is put in it. */
export function openAlexUrl(words: string[], from?: number, to?: number) {
  const url = new URL(OPENALEX_WORKS);
  url.searchParams.set("search", words.join(" "));
  if (from && to) url.searchParams.set("filter", `publication_year:${from}-${to}`);
  else if (from) url.searchParams.set("filter", `publication_year:>${from - 1}`);
  else if (to) url.searchParams.set("filter", `publication_year:<${to + 1}`);
  url.searchParams.set("per-page", String(PER_PAGE));
  url.searchParams.set("select", "id,doi,display_name,publication_year,type,type_crossref,authorships,primary_location,open_access,biblio");
  return url.toString();
}

// Fictional records the fixture index answers with, in the OpenAlex works shape, so the same mapping is used.
const fixtureWorks = [
  { id: "https://openalex.org/W900000001", doi: "https://doi.org/10.5555/fixture.campus.1", display_name: "Fictional study of campus noise and attention",
    publication_year: 2024, type: "article", authorships: [{ author: { display_name: "Kavya Menon" } }, { author: { display_name: "Arjun Pillai" } }],
    primary_location: { source: { display_name: "Fictional Journal of Learning Spaces" }, landing_page_url: "https://journal.example.org/fjls/1" },
    open_access: { is_oa: true, oa_url: "https://repository.example.org/fjls-1.pdf" }, biblio: { volume: "8", issue: "1", first_page: "11", last_page: "24" } },
  { id: "https://openalex.org/W900000002", doi: null, display_name: "Fictional sensor networks for campus buildings",
    publication_year: 2022, type: "article", type_crossref: "proceedings-article", authorships: [{ author: { display_name: "Nila Raman" } }],
    primary_location: { source: { display_name: "Fictional Conference on Embedded Campus Systems" }, landing_page_url: "https://proceedings.example.org/fcecs/2" },
    open_access: { is_oa: false, oa_url: null }, biblio: { first_page: "5" } },
  { id: "https://openalex.org/W900000003", doi: "https://doi.org/10.5555/fixture.grid.3", display_name: "Fictional microgrid planning for colleges",
    publication_year: 2019, type: "book", authorships: [{ author: { display_name: "Tara Bhat" } }, { author: { display_name: "Imran Qureshi" } }],
    primary_location: { source: { display_name: "Fictional Academic Press" } }, open_access: { is_oa: false }, biblio: {} },
];

/** The fixture transport: answers an OpenAlex works request from the fictional records above. Never uses the network. */
export const fixtureIndexFetch: FetchLike = async url => {
  const parsed = new URL(url);
  const words = (parsed.searchParams.get("search") ?? "").toLowerCase().split(" ").filter(Boolean);
  const results = fixtureWorks.filter(work => words.some(word => work.display_name.toLowerCase().includes(word)));
  return new Response(JSON.stringify({ meta: { count: results.length }, results }), { status: 200, headers: { "Content-Type": "application/json" } });
};

/** One request to the index. Returns the mapped records in the index's order. Throws ExternalFetchError on any failure. */
export async function queryIndex(provider: IndexProvider, words: string[], years: { from?: number; to?: number }, fetchImpl: FetchLike, timeoutMs = TIMEOUT_MS) {
  const body = await externalGet(openAlexUrl(words, years.from, years.to),
    { fetch: provider === "fixture" ? fixtureIndexFetch : fetchImpl, timeoutMs, maxBytes: MAX_BYTES, accept: "application/json" });
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { throw new ExternalFetchError("bad_status"); }
  const results = parsed && typeof parsed === "object" && Array.isArray((parsed as { results?: unknown }).results) ? (parsed as { results: unknown[] }).results : null;
  if (!results) throw new ExternalFetchError("bad_status");
  const seen = new Set<string>();
  return results.slice(0, PER_PAGE).map(mapWork).filter((work): work is NonNullable<typeof work> => !!work && !seen.has(work.id) && !!seen.add(work.id));
}

export type IndexResult = IndexRecord & { id: string; provider: IndexProvider; index_id: string; retrieved: string };
export type IndexSearch =
  | { state: "off" | "no_terms"; detail: string; results: [] }
  | { state: "rate_limited" | "unavailable"; detail: string; label: string; results: [] }
  | { state: "ok"; detail: string; label: string; results: IndexResult[]; sentWords: string[] };

const readers = new Set(["faculty", "hod"]);
const activeMember = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL";

async function storedResults(institution: string, search: string): Promise<IndexResult[]> {
  return (await db.query<IndexResult & { record: IndexRecord }>(`SELECT r.id,r.provider,r.index_id,r.record,
      to_char(r.retrieved_at AT TIME ZONE i.timezone,'DD Mon YYYY, FMHH12:MI AM') AS retrieved
    FROM literature_index_result r JOIN institution i ON i.id=r.institution_id WHERE r.institution_id=$1 AND r.search_id=$2 ORDER BY r.position`,
  [institution, search])).rows.map(({ record, ...row }) => ({ ...record, ...row }));
}

/**
 * FC-022: the outside part of a teacher's literature search. Off unless the environment switches an index on for this
 * college. The same search by the same member within ten minutes reuses the stored answer instead of calling again.
 * The author box is applied here, to the returned records, and is never sent outside.
 */
export async function searchIndex(scope: Scope, raw: unknown, deps: IndexDeps = {}): Promise<IndexSearch> {
  const input = searchInput.parse(raw);
  const status = indexStatus(scope.institution, deps.env ?? process.env);
  if (!readers.has(scope.role) || !status.provider) return { state: "off", detail: status.detail, results: [] };
  const provider = status.provider, label = indexLabels[provider];
  const words = externalTerms(input.q);
  if (!words.length) return { state: "no_terms", detail: "Type keywords to also search the external index.", results: [] };
  const key = createHash("sha256").update(JSON.stringify([provider, words.map(w => w.toLowerCase()), input.from ?? null, input.to ?? null])).digest("hex");

  type Reserved = { reuse: string } | { limited: true } | { fresh: string };
  const reserved = await transaction(async (client): Promise<Reserved> => {
    if (!(await client.query(`${activeMember} FOR SHARE`, [scope.institution, scope.account, scope.role])).rowCount) throw new WorkflowError("This search is unavailable.");
    // One member's searches are counted one at a time, so two tabs cannot both take the last search of the hour.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`literature-index:${scope.institution}:${scope.account}`]);
    const { rows: [recent] } = await client.query<{ id: string }>(`SELECT id FROM literature_index_search WHERE institution_id=$1 AND account_id=$2 AND query_key=$3
      AND outcome='ok' AND searched_at > clock_timestamp() - make_interval(mins => $4) ORDER BY searched_at DESC LIMIT 1`, [scope.institution, scope.account, key, REUSE_MINUTES]);
    if (recent) return { reuse: recent.id };
    const { rows: [{ count }] } = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM literature_index_search
      WHERE institution_id=$1 AND account_id=$2 AND searched_at > clock_timestamp() - interval '1 hour'`, [scope.institution, scope.account]);
    if (count >= HOURLY_SEARCHES) return { limited: true };
    await client.query("DELETE FROM literature_index_search WHERE institution_id=$1 AND searched_at < clock_timestamp() - interval '1 day'", [scope.institution]);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO literature_index_search (institution_id,account_id,provider,query_key)
      VALUES ($1,$2,$3,$4) RETURNING id`, [scope.institution, scope.account, provider, key]);
    return { fresh: row.id };
  });
  const byAuthor = (results: IndexResult[]) => {
    const wanted = input.author?.toLowerCase().replace(/\s+/g, " ");
    return wanted ? results.filter(r => r.authors.map(a => `${a.given} ${a.family}`.trim().toLowerCase()).join("; ").includes(wanted)) : results;
  };
  if ("limited" in reserved) return { state: "rate_limited", label, results: [],
    detail: `You have run ${HOURLY_SEARCHES} external searches in the last hour. Try again later; the library search still works.` };
  if ("reuse" in reserved) return { state: "ok", label, detail: status.detail, sentWords: words, results: byAuthor(await storedResults(scope.institution, reserved.reuse)) };

  // The outside call runs with no transaction open.
  let works: Awaited<ReturnType<typeof queryIndex>>;
  try {
    works = await queryIndex(provider, words, { from: input.from, to: input.to }, deps.fetch ?? fetch, deps.timeoutMs);
  } catch (error) {
    await db.query("UPDATE literature_index_search SET outcome='unavailable' WHERE institution_id=$1 AND id=$2", [scope.institution, reserved.fresh]);
    if (!(error instanceof ExternalFetchError)) console.error("External index failed", { name: (error as Error)?.name ?? "unknown" });
    return { state: "unavailable", label, results: [], detail: "External index unavailable. The library results below are complete; try the external index again later." };
  }
  await transaction(async client => {
    for (const [position, work] of works.entries()) {
      await client.query(`INSERT INTO literature_index_result (institution_id,search_id,position,provider,index_id,record,retrieved_at)
        SELECT $1,$2,$3,$4,$5,$6,clock_timestamp()`, [scope.institution, reserved.fresh, position, provider, work.id, JSON.stringify(work.record)]);
    }
    await client.query("UPDATE literature_index_search SET outcome='ok' WHERE institution_id=$1 AND id=$2", [scope.institution, reserved.fresh]);
  });
  return { state: "ok", label, detail: status.detail, sentWords: words, results: byAuthor(await storedResults(scope.institution, reserved.fresh)) };
}

const saveInput = z.object({
  result: z.uuid(), department: z.uuid(), sharing: z.enum(["department", "institution"]),
  access: z.enum(["library", "author"]).optional(),
}).strict();

/**
 * FC-022: a teacher saves one record from their own recent outside search into a department library they may add to. The
 * entry keeps the index, the record id and the retrieval time. Only records the index flagged open access are saved as
 * open access; for the others the teacher says how readers can get it. The same DOI or link in a department is one entry.
 */
export async function saveIndexResult(scope: Scope, raw: unknown) {
  const input = saveInput.parse(raw);
  if (!readers.has(scope.role)) throw new WorkflowError("This publication action is unavailable in your department.");
  return transaction(async client => {
    const allowed = await client.query(`${activeMember} AND $4::uuid IN (${publicationOwnDepartments}) FOR SHARE`,
      [scope.institution, scope.account, scope.role, input.department]);
    if (!allowed.rowCount) throw new WorkflowError("This publication action is unavailable in your department.");
    const { rows: [found] } = await client.query<{ provider: IndexProvider; index_id: string; record: IndexRecord; retrieved_at: string }>(
      `SELECT r.provider,r.index_id,r.record,r.retrieved_at::text FROM literature_index_result r
       JOIN literature_index_search s ON (s.institution_id,s.id)=(r.institution_id,r.search_id)
       WHERE r.institution_id=$1 AND r.id=$2 AND s.account_id=$3 AND r.retrieved_at > clock_timestamp() - interval '1 day'`,
      [scope.institution, input.result, scope.account]);
    if (!found) throw new WorkflowError("This result is no longer available. Search again to save it.");
    const record = found.record;
    const access = record.open ? "open" : input.access ?? "library";
    const authorText = record.authors.map(a => `${a.given} ${a.family}`.trim()).join("; ").toLowerCase().slice(0, 3000);
    const { rows: [saved] } = await client.query<{ id: string }>(`INSERT INTO publication (institution_id,department_id,kind,title,authors,author_text,year,venue,
        volume,issue,pages,doi,url,access,sharing,source,added_by,index_provider,index_id,retrieved_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'index',$16,$17,$18,$19::timestamptz) ON CONFLICT DO NOTHING RETURNING id`,
    [scope.institution, input.department, record.kind, record.title, JSON.stringify(record.authors), authorText, record.year, record.venue, record.volume,
      record.issue, record.pages, record.doi, record.doi ? null : record.url, access, input.sharing, scope.account, found.provider, found.index_id, found.retrieved_at]);
    if (!saved) {
      const { rows: [existing] } = await client.query<{ id: string }>(`SELECT id FROM publication WHERE institution_id=$1 AND department_id=$2 AND removed_at IS NULL
        AND (lower(doi)=lower($3) OR (doi IS NULL AND $3::text IS NULL AND url=$4))`, [scope.institution, input.department, record.doi, record.doi ? null : record.url]);
      if (!existing) throw new WorkflowError("This publication could not be saved. Refresh and try again.");
      return { id: existing.id, created: false };
    }
    await audit(client, scope, saved.id, "publication.saved_from_index");
    return { id: saved.id, created: true };
  });
}
