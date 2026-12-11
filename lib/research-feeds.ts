import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Env, FetchLike } from "./channel-transport";
import { approvedColleges, externalGet, ExternalFetchError, localOrFictional, publicHttpsUrl, systemLookup, type Lookup } from "./external-fetch";
import { callFields, insertCall } from "./research-calls";
import type { Scope } from "./scope";

// FC-021: outside opportunity feeds. The office or a department head adds RSS or Atom feed addresses for a department.
// Whether NEXUS reads them is an environment setting only:
//
//   nothing set                                         -> off: feeds can be listed, but no address is ever read
//   NEXUS_RESEARCH_FEEDS=http
//     + NEXUS_RESEARCH_FEEDS_INSTITUTIONS (college ids) -> the worker reads each feed of those colleges about every six hours
//   NEXUS_RESEARCH_FEEDS=fixture                        -> a built-in fictional feed answers instead of the address, only on a
//                                                          local database or the fictional pilot
//
// The worker step (scripts/worker.ts) reads with a timeout and a size cap, refuses any document with a DOCTYPE or entity
// declaration (so no entity is ever expanded), keeps at most 30 items a read, de-duplicates by link within the department,
// and stores new items as suggestions. Only the department head sees suggestions, and only a suggestion the head shares
// (through the same path as their own form) reaches teachers. Tests never read a real feed: they pass a stub fetch.

export type FeedStatus = { state: "not_configured" | "test" | "live"; provider: "http" | "fixture" | null; detail: string };
const FETCH_EVERY = "6 hours";
const RETRY_AFTER = "1 hour";
const TIMEOUT_MS = 8000;
export const MAX_FEED_BYTES = 512_000;
export const MAX_ITEMS_PER_READ = 30;
export const MAX_FEEDS_PER_DEPARTMENT = 5;

/** Whether outside feeds are read for this college. Safe to show. */
export function feedStatus(institution: string | null, env: Env = process.env): FeedStatus {
  const provider = (env.NEXUS_RESEARCH_FEEDS ?? "").trim();
  if (!provider) return { state: "not_configured", provider: null, detail: "Outside feeds are not switched on, so NEXUS does not read these addresses yet." };
  if (provider === "fixture") return localOrFictional(env)
    ? { state: "test", provider: "fixture", detail: "Test feeds: NEXUS makes up fictional items instead of reading these addresses." }
    : { state: "not_configured", provider: null, detail: "Outside feeds are not switched on. Test feeds work only on a local or fictional pilot database." };
  if (provider === "http") return institution && approvedColleges(env.NEXUS_RESEARCH_FEEDS_INSTITUTIONS).includes(institution)
    ? { state: "live", provider: "http", detail: "NEXUS reads these feeds about every six hours. New items wait for the department head." }
    : { state: "not_configured", provider: null, detail: "Outside feeds are not switched on for this college, so NEXUS does not read these addresses yet." };
  return { state: "not_configured", provider: null, detail: "Outside feeds are not switched on. The server names a feed setting NEXUS does not support." };
}

// Parsing. Only the five XML entities and numeric references are decoded; anything declared in a DOCTYPE is refused whole.
export type FeedItem = { link: string; title: string; summary: string | null; published: string | null };
const entity = /&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi;
const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(text: string) {
  return text.replace(entity, (whole, name: string) => {
    if (name[0] !== "#") return named[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });
}
/** Element text: CDATA kept as is, other text decoded, then any HTML inside stripped and whitespace collapsed. */
function text(raw: string) {
  const joined = raw.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/).map(part => part.startsWith("<![CDATA[") ? part.slice(9, -3) : decode(part)).join("");
  return decode(joined.replace(/<[^>]*>/g, " ")).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}
const element = (block: string, names: string[]) => {
  for (const name of names) {
    const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
    if (match) return text(match[1]);
  }
  return "";
};
const attribute = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"))?.slice(2).find(v => v !== undefined) ?? null;
const shorten = (value: string, max: number) => value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

