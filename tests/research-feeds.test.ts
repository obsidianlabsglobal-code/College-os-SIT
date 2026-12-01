// covers: FC-021
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import type { FetchLike } from "../lib/channel-transport";
import { researchCalls } from "../lib/research-calls";
import { changeFeed, decideSuggestion, feedDepartments, feedStatus, feedSuggestions, fetchResearchFeeds, MAX_FEED_BYTES, MAX_FEEDS_PER_DEPARTMENT,
  parseFeed, researchFeeds } from "../lib/research-feeds";
import { fixtures as f, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// Outside feeds are read only through stub transports and the built-in fixture; the global fetch fails the test and DNS
// is a stub, so nothing here reaches the network. The worker step runs as the least-privilege nexus_worker role.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const realFetch = globalThis.fetch;
const as = new Map<string, Scope>();
const tag = randomUUID().slice(0, 8);
const local = "postgresql://nexus_app:x@127.0.0.1:55432/nexus";
const remote = "postgresql://nexus_app:x@db.example.invalid:5432/nexus";
const live = { DATABASE_URL: remote, NEXUS_RESEARCH_FEEDS: "http", NEXUS_RESEARCH_FEEDS_INSTITUTIONS: f.institution };
const publicDns = async () => ["93.184.216.34"];
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const rejects = (run: () => Promise<unknown>, pattern?: RegExp, message?: string) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || e instanceof ZodError) && (!pattern || pattern.test((e as Error).message)), message);
let parked: { institution_id: string; id: string; next_fetch_at: Date }[] = [];

