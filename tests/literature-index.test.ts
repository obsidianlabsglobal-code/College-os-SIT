// covers: FC-022
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { ZodError } from "zod";
import { db } from "../lib/db";
import type { FetchLike } from "../lib/channel-transport";
import { apa, ieee, searchPublications } from "../lib/publications";
import { externalTerms, HOURLY_SEARCHES, indexStatus, mapWork, openAlexUrl, saveIndexResult, searchIndex } from "../lib/literature-index";
import { externalGet, ExternalFetchError, privateAddress, publicHttpsUrl } from "../lib/external-fetch";
import { fixtures } from "../scripts/fixtures";
import { actor, owner } from "./aura-catalog-support";
import type { Scope } from "../lib/scope";

// The external index adapter is exercised only through stub transports and the built-in fixture. The global fetch is
// replaced by one that fails the test, so nothing here can reach OpenAlex or any other host.
const realFetch = globalThis.fetch;
const local = "postgresql://nexus_app:x@127.0.0.1:55432/nexus";
const remote = "postgresql://nexus_app:x@db.example.invalid:5432/nexus";
const live = { DATABASE_URL: remote, NEXUS_LITERATURE_INDEX: "openalex", NEXUS_LITERATURE_INDEX_INSTITUTIONS: `${fixtures.otherInstitution}, ${fixtures.institution}` };
const tag = randomBytes(4).toString("hex");
type Call = { url: string; init: RequestInit };
const stub = (answer: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => { calls.push({ url, init }); return answer(url, init); };
  return { calls, fetch };
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const work = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `https://openalex.org/W77${n}${tag.replace(/\D/g, "").slice(0, 4) || "1"}`, doi: `https://doi.org/10.5555/oa.${tag}.${n}`,
  display_name: `Fictional ${tag} <i>wireless</i> study ${n}`, publication_year: 2023, type: "article",
  authorships: [{ author: { display_name: "Meera Nair" } }, { author: { display_name: "Sanjay Kulkarni" } }],
  primary_location: { source: { display_name: "Fictional Wireless Letters" }, landing_page_url: `https://letters.example.org/${n}` },
  open_access: { is_oa: n === 1, oa_url: n === 1 ? `https://repository.example.org/${n}.pdf` : null },
  biblio: { volume: "5", issue: "2", first_page: "10", last_page: "19" }, ...extra,
});
const people: Record<string, Scope> = {};

before(async () => {
  globalThis.fetch = (() => { throw new Error("Tests must never call the real network."); }) as typeof fetch;
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, role] of [["faculty", "faculty"], ["replacement", "faculty"], ["hod", "hod"], ["principal", "principal"], ["admin", "admin"], ["student", "student"]] as const) {
    people[alias] = await actor(alias, role);
  }
  await clear();
});
async function clear() {
  await owner.query("DELETE FROM literature_index_search WHERE account_id = ANY($1)", [Object.values(people).map(p => p.account)]);
}
after(async () => {
  globalThis.fetch = realFetch;
  try {
    await clear();
    await owner.query("DELETE FROM publication WHERE institution_id=$1 AND (title LIKE $2 OR doi LIKE '10.5555/fixture.%' OR url LIKE 'https://proceedings.example.org/fcecs/%')",
      [fixtures.institution, `Fictional ${tag}%`]);
  } finally { await Promise.all([owner.end(), db.end()]); }
});

test("the external index is off by default and chosen only from the environment", () => {
  assert.deepEqual(indexStatus(fixtures.institution, { DATABASE_URL: local }),
    { state: "not_configured", provider: null, label: null, detail: "The external index is not switched on. Only the college library is searched." });
  assert.equal(indexStatus(fixtures.institution, { DATABASE_URL: local, NEXUS_LITERATURE_INDEX: "fixture" }).state, "test");
  assert.equal(indexStatus(fixtures.institution, { DATABASE_URL: remote, NEXUS_LITERATURE_INDEX: "fixture", NEXUS_FICTIONAL_PILOT: "true" }).state, "test");
  assert.equal(indexStatus(fixtures.institution, { DATABASE_URL: remote, NEXUS_LITERATURE_INDEX: "fixture" }).state, "not_configured", "the fixture never runs on a real deployment");
  assert.equal(indexStatus(fixtures.institution, live).state, "live");
  assert.equal(indexStatus(fixtures.institution, { ...live, NEXUS_LITERATURE_INDEX_INSTITUTIONS: fixtures.otherInstitution }).state, "not_configured", "approved per college");
  assert.equal(indexStatus(fixtures.institution, { ...live, NEXUS_LITERATURE_INDEX_INSTITUTIONS: "" }).state, "not_configured");
  assert.equal(indexStatus(fixtures.institution, { DATABASE_URL: local, NEXUS_LITERATURE_INDEX: "scopus" }).state, "not_configured");
  assert.equal(indexStatus(fixtures.institution).state, "not_configured", "this test environment has no index switched on");
});