/** A web link: http or https, no credentials, at most 500 characters, without its #fragment. Relative links use the feed's address. */
export function feedLink(raw: string, base: string) {
  if (!raw.trim()) return null;
  try {
    const url = new URL(decode(raw.trim()), base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    const value = url.toString();
    return value.length <= 500 ? value : null;
  } catch { return null; }
}

/** RSS 2.0, RSS 1.0 and Atom items, or null when the document is not a feed or declares a DOCTYPE or entities. */
export function parseFeed(xml: string, base: string): FeedItem[] | null {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return null;
  if (!/<(rss|feed|rdf:RDF)\b/i.test(xml)) return null;
  const items: FeedItem[] = [];
  const seen = new Set<string>();
  for (const [, , block] of xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    if (items.length >= MAX_ITEMS_PER_READ) break;
    const atomLinks = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map(match => ({ href: attribute(match[1], "href"), rel: attribute(match[1], "rel") }))
      .filter(l => l.href && (!l.rel || l.rel === "alternate"));
    const rawLink = atomLinks[0]?.href ?? element(block, ["link"]) ?? "";
    const guid = block.match(/<guid\b([^>]*)>([\s\S]*?)<\/guid>/i);
    const link = feedLink(rawLink, base) ?? (guid && attribute(guid[1], "isPermaLink") !== "false" ? feedLink(text(guid[2]), base) : null);
    const title = element(block, ["title"]);
    if (!link || !title || seen.has(link)) continue;
    seen.add(link);
    const summary = element(block, ["description", "summary", "content"]);
    const when = Date.parse(element(block, ["pubDate", "published", "updated", "dc:date"]));
    const published = Number.isFinite(when) && new Date(when).getUTCFullYear() >= 1990 && new Date(when).getUTCFullYear() <= 2100
      ? new Date(when).toISOString().slice(0, 10) : null;
    items.push({ link, title: shorten(title, 160), summary: summary ? shorten(summary, 1200) : null, published });
  }
  return items;
}

/** The fixture transport: a fictional RSS feed derived from the address, never read from it. Links point at example.org. */
export const fixtureFeedFetch: FetchLike = async url => {
  const key = createHash("sha256").update(url).digest("hex").slice(0, 10);
  const base = `https://opportunities.example.org/${key}`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Fictional opportunities</title><link>${base}</link>
<item><title>Fictional seed grant for early-career teachers (${key})</title><link>${base}/seed-grant</link>
<description><![CDATA[<p>Up to two years of <b>fictional</b> support.</p>]]></description><pubDate>Mon, 30 Nov 2026 09:00:00 GMT</pubDate></item>
<item><title>Fictional workshop on campus energy &amp; sensing (${key})</title><link>${base}/energy-workshop#apply</link>
<description>Call for short papers &lt;b&gt;by teachers&lt;/b&gt;.</description></item>
<item><title>Fictional seed grant, repeated listing</title><link>${base}/seed-grant</link></item>
</channel></rss>`;
  return new Response(xml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
};

type Outcome = "fetched" | "timeout" | "network" | "too_large" | "bad_status" | "invalid_feed" | "blocked_address";
export type FeedRun = { fetched: number; failed: number; items: number };

/**
 * The worker step. Off (no query at all) unless the environment switches feeds on. Each due feed is claimed under a lease
 * with SKIP LOCKED and its next read moved six hours ahead in the same statement, read with no transaction open, and its
 * new items inserted only while the lease still holds. `pool`, `env`, `fetch` and `lookup` are injectable for tests.
 */
export async function fetchResearchFeeds({ pool = db as Pick<Pool, "query">, env = process.env as Env, fetch: fetchImpl = fetch as FetchLike, lookup = systemLookup,
  limit = 5, leaseSeconds = 60, timeoutMs = TIMEOUT_MS }: { pool?: Pick<Pool, "query">; env?: Env; fetch?: FetchLike; lookup?: Lookup; limit?: number; leaseSeconds?: number;
  timeoutMs?: number } = {}): Promise<FeedRun> {
  const run: FeedRun = { fetched: 0, failed: 0, items: 0 };
  const provider = (env.NEXUS_RESEARCH_FEEDS ?? "").trim();
  const fixture = provider === "fixture" && localOrFictional(env);
  const colleges = provider === "http" ? approvedColleges(env.NEXUS_RESEARCH_FEEDS_INSTITUTIONS).filter(id => z.uuid().safeParse(id).success) : [];
  if (!fixture && !colleges.length) return run;

  const { rows } = await pool.query<{ institution_id: string; id: string; department_id: string; url: string; lease_token: string }>(
    `WITH next AS (SELECT institution_id,id FROM research_feed WHERE removed_at IS NULL AND next_fetch_at<=clock_timestamp()
       AND (lease_until IS NULL OR lease_until<clock_timestamp()) AND ($3::boolean OR institution_id = ANY($4::uuid[]))
       ORDER BY next_fetch_at,id LIMIT $1 FOR UPDATE SKIP LOCKED)
     UPDATE research_feed f SET lease_token=gen_random_uuid(),lease_until=clock_timestamp()+make_interval(secs=>$2),
       next_fetch_at=clock_timestamp()+interval '${FETCH_EVERY}'
     FROM next WHERE (f.institution_id,f.id)=(next.institution_id,next.id)
     RETURNING f.institution_id,f.id::text,f.department_id,f.url,f.lease_token::text`, [limit, leaseSeconds, fixture, colleges]);

  for (const feed of rows) {
    const fence = [feed.institution_id, feed.id, feed.lease_token];
    let outcome: Outcome = "fetched", items: FeedItem[] = [];
    try {
      const body = await externalGet(feed.url, { fetch: fixture ? fixtureFeedFetch : fetchImpl, lookup: fixture ? undefined : lookup,
        timeoutMs, maxBytes: MAX_FEED_BYTES, maxRedirects: 3,
        accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8" });
      const parsed = parseFeed(body, feed.url);
      if (parsed) items = parsed; else outcome = "invalid_feed";
    } catch (error) {
      outcome = error instanceof ExternalFetchError ? (error.category === "rate_limited" ? "bad_status" : error.category) : "network";
    }
    if (outcome !== "fetched") {
      await pool.query(`UPDATE research_feed SET last_fetched_at=clock_timestamp(),last_outcome=$4::text,last_item_count=NULL,lease_token=NULL,lease_until=NULL,
        next_fetch_at=LEAST(next_fetch_at,clock_timestamp()+interval '${RETRY_AFTER}') WHERE institution_id=$1 AND id=$2 AND lease_token=$3`, [...fence, outcome]);
      run.failed++;
      continue;
    }
    const inserted = items.length ? (await pool.query(`INSERT INTO research_feed_item (institution_id,department_id,feed_id,link,title,summary,published_on)
      SELECT $1,$4,$2,x.link,x.title,x.summary,x.published FROM unnest($5::text[],$6::text[],$7::text[],$8::date[]) AS x(link,title,summary,published)
      WHERE EXISTS (SELECT 1 FROM research_feed f WHERE f.institution_id=$1 AND f.id=$2 AND f.lease_token=$3 AND f.removed_at IS NULL)
      ON CONFLICT (institution_id,department_id,link) DO NOTHING`,
    [...fence, feed.department_id, items.map(i => i.link), items.map(i => i.title), items.map(i => i.summary), items.map(i => i.published)])).rowCount ?? 0 : 0;
    await pool.query(`UPDATE research_feed SET last_fetched_at=clock_timestamp(),last_outcome='fetched',last_item_count=$4::int,lease_token=NULL,lease_until=NULL
      WHERE institution_id=$1 AND id=$2 AND lease_token=$3`, [...fence, inserted]);
    run.fetched++;
    run.items += inserted;
  }
  return run;
}

// Configuration: the office for any department, a department head for their own.
const unavailable = () => new WorkflowError("This feed action is unavailable.");
const manages = `(($3='admin' AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL))
  OR ($3='hod' AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.department_id=d.id AND m.ended_at IS NULL)))`;

const feedInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("add"), department: z.uuid(), label: z.string().trim().min(1, "Name the feed.").max(120),
    url: z.string().trim().max(500).refine(value => !!publicHttpsUrl(value), "Enter the feed address, starting with https://.") }).strict(),
  z.object({ operation: z.literal("remove"), feed: z.uuid() }).strict(),
]);

export async function changeFeed(scope: Scope, raw: unknown) {
  const input = feedInput.parse(raw);
  if (scope.role !== "admin" && scope.role !== "hod") throw unavailable();
  return transaction(async client => {
    if (input.operation === "remove") {
      const { rowCount } = await client.query(`UPDATE research_feed f SET removed_at=clock_timestamp(),removed_by=$2 FROM department d
        WHERE f.institution_id=$1 AND f.id=$4 AND f.removed_at IS NULL AND (d.institution_id,d.id)=(f.institution_id,f.department_id) AND ${manages}`,
      [scope.institution, scope.account, scope.role, input.feed]);
      if (!rowCount) throw unavailable();
      await audit(client, scope, input.feed, "research_feed.removed");
      return input.feed;
    }
    const { rowCount } = await client.query(`SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=$4 AND ${manages}`,
      [scope.institution, scope.account, scope.role, input.department]);
    if (!rowCount) throw unavailable();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`research-feed:${scope.institution}:${input.department}`]);
    const url = publicHttpsUrl(input.url)!.toString();
    const { rows: [{ count, same }] } = await client.query<{ count: number; same: boolean }>(`SELECT count(*)::int AS count,coalesce(bool_or(url=$3),false) AS same
      FROM research_feed WHERE institution_id=$1 AND department_id=$2 AND removed_at IS NULL`, [scope.institution, input.department, url]);
    if (same) throw new WorkflowError("This department already has this feed.");
    if (count >= MAX_FEEDS_PER_DEPARTMENT) throw new WorkflowError(`A department can have at most ${MAX_FEEDS_PER_DEPARTMENT} feeds. Remove one first.`);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO research_feed (institution_id,department_id,label,url,added_by)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`, [scope.institution, input.department, input.label, url, scope.account]);
    await audit(client, scope, row.id, "research_feed.added");
    return row.id;
  });
}