const rss = (items: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Fictional</title>${items}</channel></rss>`;
const item = (title: string, link: string, extra = "") => `<item><title>${title}</title><link>${link}</link>${extra}</item>`;
const stub = (answer: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const calls: string[] = [];
  const fetch: FetchLike = async (url, init) => { calls.push(url); return answer(url, init); };
  return { calls, fetch };
};
const due = (ids: string[]) => owner.query("UPDATE research_feed SET next_fetch_at=clock_timestamp()-interval '1 second' WHERE id=ANY($1)", [ids]);
const feedRow = async (id: string) => (await owner.query(`SELECT last_outcome,last_item_count,lease_token,
    extract(epoch FROM next_fetch_at-clock_timestamp())::int AS wait FROM research_feed WHERE id=$1`, [id])).rows[0];
const itemsOf = async (feed: string) => (await owner.query("SELECT link,title,summary,published_on::text,state FROM research_feed_item WHERE feed_id=$1 ORDER BY link", [feed])).rows;

before(async () => {
  globalThis.fetch = (() => { throw new Error("Tests must never call the real network."); }) as typeof fetch;
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
  // Feeds other tests or browser runs left behind are parked so this test's worker runs claim only its own feeds.
  parked = (await owner.query("UPDATE research_feed SET next_fetch_at=next_fetch_at+interval '100 years' WHERE removed_at IS NULL RETURNING institution_id,id,next_fetch_at-interval '100 years' AS next_fetch_at")).rows;
});

after(async () => {
  globalThis.fetch = realFetch;
  try {
    const feeds = (await owner.query("SELECT id FROM research_feed WHERE label LIKE $1", [`% ${tag}`])).rows.map(r => r.id);
    const calls = (await owner.query("SELECT call_id FROM research_feed_item WHERE feed_id=ANY($1) AND call_id IS NOT NULL", [feeds])).rows.map(r => r.call_id);
    await owner.query("DELETE FROM research_feed_item WHERE feed_id=ANY($1)", [feeds]);
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [calls]);
    await owner.query("DELETE FROM research_call WHERE id=ANY($1)", [calls]);
    await owner.query("DELETE FROM research_feed WHERE id=ANY($1)", [feeds]);
    for (const row of parked) await owner.query("UPDATE research_feed SET next_fetch_at=$3 WHERE institution_id=$1 AND id=$2", [row.institution_id, row.id, row.next_fetch_at]);
  } finally {
    await Promise.all([db.end(), owner.end(), worker.end()]);
  }
});

test("outside feeds are off by default and chosen only from the environment", () => {
  assert.deepEqual(feedStatus(f.institution, { DATABASE_URL: local }),
    { state: "not_configured", provider: null, detail: "Outside feeds are not switched on, so NEXUS does not read these addresses yet." });
  assert.equal(feedStatus(f.institution, { DATABASE_URL: local, NEXUS_RESEARCH_FEEDS: "fixture" }).state, "test");
  assert.equal(feedStatus(f.institution, { DATABASE_URL: remote, NEXUS_RESEARCH_FEEDS: "fixture" }).state, "not_configured");
  assert.equal(feedStatus(f.institution, { DATABASE_URL: remote, NEXUS_RESEARCH_FEEDS: "fixture", NEXUS_FICTIONAL_PILOT: "true" }).state, "test");
  assert.equal(feedStatus(f.institution, live).state, "live");
  assert.equal(feedStatus(f.otherInstitution, live).state, "not_configured", "approved per college");
  assert.equal(feedStatus(f.institution, { ...live, NEXUS_RESEARCH_FEEDS: "ftp" }).state, "not_configured");
  assert.equal(feedStatus(f.institution).state, "not_configured", "this test environment reads no feed");
});

test("feeds are parsed without expanding entities; links are checked and de-duplicated", () => {
  const base = "https://calls.example.org/feed.xml";
  const parsed = parseFeed(rss([
    item("Seed grant &amp; travel &#8212; 2027", "https://calls.example.org/a#apply", "<description><![CDATA[<p>Up to <b>two</b> years &amp; more.</p>]]></description><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>"),
    item("Relative link", "/b", "<description>Teachers &lt;em&gt;only&lt;/em&gt;.</description>"),
    item("Same link again", "https://calls.example.org/a"),
    item("Script link", "javascript:alert(1)"),
    item("No link", ""),
    item("", "https://calls.example.org/untitled"),
    `<item><title>By guid</title><guid isPermaLink="true">https://calls.example.org/g</guid></item>`,
    item("x".repeat(300), "https://calls.example.org/long", `<description>${"y".repeat(2000)}</description>`),
  ].join("")), base);
  assert.deepEqual(parsed?.slice(0, 3), [
    { link: "https://calls.example.org/a", title: "Seed grant & travel — 2027", summary: "Up to two years & more.", published: "2026-12-01" },
    { link: "https://calls.example.org/b", title: "Relative link", summary: "Teachers only .", published: null },
    { link: "https://calls.example.org/g", title: "By guid", summary: null, published: null },
  ]);
  assert.equal(parsed!.length, 4);
  assert.equal(parsed![3].title.length, 160);
  assert.ok(parsed![3].title.endsWith("…"));
  assert.equal(parsed![3].summary!.length, 1200);

  const atom = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><title type="html">Fictional &lt;b&gt;fellowship&lt;/b&gt;</title>
    <link rel="self" href="https://calls.example.org/self"/><link rel="alternate" href="https://calls.example.org/fellowship"/>
    <summary>Apply by March.</summary><updated>2026-11-20T08:00:00Z</updated></entry></feed>`, base);
  assert.deepEqual(atom, [{ link: "https://calls.example.org/fellowship", title: "Fictional fellowship", summary: "Apply by March.", published: "2026-11-20" }]);

  // A DOCTYPE or entity declaration is refused whole: no entity is ever expanded.
  const laughs = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]><rss><channel>${item("&lol2;", "https://calls.example.org/x")}</channel></rss>`;
  assert.equal(parseFeed(laughs, base), null);
  assert.equal(parseFeed(`<?xml version="1.0"?><!DOCTYPE rss SYSTEM "file:///etc/passwd"><rss></rss>`, base), null);
  assert.equal(parseFeed("<html><body>Not a feed</body></html>", base), null);
  assert.deepEqual(parseFeed(rss(item("Unknown &custom; entity", "https://calls.example.org/u")), base)![0].title, "Unknown &custom; entity", "left as written");
  assert.equal(parseFeed(rss(Array.from({ length: 45 }, (_, n) => item(`Item ${n}`, `https://calls.example.org/${n}`)).join("")), base)!.length, 30);
});