test("only the search words leave the college, and OpenAlex records map to citable entries with provenance", () => {
  assert.deepEqual(externalTerms("riya@college.example wireless +91 98765 43210 https://x.example.org @riya sensing www.a.org 9876543210 grid!"),
    ["wireless", "sensing", "grid"]);
  assert.deepEqual(externalTerms("bridges 2020 2023"), ["bridges", "2020", "2023"], "years stay");
  assert.deepEqual(externalTerms("a b c d e f g h"), [], "single letters are dropped");
  assert.deepEqual(externalTerms("one two three four five six seven"), ["one", "two", "three", "four", "five", "six"]);
  const url = new URL(openAlexUrl(["wireless", "sensing"], 2020, 2023));
  assert.equal(`${url.origin}${url.pathname}`, "https://api.openalex.org/works");
  assert.deepEqual([...url.searchParams.keys()].sort(), ["filter", "per-page", "search", "select"]);
  assert.equal(url.searchParams.get("search"), "wireless sensing");
  assert.equal(url.searchParams.get("filter"), "publication_year:2020-2023");
  assert.equal(new URL(openAlexUrl(["x1"], 2020)).searchParams.get("filter"), "publication_year:>2019");
  assert.equal(new URL(openAlexUrl(["x1"], undefined, 2020)).searchParams.get("filter"), "publication_year:<2021");
  assert.equal(new URL(openAlexUrl(["x1"])).searchParams.get("filter"), null);

  const mapped = mapWork(work(1));
  assert.ok(mapped);
  assert.equal(mapped.record.title, `Fictional ${tag} wireless study 1`, "markup in titles is removed");
  assert.deepEqual(mapped.record.authors, [{ family: "Nair", given: "Meera" }, { family: "Kulkarni", given: "Sanjay" }]);
  assert.equal(mapped.record.pages, "10–19");
  assert.equal(mapped.record.doi, `10.5555/oa.${tag}.1`);
  assert.equal(mapped.record.url, null);
  assert.equal(mapped.record.open, true);
  assert.equal(ieee(mapped.record), `M. Nair and S. Kulkarni, “Fictional ${tag} wireless study 1,” Fictional Wireless Letters, vol. 5, no. 2, pp. 10–19, 2023, doi: 10.5555/oa.${tag}.1.`);
  assert.equal(apa(mapped.record), `Nair, M., & Kulkarni, S. (2023). Fictional ${tag} wireless study 1. Fictional Wireless Letters, 5(2), 10–19. https://doi.org/10.5555/oa.${tag}.1`);
  const conference = mapWork(work(2, { doi: null, type_crossref: "proceedings-article", primary_location: { source: null, landing_page_url: "http://insecure.example.org/2" } }))!;
  assert.equal(conference.record.kind, "conference");
  assert.equal(conference.record.venue, "Venue not stated");
  assert.equal(conference.record.url, conference.record.indexUrl, "a non-https landing page falls back to the OpenAlex record");
  assert.equal(conference.record.open, false);
  for (const bad of [{ id: "https://evil.example.org/W1" }, { authorships: [] }, { publication_year: 1700 }, { display_name: " " }]) assert.equal(mapWork(work(3, bad)), null);
  assert.equal(mapWork(work(4, { doi: "https://doi.org/not-a-doi" }))!.record.doi, null);
});