export type ResearchFeed = { id: string; department: string; label: string; url: string; added_by: string; added_on: string;
  last_read: string | null; last_outcome: Outcome | null; last_item_count: number | null; waiting: number };
/** Feeds the caller manages, with when each was last read and how many suggestions wait. */
export async function researchFeeds(scope: Scope): Promise<ResearchFeed[]> {
  if (scope.role !== "admin" && scope.role !== "hod") return [];
  return (await db.query<ResearchFeed>(`SELECT f.id,d.name AS department,f.label,f.url,u.name AS added_by,to_char(f.added_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS added_on,
      to_char(f.last_fetched_at AT TIME ZONE i.timezone,'DD Mon YYYY, FMHH12:MI AM') AS last_read,f.last_outcome,f.last_item_count,
      (SELECT count(*)::int FROM research_feed_item x WHERE x.institution_id=f.institution_id AND x.feed_id=f.id AND x.state='suggested') AS waiting
    FROM research_feed f JOIN department d ON (d.institution_id,d.id)=(f.institution_id,f.department_id) JOIN "user" u ON u.id=f.added_by
    JOIN institution i ON i.id=f.institution_id
    WHERE f.institution_id=$1 AND f.removed_at IS NULL AND ${manages} ORDER BY d.name,lower(f.label),f.id`, [scope.institution, scope.account, scope.role])).rows;
}