test("the office and department heads manage feeds; others are refused", async () => {
  const hod = as.get("hod")!, admin = as.get("admin")!;
  const add = { operation: "add", department: f.department, label: `Fictional board ${tag}`, url: `https://calls.example.org/${tag}/rss` };
  assert.deepEqual((await feedDepartments(hod)).map(d => d.id), [f.department]);
  assert.ok((await feedDepartments(admin)).some(d => d.id === f.otherDepartment), "the office manages every department");
  for (const alias of ["faculty", "student", "principal", "tenant", "outsider"]) {
    await rejects(() => changeFeed(as.get(alias)!, add), /unavailable/);
    assert.deepEqual(await researchFeeds(as.get(alias)!), []);
  }
  await rejects(() => changeFeed(hod, { ...add, department: f.otherDepartment }), /unavailable/, "a head only for their own department");
  for (const url of ["http://calls.example.org/rss", "https://localhost/rss", "https://10.0.0.1/rss", "https://user:pw@calls.example.org/rss", "ftp://calls.example.org", "not a url"]) {
    await rejects(() => changeFeed(hod, { ...add, url }), /https/);
  }
  await rejects(() => changeFeed(hod, { ...add, extra: 1 }));
  const first = await changeFeed(hod, add);
  await rejects(() => changeFeed(admin, add), /already has this feed/);
  const office = await changeFeed(admin, { ...add, department: f.otherDepartment, label: `Fictional office feed ${tag}` });
  const extra: string[] = [];
  const existing = (await researchFeeds(hod)).filter(x => x.department).length;
  for (let n = existing; n < MAX_FEEDS_PER_DEPARTMENT; n++) extra.push(await changeFeed(hod, { ...add, label: `Fictional extra ${n} ${tag}`, url: `https://calls.example.org/${tag}/${n}` }));
  await rejects(() => changeFeed(hod, { ...add, label: `Fictional too many ${tag}`, url: `https://calls.example.org/${tag}/more` }), /at most/);

  const seen = await researchFeeds(hod);
  assert.ok(seen.some(x => x.id === first) && !seen.some(x => x.id === office), "a head sees their department's feeds only");
  assert.ok((await researchFeeds(admin)).some(x => x.id === office));
  const row = seen.find(x => x.id === first)!;
  assert.deepEqual([row.label, row.url, row.added_by, row.last_read, row.waiting], [`Fictional board ${tag}`, add.url, "Dev Iyer", null, 0]);

  await rejects(() => changeFeed(hod, { operation: "remove", feed: office }), /unavailable/);
  await rejects(() => changeFeed(as.get("faculty")!, { operation: "remove", feed: first }), /unavailable/);
  for (const id of extra) await changeFeed(admin, { operation: "remove", feed: id });
  await rejects(() => changeFeed(admin, { operation: "remove", feed: extra[0] }), /unavailable/, "removed once");
  const events = (await owner.query("SELECT action FROM audit_event WHERE entity_id=ANY($1) ORDER BY id", [[first, office, extra[0]]])).rows.map(r => r.action);
  assert.deepEqual(events, ["research_feed.added", "research_feed.added", "research_feed.added", "research_feed.removed"]);
  // Configuring a feed reads nothing: it stays unread while feeds are switched off.
  assert.deepEqual(await fetchResearchFeeds({ pool: worker, env: { DATABASE_URL: local }, fetch: stub(() => new Response("")).fetch }), { fetched: 0, failed: 0, items: 0 });
  await changeFeed(admin, { operation: "remove", feed: office });
});