test("outside requests refuse private hosts, redirects, oversized and failed answers", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
    assert.equal(privateAddress(address), true, address);
  }
  for (const address of ["93.184.216.34", "2606:2800:220:1::1", "::ffff:93.184.216.34"]) assert.equal(privateAddress(address), false, address);
  for (const bad of ["http://feeds.example.org/a", "https://localhost/a", "https://10.0.0.1/a", "https://user:pw@feeds.example.org/", "https://feeds.example.org:8443/",
    "https://intranet/a", "https://db.internal/a", "file:///etc/passwd"]) assert.equal(publicHttpsUrl(bad), null, bad);
  const options = { timeoutMs: 1000, maxBytes: 100, accept: "application/json" };
  const failing = async (answer: () => Response | Promise<Response>, category: string, extra = {}) =>
    assert.rejects(externalGet("https://api.example.org/x", { ...options, fetch: async () => answer(), ...extra }),
      (error: unknown) => error instanceof ExternalFetchError && error.category === category);
  await failing(() => new Response("x".repeat(101)), "too_large");
  await failing(() => new Response("{}", { headers: { "content-length": "5000" } }), "too_large");
  await failing(() => new Response(null, { status: 302, headers: { location: "https://api.example.org/y" } }), "network", {});
  await failing(() => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }), "blocked_address", { maxRedirects: 2 });
  await failing(() => new Response("no", { status: 500 }), "bad_status");
  await failing(() => new Response("slow", { status: 429 }), "rate_limited");
  await failing(() => { throw new TypeError("fetch failed"); }, "network");
  await failing(() => "x" as unknown as Response, "network");
  await assert.rejects(externalGet("https://feeds.example.org/x", { ...options, fetch: async () => new Response("ok"), lookup: async () => ["10.0.0.7"] }),
    (error: unknown) => error instanceof ExternalFetchError && error.category === "blocked_address", "DNS answers pointing inside are refused");
  assert.equal(await externalGet("https://feeds.example.org/x", { ...options, fetch: async () => new Response("ok"), lookup: async () => ["93.184.216.34"] }), "ok");
});