/** Departments the caller may add a feed to. */
export async function feedDepartments(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "hod") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1 AND ${manages} ORDER BY d.name`,
    [scope.institution, scope.account, scope.role])).rows;
}

export type FeedSuggestion = { id: string; department: string; feed: string; title: string; summary: string | null; link: string;
  published_on: string | null; fetched_on: string };
/** Department head: items from their departments' feeds that wait for a decision. Nobody else sees suggestions. */
export async function feedSuggestions(scope: Scope): Promise<FeedSuggestion[]> {
  if (scope.role !== "hod") return [];
  return (await db.query<FeedSuggestion>(`SELECT x.id,d.name AS department,f.label AS feed,x.title,x.summary,x.link,to_char(x.published_on,'YYYY-MM-DD') AS published_on,
      to_char(x.fetched_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS fetched_on
    FROM research_feed_item x JOIN research_feed f ON (f.institution_id,f.id)=(x.institution_id,x.feed_id)
    JOIN department d ON (d.institution_id,d.id)=(x.institution_id,x.department_id) JOIN institution i ON i.id=x.institution_id
    WHERE x.institution_id=$1 AND x.state='suggested' AND f.removed_at IS NULL
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.department_id=x.department_id AND m.ended_at IS NULL)
    ORDER BY x.fetched_at DESC,x.id LIMIT 30`, [scope.institution, scope.account])).rows;
}

const decideInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("share"), item: z.uuid(), ...callFields }).strict(),
  z.object({ operation: z.literal("dismiss"), item: z.uuid() }).strict(),
]);

/**
 * Department head: share a suggestion with the department's teachers (it becomes an opportunity through the same insert as
 * the head's own form, keeping the link to the original notice) or dismiss it. Each suggestion is decided once.
 */
export async function decideSuggestion(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  if (scope.role !== "hod") throw unavailable();
  return transaction(async client => {
    const { rows: [item] } = await client.query<{ department_id: string; link: string; state: string }>(`SELECT x.department_id,x.link,x.state FROM research_feed_item x
      JOIN research_feed f ON (f.institution_id,f.id)=(x.institution_id,x.feed_id)
      WHERE x.institution_id=$1 AND x.id=$2 AND f.removed_at IS NULL FOR UPDATE OF x`, [scope.institution, input.item]);
    if (!item || !(await client.query(`SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod'
      AND m.department_id=$3 AND m.ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, item.department_id])).rowCount) throw new WorkflowError("This suggestion is unavailable.");
    if (item.state !== "suggested") throw new WorkflowError("This suggestion was already handled.");
    let call: string | null = null;
    if (input.operation === "share") {
      call = await insertCall(client, scope, item.department_id,
        { kind: input.kind, title: input.title, sponsor: input.sponsor, summary: input.summary, deadline: input.deadline }, item.link);
    }
    await client.query(`UPDATE research_feed_item SET state=$3,decided_by=$4,decided_at=clock_timestamp(),call_id=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.item, input.operation === "share" ? "shared" : "dismissed", scope.account, call]);
    await audit(client, scope, input.item, input.operation === "share" ? "research_feed_item.shared" : "research_feed_item.dismissed");
    return call;
  });
}