test("the worker step reads due feeds only when switched on: timeout, size cap, safe parsing, de-duplication, fenced leases", async () => {
  const hod = as.get("hod")!;
  const [main] = (await researchFeeds(hod)).filter(x => x.label === `Fictional board ${tag}`).map(x => x.id);
  const second = await changeFeed(hod, { operation: "add", department: f.department, label: `Fictional second ${tag}`, url: `https://calls.example.org/${tag}/second` });
  await owner.query("UPDATE research_feed SET next_fetch_at=next_fetch_at+interval '100 years' WHERE label LIKE $1 AND id NOT IN ($2,$3)", [`% ${tag}`, main, second]);
  await due([main]);
  await due([second]);  // the first feed is due slightly earlier, so it is read first
  const first = rss([item(`Fictional seed grant ${tag}`, `https://calls.example.org/${tag}/seed`, "<description>Two years of support.</description>"),
    item(`Fictional travel grant ${tag}`, `https://calls.example.org/${tag}/travel`)].join(""));

  // Off: no claim, no call, the feed stays due.
  const off = stub(() => new Response(first));
  for (const env of [{ DATABASE_URL: local }, { ...live, NEXUS_RESEARCH_FEEDS_INSTITUTIONS: f.otherInstitution }, { DATABASE_URL: remote, NEXUS_RESEARCH_FEEDS: "fixture" }]) {
    assert.deepEqual(await fetchResearchFeeds({ pool: worker, env, fetch: off.fetch, lookup: publicDns }), { fetched: 0, failed: 0, items: 0 });
  }
  assert.equal(off.calls.length, 0);
  assert.ok((await feedRow(main)).wait <= 0, "still due");

  // On: both feeds read; the second repeats one link, which is kept once for the department.
  const on = stub(url => new Response(url.endsWith("/second")
    ? rss(item(`Fictional seed grant (repeat) ${tag}`, `https://calls.example.org/${tag}/seed#top`) + item(`Fictional fellowship ${tag}`, `https://calls.example.org/${tag}/fellow`))
    : first));
  assert.deepEqual(await fetchResearchFeeds({ pool: worker, env: live, fetch: on.fetch, lookup: publicDns }), { fetched: 2, failed: 0, items: 3 });
  assert.deepEqual(on.calls.sort(), [`https://calls.example.org/${tag}/rss`, `https://calls.example.org/${tag}/second`]);
  assert.deepEqual((await itemsOf(main)).map(r => [r.link, r.state]), [[`https://calls.example.org/${tag}/seed`, "suggested"], [`https://calls.example.org/${tag}/travel`, "suggested"]]);
  assert.deepEqual((await itemsOf(second)).map(r => r.link), [`https://calls.example.org/${tag}/fellow`]);
  const read = await feedRow(main);
  assert.deepEqual([read.last_outcome, read.last_item_count, read.lease_token], ["fetched", 2, null]);
  assert.ok(read.wait > 6 * 3600 - 60 && read.wait <= 6 * 3600, "next read in about six hours");
  assert.deepEqual(await fetchResearchFeeds({ pool: worker, env: live, fetch: on.fetch, lookup: publicDns }), { fetched: 0, failed: 0, items: 0 }, "nothing due again");

  // Read again: nothing new, nothing duplicated.
  await due([main]);
  assert.deepEqual(await fetchResearchFeeds({ pool: worker, env: live, fetch: on.fetch, lookup: publicDns }), { fetched: 1, failed: 0, items: 0 });
  assert.equal((await itemsOf(main)).length, 2);

  // Failures are recorded as plain categories and retried within the hour; no item is stored.
  const failures: [string, FetchLike, string, typeof publicDns?][] = [
    ["timeout", (_url, init) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))), "timeout"],
    ["entities", async () => new Response(`<!DOCTYPE rss [<!ENTITY x "y">]>${rss(item("&x;", `https://calls.example.org/${tag}/bad`))}`), "invalid_feed"],
    ["not a feed", async () => new Response("<html></html>"), "invalid_feed"],
    ["too large", async () => new Response("x".repeat(MAX_FEED_BYTES + 1)), "too_large"],
    ["server error", async () => new Response("down", { status: 503 }), "bad_status"],
    ["private address", async () => new Response(first), "blocked_address", async () => ["192.168.0.10"]],
    ["redirect inside", async () => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/feed" } }), "blocked_address"],
  ];
  for (const [name, broken, outcome, lookup] of failures) {
    await due([main]);
    const run = await fetchResearchFeeds({ pool: worker, env: live, fetch: broken, lookup: lookup ?? publicDns, timeoutMs: 200 });
    assert.deepEqual(run, { fetched: 0, failed: 1, items: 0 }, name);
    const row = await feedRow(main);
    assert.equal(row.last_outcome, outcome, name);
    assert.ok(row.wait <= 3600 && row.lease_token === null, name);
  }
  // A redirect to another public https address is followed.
  await due([main]);
  const moved = stub(url => url.endsWith("/rss") ? new Response(null, { status: 301, headers: { location: `https://feeds.example.org/${tag}/moved` } }) : new Response(first));
  assert.equal((await fetchResearchFeeds({ pool: worker, env: live, fetch: moved.fetch, lookup: publicDns })).fetched, 1);
  assert.deepEqual(moved.calls, [`https://calls.example.org/${tag}/rss`, `https://feeds.example.org/${tag}/moved`]);

  // A worker that lost its lease cannot write: items and outcome are fenced by the lease token.
  await due([main]);
  const late = stub(async () => {
    await owner.query("UPDATE research_feed SET lease_token=gen_random_uuid() WHERE id=$1", [main]);
    return new Response(rss(item(`Fictional fenced ${tag}`, `https://calls.example.org/${tag}/fenced`)));
  });
  await fetchResearchFeeds({ pool: worker, env: live, fetch: late.fetch, lookup: publicDns });
  assert.ok(!(await itemsOf(main)).some(r => r.link.endsWith("/fenced")));
  await owner.query("UPDATE research_feed SET lease_token=NULL,lease_until=NULL WHERE id=$1", [main]);

  // The worker role cannot change a feed's address or write the audit log or decide a suggestion.
  for (const sql of [`UPDATE research_feed SET url='https://evil.example.org/' WHERE id='${main}'`, "INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES (gen_random_uuid(),'x',gen_random_uuid(),'x')",
    `UPDATE research_feed_item SET state='shared' WHERE feed_id='${second}'`]) {
    await assert.rejects(worker.query(sql), (error: { code?: string }) => error.code === "42501", sql);
  }
  await owner.query("UPDATE research_feed SET next_fetch_at=next_fetch_at+interval '100 years' WHERE id=$1", [second]);
});