test("a teacher's search also shows OpenAlex results with provenance; nothing but the words is sent; reuse, limits and failures", async () => {
  const { faculty, hod, student, principal, admin, replacement } = people;
  const { calls, fetch } = stub(() => json({ meta: { count: 3 }, results: [work(1), work(2, { doi: null }), work(3, { authorships: [] })] }));
  const query = { q: `riya@nexus.example.invalid ${tag} Wireless`, author: "Riya Rao", from: "2020" };

  // Off by default: no call, no row.
  assert.deepEqual(await searchIndex(faculty, query, { env: { DATABASE_URL: local }, fetch }),
    { state: "off", detail: "The external index is not switched on. Only the college library is searched.", results: [] });
  for (const who of [student, principal, admin]) assert.equal((await searchIndex(who, query, { env: live, fetch })).state, "off", who.role);
  assert.equal((await searchIndex(faculty, { q: "riya@nexus.example.invalid" }, { env: live, fetch })).state, "no_terms");
  assert.equal(calls.length, 0);
  assert.equal((await owner.query("SELECT 1 FROM literature_index_search WHERE account_id=$1", [faculty.account])).rowCount, 0);
  await assert.rejects(() => searchIndex(faculty, { from: 2024, to: 2020, q: "x1" }, { env: live, fetch }), ZodError);
  // Another college: a teacher created here, a member of this college only. The shared demo faculty account is not used,
  // because a test running in parallel can give it a short-lived membership at the other college.
  const stranger = `lit-${tag}-${randomBytes(4).toString("hex")}`;
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [stranger, `Fictional teacher ${tag}`, `${stranger}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'faculty')", [fixtures.institution, stranger]);
  // A plain word: the random tag can be six or more digits in a row, which the phone-number filter drops, and a search
  // with no words returns "no_terms" before the membership check runs.
  await assert.rejects(() => searchIndex({ account: stranger, role: "faculty", institution: fixtures.otherInstitution }, { q: "Wireless" }, { env: live, fetch }),
    /unavailable/, "another college");

  // The author box is applied here and is not sent; neither is the email typed into the keywords.
  const filtered = await searchIndex(faculty, query, { env: live, fetch });
  assert.equal(filtered.state, "ok");
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  const sent = new URL(url);
  assert.equal(sent.searchParams.get("search"), `${tag} Wireless`);
  assert.equal(sent.searchParams.get("filter"), "publication_year:>2019");
  assert.ok(!/riya|nexus|rao/i.test(decodeURIComponent(url)), "no name, email or college in the request");
  assert.deepEqual(init.headers, { Accept: "application/json" });
  assert.equal(init.method, "GET");
  assert.equal(init.redirect, "manual");
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(filtered.results, [], "no OpenAlex author matches the author box, so nothing is shown");

  // The same words again within ten minutes reuse the stored answer; the author filter is local.
  const shown = await searchIndex(faculty, { ...query, author: "meera" }, { env: live, fetch });
  assert.equal(calls.length, 1, "reused, not called again");
  assert.equal(shown.state, "ok");
  if (shown.state !== "ok") return;
  assert.deepEqual(shown.results.map(r => [r.index_id, r.provider, r.open]), [[mapWork(work(1))!.id, "openalex", true], [mapWork(work(2))!.id, "openalex", false]]);
  assert.match(shown.results[0].retrieved, /^\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} [AP]M$/);
  assert.equal(shown.results[1].doi, null);
  assert.equal(shown.results[1].url, "https://letters.example.org/2");
  assert.equal(shown.results[0].oaUrl, "https://repository.example.org/1.pdf");
  // Another member's identical search is their own call.
  await searchIndex(hod, query, { env: live, fetch });
  assert.equal(calls.length, 2);

  // Failures: the search row says unavailable and the library search still answers.
  const failures: [string, FetchLike][] = [
    ["500", async () => new Response("down", { status: 500 })],
    ["not JSON", async () => new Response("<html>")],
    ["no results array", async () => json({ meta: {} })],
    ["redirect", async () => new Response(null, { status: 301, headers: { location: "https://api.openalex.org/other" } })],
    ["network", async () => { throw new TypeError("fetch failed"); }],
    ["timeout", (_url, init) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))],
    ["too large", async () => new Response("x".repeat(1_000_001))],
  ];
  for (const [name, broken] of failures) {
    const answer = await searchIndex(replacement, { q: `${tag} failure ${name.replace(/\W/g, "")}` }, { env: live, fetch: broken, timeoutMs: 50 });
    assert.equal(answer.state, "unavailable", name);
    assert.match(answer.detail, /^External index unavailable\./);
  }
  assert.deepEqual((await owner.query("SELECT DISTINCT outcome FROM literature_index_search WHERE account_id=$1", [replacement.account])).rows, [{ outcome: "unavailable" }]);
  assert.ok(Array.isArray(await searchPublications(replacement, { q: tag })), "the library search is unaffected");

  // Rate limit per member: the hour's searches are counted, failed ones included; another member is unaffected.
  await owner.query(`INSERT INTO literature_index_search (institution_id,account_id,provider,query_key,outcome)
    SELECT $1,$2,'openalex',md5(g::text)||md5(g::text),'ok' FROM generate_series(1,$3) g`, [fixtures.institution, replacement.account, HOURLY_SEARCHES - failures.length]);
  const limited = await searchIndex(replacement, { q: `${tag} limited` }, { env: live, fetch });
  assert.equal(limited.state, "rate_limited");
  assert.equal(calls.length, 2, "no call once the limit is reached");
  await owner.query("UPDATE literature_index_search SET searched_at=searched_at-interval '61 minutes' WHERE account_id=$1", [replacement.account]);
  assert.equal((await searchIndex(replacement, { q: `${tag} limited` }, { env: live, fetch })).state, "ok", "the limit is per hour");
  // Two tabs at the last search of the hour: only one call.
  await owner.query(`INSERT INTO literature_index_search (institution_id,account_id,provider,query_key,outcome)
    SELECT $1,$2,'openalex',md5(g::text)||md5(g::text),'ok' FROM generate_series(1,$3) g`, [fixtures.institution, replacement.account, HOURLY_SEARCHES - 2]);
  const before = calls.length;
  const raced = await Promise.all([searchIndex(replacement, { q: `${tag} race one` }, { env: live, fetch }), searchIndex(replacement, { q: `${tag} race two` }, { env: live, fetch })]);
  assert.deepEqual(raced.map(r => r.state).sort(), ["ok", "rate_limited"]);
  assert.equal(calls.length, before + 1);
});

test("a teacher saves an external record into the library with its provenance; denials, expiry and duplicates", async () => {
  const { faculty, hod, student, principal, replacement } = people;
  const { fetch } = stub(() => json({ results: [work(1), work(2, { doi: null })] }));
  const found = await searchIndex(faculty, { q: `${tag} saving` }, { env: live, fetch });
  assert.equal(found.state, "ok");
  if (found.state !== "ok") return;
  const [open, closed] = found.results;
  const base = { result: open.id, department: fixtures.department, sharing: "department" };

  for (const who of [student, principal]) await assert.rejects(() => saveIndexResult(who, base), /unavailable/, who.role);
  await assert.rejects(() => saveIndexResult({ ...faculty, institution: fixtures.otherInstitution }, base), /unavailable/);
  await assert.rejects(() => saveIndexResult(faculty, { ...base, department: fixtures.otherDepartment }), /unavailable/, "only a department the teacher adds to");
  await assert.rejects(() => saveIndexResult(hod, base), /no longer available/, "a result belongs to the member who searched");
  await assert.rejects(() => saveIndexResult(replacement, base), /unavailable/, "a teacher with no current course adds to no department");
  await assert.rejects(() => saveIndexResult(faculty, { ...base, access: "open" }), ZodError, "open access comes only from the index's flag");
  await assert.rejects(() => saveIndexResult(faculty, { ...base, source: "publisher" }), ZodError);

  const saved = await saveIndexResult(faculty, base);
  assert.equal(saved.created, true);
  const { rows: [row] } = await owner.query(`SELECT p.source,p.access,p.doi,p.url,p.index_provider,p.index_id,p.retrieved_at=r.retrieved_at AS same_time,p.added_by
    FROM publication p, literature_index_result r WHERE p.institution_id=$1 AND p.id=$2 AND r.institution_id=$1 AND r.id=$3`, [fixtures.institution, saved.id, open.id]);
  assert.deepEqual(row, { source: "index", access: "open", doi: `10.5555/oa.${tag}.1`, url: null, index_provider: "openalex", index_id: open.index_id, same_time: true, added_by: faculty.account });
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='publication.saved_from_index'", [fixtures.institution, saved.id])).rowCount, 1);
  assert.deepEqual(await saveIndexResult(faculty, base), { id: saved.id, created: false }, "the same DOI in a department is one entry");

  const other = await saveIndexResult(faculty, { result: closed.id, department: fixtures.department, sharing: "institution", access: "author" });
  const { rows: [second] } = await owner.query("SELECT access,url,doi FROM publication WHERE institution_id=$1 AND id=$2", [fixtures.institution, other.id]);
  assert.deepEqual(second, { access: "author", url: "https://letters.example.org/2", doi: null }, "not marked open access without the index's flag");

  // The library shows the provenance; a teacher outside the department sees the institution-shared one.
  const entry = (await searchPublications(faculty, { q: tag })).find(p => p.id === saved.id)!;
  assert.ok(entry);
  assert.equal(entry.index_provider, "openalex");
  assert.equal(entry.index_id, open.index_id);
  assert.equal(entry.retrieved_on, open.retrieved);
  assert.ok((await searchPublications(replacement, { q: tag })).some(p => p.id === other.id));

  // A result older than a day can no longer be saved; search again.
  await owner.query("UPDATE literature_index_result SET retrieved_at=retrieved_at-interval '2 days' WHERE institution_id=$1 AND id=$2", [fixtures.institution, closed.id]);
  await assert.rejects(() => saveIndexResult(faculty, { result: closed.id, department: fixtures.department, sharing: "department" }), /no longer available/);
  // The record cannot claim index provenance by hand.
  await assert.rejects(owner.query(`INSERT INTO publication (institution_id,department_id,kind,title,authors,author_text,year,venue,url,access,sharing,source,added_by)
    VALUES ($1,$2,'article','Fictional ${tag} forged','[{"family":"X","given":""}]','x',2020,'V','https://x.example.org/1','open','department','index',$3)`,
  [fixtures.institution, fixtures.department, faculty.account]), (error: { code?: string }) => error.code === "23514");

  // Ended membership closes saving at once.
  await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [fixtures.institution, faculty.account]);
  try {
    await assert.rejects(() => saveIndexResult(faculty, { ...base, result: closed.id }), /unavailable/);
    await assert.rejects(() => searchIndex(faculty, { q: `${tag} ended` }, { env: live, fetch }), /unavailable/);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [fixtures.institution, faculty.account]);
  }
});

test("the fixture index answers from fictional records, never the network, and only on a local or fictional database", async () => {
  const { faculty } = people;
  const env = { DATABASE_URL: local, NEXUS_LITERATURE_INDEX: "fixture" };
  const never: FetchLike = async () => { throw new Error("the fixture must not use the given transport"); };
  const answer = await searchIndex(faculty, { q: "campus" }, { env, fetch: never });
  assert.equal(answer.state, "ok");
  if (answer.state !== "ok") return;
  assert.deepEqual(answer.results.map(r => [r.title, r.provider, r.open]), [
    ["Fictional study of campus noise and attention", "fixture", true], ["Fictional sensor networks for campus buildings", "fixture", false]]);
  assert.equal(answer.results[1].kind, "conference");
  assert.equal(answer.results[1].pages, "5");
  assert.equal((await searchIndex(faculty, { q: "campus" }, { env: { ...env, DATABASE_URL: remote }, fetch: never })).state, "off");
  const saved = await saveIndexResult(faculty, { result: answer.results[0].id, department: fixtures.department, sharing: "department" });
  assert.equal((await owner.query("SELECT index_provider FROM publication WHERE institution_id=$1 AND id=$2", [fixtures.institution, saved.id])).rows[0].index_provider, "fixture");
});