test("the fixture feed answers on a local database without reading the address", async () => {
  const hod = as.get("hod")!;
  const feed = await changeFeed(hod, { operation: "add", department: f.department, label: `Fictional fixture feed ${tag}`, url: `https://calls.example.org/${tag}/fixture` });
  const never: FetchLike = async () => { throw new Error("the fixture must not use the given transport"); };
  assert.deepEqual(await fetchResearchFeeds({ pool: worker, env: { DATABASE_URL: local, NEXUS_RESEARCH_FEEDS: "fixture" }, fetch: never,
    lookup: async () => { throw new Error("no DNS for the fixture"); } }), { fetched: 1, failed: 0, items: 2 });
  const rows = await itemsOf(feed);
  assert.equal(rows.length, 2, "the repeated listing is kept once");
  assert.ok(rows.every(r => r.link.startsWith("https://opportunities.example.org/")));
  assert.ok(rows.some(r => r.summary === "Up to two years of fictional support." && r.published_on === "2026-11-30"));
  await owner.query("UPDATE research_feed SET next_fetch_at=next_fetch_at+interval '100 years' WHERE id=$1", [feed]);
});

test("only the department head sees suggestions, and shares one with teachers through the existing opportunity path", async () => {
  const hod = as.get("hod")!, faculty = as.get("faculty")!, admin = as.get("admin")!;
  const suggested = (await feedSuggestions(hod)).filter(s => s.title.includes(tag));
  assert.deepEqual(suggested.map(s => s.title).sort(), [`Fictional fellowship ${tag}`, `Fictional seed grant ${tag}`, `Fictional travel grant ${tag}`]);
  for (const alias of ["faculty", "admin", "principal", "student", "tenant"]) assert.deepEqual(await feedSuggestions(as.get(alias)!), [], alias);
  // Another department's suggestions stay with that department.
  const { rows: [otherFeed] } = await owner.query<{ id: string }>(`INSERT INTO research_feed (institution_id,department_id,label,url,added_by,next_fetch_at)
    VALUES ($1,$2,$3,$4,$5,clock_timestamp()+interval '100 years') RETURNING id`, [f.institution, f.otherDepartment, `Fictional other ${tag}`, `https://calls.example.org/${tag}/other`, admin.account]);
  const { rows: [otherItem] } = await owner.query<{ id: string }>(`INSERT INTO research_feed_item (institution_id,department_id,feed_id,link,title)
    VALUES ($1,$2,$3,$4,$5) RETURNING id`, [f.institution, f.otherDepartment, otherFeed.id, `https://calls.example.org/${tag}/other-item`, `Fictional other item ${tag}`]);
  assert.ok(!(await feedSuggestions(hod)).some(s => s.id === otherItem.id));

  const seed = suggested.find(s => s.title === `Fictional seed grant ${tag}`)!;
  const travel = suggested.find(s => s.title === `Fictional travel grant ${tag}`)!;
  assert.equal(seed.summary, "Two years of support.");
  assert.equal(seed.link, `https://calls.example.org/${tag}/seed`);
  const share = { operation: "share", item: seed.id, kind: "funding", title: `Fictional seed grant ${tag}`, sponsor: `Fictional board ${tag}`, summary: "Two years of support.", deadline: date(20) };
  for (const alias of ["faculty", "admin", "principal", "student", "tenant"]) await rejects(() => decideSuggestion(as.get(alias)!, share), /unavailable/);
  await rejects(() => decideSuggestion(hod, { ...share, item: otherItem.id }), /unavailable/);
  await rejects(() => decideSuggestion(hod, { ...share, deadline: date(-1) }), /has not passed/);
  await rejects(() => decideSuggestion(hod, { ...share, kind: "lottery" }));
  assert.ok((await feedSuggestions(hod)).some(s => s.id === seed.id), "a refused share leaves the suggestion waiting");
  assert.ok(!(await researchCalls(faculty)).some(c => c.title === share.title), "teachers see nothing before the head shares");

  const call = await decideSuggestion(hod, share);
  await rejects(() => decideSuggestion(hod, share), /already handled/);
  await rejects(() => decideSuggestion(hod, { operation: "dismiss", item: seed.id }), /already handled/);
  const posted = (await researchCalls(faculty)).find(c => c.id === call)!;
  assert.deepEqual([posted.title, posted.sponsor, posted.source_link, posted.open], [share.title, share.sponsor, seed.link, true]);
  const { rows: [decided] } = await owner.query("SELECT state,decided_by,call_id FROM research_feed_item WHERE id=$1", [seed.id]);
  assert.deepEqual(decided, { state: "shared", decided_by: hod.account, call_id: call });

  await decideSuggestion(hod, { operation: "dismiss", item: travel.id });
  assert.ok(!(await feedSuggestions(hod)).some(s => s.id === seed.id || s.id === travel.id));
  assert.ok(!(await researchCalls(faculty)).some(c => c.title === travel.title), "a dismissed suggestion never reaches teachers");
  const events = (await owner.query("SELECT entity_id::text,action FROM audit_event WHERE entity_id=ANY($1) ORDER BY id", [[seed.id, travel.id, call]])).rows.map(r => [r.entity_id, r.action]);
  assert.deepEqual(events, [[call, "research_call.posted"], [seed.id, "research_feed_item.shared"], [travel.id, "research_feed_item.dismissed"]]);

  // A removed feed's waiting suggestions are hidden and cannot be shared; an ended head loses the review at once.
  const fellow = suggested.find(s => s.title === `Fictional fellowship ${tag}`)!;
  const secondFeed = (await researchFeeds(hod)).find(x => x.label === `Fictional second ${tag}`)!;
  assert.equal(secondFeed.waiting, 1);
  await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='hod'", [f.institution, hod.account]);
  try {
    assert.deepEqual(await feedSuggestions(hod), []);
    await rejects(() => decideSuggestion(hod, { operation: "dismiss", item: fellow.id }), /unavailable/);
    await rejects(() => changeFeed(hod, { operation: "remove", feed: secondFeed.id }), /unavailable/);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='hod'", [f.institution, hod.account]);
  }
  await changeFeed(hod, { operation: "remove", feed: secondFeed.id });
  assert.ok(!(await feedSuggestions(hod)).some(s => s.id === fellow.id));
  await rejects(() => decideSuggestion(hod, { operation: "dismiss", item: fellow.id }), /unavailable/);
  await owner.query("DELETE FROM research_feed_item WHERE id=$1", [otherItem.id]);
  await owner.query("DELETE FROM research_feed WHERE id=$1", [otherFeed.id]);
});
