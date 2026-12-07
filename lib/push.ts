import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from "node:crypto";
import { z } from "zod";
import { WorkflowError } from "./assignments";
import { db } from "./db";
import { notSuspendedSql } from "./suspension-sql";
import type { Scope } from "./scope";

// Phone notifications without a dependency and without sending content to push services: NEXUS stores the message,
// then sends an empty Web Push "wake-up" signed with VAPID (RFC 8292). The service worker fetches the member's own unread
// messages from /api/push with their session (public/sw.js). Keys: NEXUS_PUSH_PUBLIC_KEY (base64url, 65-byte uncompressed
// P-256 point), NEXUS_PUSH_PRIVATE_KEY (base64url, 32 bytes), NEXUS_PUSH_SUBJECT (mailto: or https: contact).

export const pushPublicKey = () => process.env.NEXUS_PUSH_PUBLIC_KEY || null;

const b64 = (value: Buffer) => value.toString("base64url");
/** A VAPID Authorization header value for one push service origin, valid for 12 hours. */
export function vapidAuthorization(endpoint: string, keys = { publicKey: process.env.NEXUS_PUSH_PUBLIC_KEY, privateKey: process.env.NEXUS_PUSH_PRIVATE_KEY,
  subject: process.env.NEXUS_PUSH_SUBJECT }, now = Date.now()) {
  if (!keys.publicKey || !keys.privateKey || !keys.subject) throw new Error("Push keys are not configured.");
  const point = Buffer.from(keys.publicKey, "base64url");
  if (point.length !== 65 || point[0] !== 4) throw new Error("NEXUS_PUSH_PUBLIC_KEY must be an uncompressed P-256 point.");
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) }, format: "jwk" });
  const header = b64(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64(signature)}, k=${keys.publicKey}`;
}

/** Verifies a VAPID token with the public key; used by tests and by operators checking a key pair. */
export function verifyVapid(authorization: string, publicKey: string) {
  const [, token, key] = authorization.match(/^vapid t=([^,]+), k=(.+)$/) ?? [];
  if (!token || key !== publicKey) return false;
  const [header, claims, signature] = token.split(".");
  const point = Buffer.from(publicKey, "base64url");
  const verifier = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) }, format: "jwk" });
  return verify("sha256", Buffer.from(`${header}.${claims}`), { key: verifier, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
}

// Browser push services NEXUS may wake (Chrome/Android, Firefox, Safari, Edge). Anything else is refused at subscription
// and again before delivery, so a member cannot make the server call an arbitrary host.
const pushHosts = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
export const pushHostAllowed = (endpoint: string) => {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
      (pushHosts.includes(url.hostname) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname));
  } catch { return false; }
};
const subscriptionInput = z.object({ endpoint: z.url({ protocol: /^https$/ }).max(1000).refine(pushHostAllowed, "Unsupported push service.") });
/** The member's browser subscribed; stored per institution and account. */
export async function savePushSubscription(scope: Scope, raw: unknown) {
  const { endpoint } = subscriptionInput.parse(raw);
  const { rowCount } = await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL",
    [scope.institution, scope.account, scope.role]);
  if (!rowCount) throw new WorkflowError("Notifications are unavailable for this workspace.");
  await db.query("INSERT INTO push_subscription (institution_id,account_id,endpoint) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    [scope.institution, scope.account, endpoint]);
}

export async function removePushSubscriptions(scope: Scope) {
  await db.query("DELETE FROM push_subscription WHERE institution_id=$1 AND account_id=$2", [scope.institution, scope.account]);
}

export type PushKind = "bus" | "transport" | "safety" | "notice" | "fee";
export type PushNote = { title: string; body: string; url: string; kind?: Exclude<PushKind, "safety" | "notice" | "fee"> };
type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; redirect: "manual"; signal: AbortSignal }) => Promise<{ status: number }>;
type Env = Record<string, string | undefined>;
type Queryable = { query: typeof db.query };

const keysFrom = (env: Env) => ({ publicKey: env.NEXUS_PUSH_PUBLIC_KEY?.trim() || undefined, privateKey: env.NEXUS_PUSH_PRIVATE_KEY?.trim() || undefined,
  subject: env.NEXUS_PUSH_SUBJECT?.trim() || undefined });
/** The command an operator runs to make a key pair (scripts/generate-vapid-keys.ts). */
export const vapidKeyCommand = "npx tsx scripts/generate-vapid-keys.ts";
/** The same with Node alone: a P-256 key pair, printed as base64url (65-byte public point, 32-byte private scalar). */
export const vapidNodeOneLiner = `node -e "const k=require('node:crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'});` +
  `console.log('NEXUS_PUSH_PUBLIC_KEY='+k.publicKey.export({type:'spki',format:'der'}).subarray(-65).toString('base64url'));` +
  `console.log('NEXUS_PUSH_PRIVATE_KEY='+k.privateKey.export({format:'jwk'}).d)"`;
/** Whether this server can send free Web Push wake-ups. Safe to show: never includes a key. */
export function pushStatus(env: Env = process.env): { state: "not_configured" | "live"; provider: "web_push"; detail: string } {
  const { publicKey, privateKey, subject } = keysFrom(env);
  const point = publicKey ? Buffer.from(publicKey, "base64url") : Buffer.alloc(0);
  const secret = privateKey ? Buffer.from(privateKey, "base64url") : Buffer.alloc(0);
  if (!publicKey || !privateKey || !subject)
    return { state: "not_configured", provider: "web_push", detail: "Not configured: this server has no phone alert keys (NEXUS_PUSH_PUBLIC_KEY, NEXUS_PUSH_PRIVATE_KEY, NEXUS_PUSH_SUBJECT)." };
  if (point.length !== 65 || point[0] !== 4 || secret.length !== 32)
    return { state: "not_configured", provider: "web_push", detail: "Not configured: the phone alert keys are not a P-256 key pair in base64url." };
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject))
    return { state: "not_configured", provider: "web_push", detail: "Not configured: NEXUS_PUSH_SUBJECT must be a mailto: address or an https: link." };
  return { state: "live", provider: "web_push", detail: "Free browser push. Wake-ups carry no content; phones fetch the alert from NEXUS." };
}

export const MAX_PUSH_ATTEMPTS = 5;
/** Seconds before the next try after the nth failed attempt: 30 s, 1 min, 2 min, 4 min (capped at an hour). */
export const pushBackoffSeconds = (attempt: number) => Math.min(30 * 2 ** Math.max(attempt - 1, 0), 3600);
/** A phone wake-up older than this is not sent any more: a late bus or SOS alert would only mislead. */
const freshFor = "interval '1 hour'";

type Claimed = { institution_id: string; id: string; account_id: string; kind: PushKind; attempts: number; member: boolean; open: boolean };
type Wake = "ok" | "gone" | "retry" | "refused";
export type PushSummary = { sent: number; retried: number; failed: number; no_phone: number; skipped: number; muted: number; woken: number; gone: number };

// Status of one push service answer, as a stored category (never a URL, a header or a body).
const categoryOf = (status: number) => status === 401 || status === 403 ? "auth" : status === 429 ? "rate_limited"
  : status >= 500 ? "provider_unavailable" : status >= 300 && status < 400 ? "redirected" : "rejected";

/**
 * One phone delivery pass, used by the worker (scripts/worker.ts) and, for the time-critical bus approaching alert, by
 * sendPush straight after storing it. Claims due messages under a lease with FOR UPDATE SKIP LOCKED in one short statement,
 * then sends with no transaction open: one empty VAPID-signed POST per subscription of each member (several messages for
 * one member share one wake-up, since the phone fetches all of them). Outcomes: sent (any phone accepted), failed and
 * retried with backoff (network, timeout, 429 or 5xx), failed for good (after five tries or a refusal), no phone, muted,
 * or skipped. Gone subscriptions (404/410) are removed. `ids` limits the pass to those messages.
 */
export async function deliverPush({ pool = db, env = process.env, fetch: fetcher = fetch as unknown as Fetcher, limit = 50, leaseSeconds = 60, ids }:
  { pool?: Queryable; env?: Env; fetch?: Fetcher; limit?: number; leaseSeconds?: number; ids?: string[] } = {}): Promise<PushSummary> {
  const summary: PushSummary = { sent: 0, retried: 0, failed: 0, no_phone: 0, skipped: 0, muted: 0, woken: 0, gone: 0 };
  const only = ids ? [...new Set(ids)] : null;
  if (only && !only.length) return summary;
  const due = `p.phone_state IN ('waiting','failed') AND p.next_attempt_at<=clock_timestamp()
    AND (p.lease_until IS NULL OR p.lease_until<clock_timestamp()) AND ($1::uuid[] IS NULL OR p.id = ANY($1))`;
  const close = (state: string, category: string | null) =>
    `phone_state='${state}',error_category=${category ? `'${category}'` : "NULL"},next_attempt_at=NULL,lease_until=NULL,lease_token=NULL`;
  const count = async (sql: string, params: unknown[] = []) => (await pool.query(sql, [only, ...params])).rowCount ?? 0;

  // Nothing is woken for a college that switched phone alerts off, on a server without keys, for a message that is too
  // old, already seen in the app, or a kind the member muted after it was queued.
  summary.muted += await count(`UPDATE push_message p SET ${close("muted", null)} WHERE ${due} AND EXISTS (SELECT 1 FROM account_preference ap
    WHERE ap.institution_id=p.institution_id AND ap.account_id=p.account_id AND p.kind = ANY(ap.muted_push_kinds))`);
  summary.skipped += await count(`UPDATE push_message p SET ${close("skipped", "switched_off")} WHERE ${due}
    AND EXISTS (SELECT 1 FROM channel_setting s WHERE s.institution_id=p.institution_id AND NOT s.web_push)`);
  summary.skipped += await count(`UPDATE push_message p SET ${close("skipped", "seen_in_app")} WHERE ${due} AND p.fetched_at IS NOT NULL`);
  summary.skipped += await count(`UPDATE push_message p SET ${close("skipped", "expired")} WHERE ${due} AND p.created_at<clock_timestamp()-${freshFor}`);
  const configured = pushStatus(env).state === "live";
  if (!configured) summary.skipped += await count(`UPDATE push_message p SET ${close("skipped", "not_configured")} WHERE ${due}`);
  if (!configured) return summary;

  const token = randomUUID();
  const { rows } = await pool.query<Claimed>(
    `WITH next AS (SELECT p.institution_id,p.id FROM push_message p WHERE ${due} ORDER BY p.next_attempt_at,p.id LIMIT $2 FOR UPDATE SKIP LOCKED)
     UPDATE push_message p SET attempts=least(p.attempts+1,10),lease_token=$4,lease_until=clock_timestamp()+make_interval(secs=>$3)
     FROM next WHERE (p.institution_id,p.id)=(next.institution_id,next.id)
     RETURNING p.institution_id,p.id::text,p.account_id,p.kind,p.attempts,
       -- Re-read at send time: still a current, unsuspended member, in the role the message is addressed to.
       EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p.institution_id AND m.account_id=p.account_id AND m.ended_at IS NULL
         AND m.role=coalesce(substring(p.url from '[?&]role=([a-z_]+)'),m.role) AND ${notSuspendedSql("m.institution_id", "m.account_id")}) AS member,
       p.case_id IS NULL OR EXISTS (SELECT 1 FROM case_record k WHERE k.institution_id=p.institution_id AND k.id=p.case_id
         AND k.kind='safety' AND k.state='open' AND k.assigned_to IS NULL) AS open`,
    [only, limit, leaseSeconds, token]);
  const record = async (claimed: Claimed[], sql: string, params: unknown[] = []) => claimed.length
    ? (await pool.query(`UPDATE push_message SET ${sql} WHERE institution_id=$1 AND id=ANY($2::uuid[]) AND lease_token=$3 AND phone_state IN ('waiting','failed')`,
      [claimed[0].institution_id, claimed.map(r => r.id), token, ...params])).rowCount ?? 0 : 0;

  const byMember = new Map<string, Claimed[]>();
  for (const row of rows) {
    if (!row.member || !row.open) {
      // The member left (or lost the addressed role), or the safety report got an owner after it was queued.
      summary.skipped += await record([row], close("skipped", row.member ? "handled" : "not_member"));
      continue;
    }
    const key = `${row.institution_id} ${row.account_id}`;
    byMember.set(key, [...byMember.get(key) ?? [], row]);
  }
  if (!byMember.size) return summary;
  const groups = [...byMember.values()];
  const subscriptions = (await pool.query<{ institution_id: string; account_id: string; endpoint: string }>(
    `SELECT s.institution_id,s.account_id,s.endpoint FROM push_subscription s
     JOIN unnest($1::uuid[],$2::text[]) AS w(institution_id,account_id) ON (s.institution_id,s.account_id)=(w.institution_id,w.account_id)`,
    [groups.map(g => g[0].institution_id), groups.map(g => g[0].account_id)])).rows;
  const keys = keysFrom(env);

  for (const group of groups) {
    const [{ institution_id: institution, account_id: account }] = group;
    // Stored before the allowlist existed: never contacted.
    const endpoints = subscriptions.filter(s => s.institution_id === institution && s.account_id === account && pushHostAllowed(s.endpoint)).map(s => s.endpoint);
    const results: { wake: Wake; category: string | null }[] = [];
    for (const endpoint of endpoints) {
      try {
        const response = await fetcher(endpoint, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000), headers: {
          Authorization: vapidAuthorization(endpoint, keys), TTL: group.some(r => r.kind !== "bus") ? "3600" : "300", Urgency: "high", "Content-Length": "0" } });
        if (response.status >= 200 && response.status < 300) { results.push({ wake: "ok", category: null }); summary.woken++; }
        else if (response.status === 404 || response.status === 410) {
          await pool.query("DELETE FROM push_subscription WHERE institution_id=$1 AND account_id=$2 AND endpoint=$3", [institution, account, endpoint]);
          results.push({ wake: "gone", category: null }); summary.gone++;
        } else {
          const category = categoryOf(response.status);
          results.push({ wake: category === "rate_limited" || category === "provider_unavailable" ? "retry" : "refused", category });
        }
      } catch (error) {
        const name = (error as { name?: string })?.name;
        results.push({ wake: "retry", category: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network" });
      }
    }
    const tried = new Date();
    if (results.some(r => r.wake === "ok")) {
      summary.sent += await record(group, "phone_state='sent',error_category=NULL,next_attempt_at=NULL,lease_until=NULL,lease_token=NULL,phone_attempted_at=$4", [tried]);
    } else if (!results.some(r => r.wake === "retry" || r.wake === "refused")) {
      // No phone set up, or every phone's subscription was gone.
      summary.no_phone += await record(group, "phone_state='no_phone',error_category=NULL,next_attempt_at=NULL,lease_until=NULL,lease_token=NULL,phone_attempted_at=$4", [tried]);
    } else {
      const category = (results.find(r => r.wake === "retry") ?? results.find(r => r.wake === "refused"))!.category;
      const retryable = results.some(r => r.wake === "retry");
      for (const row of group) {
        const again = retryable && row.attempts < MAX_PUSH_ATTEMPTS;
        const n = await record([row], `phone_state='failed',error_category=$5,lease_until=NULL,lease_token=NULL,phone_attempted_at=$4,
          next_attempt_at=CASE WHEN $6::int IS NULL THEN NULL ELSE clock_timestamp()+make_interval(secs=>$6::int) END`,
          [tried, category, again ? pushBackoffSeconds(row.attempts) : null]);
        if (again) summary.retried += n; else summary.failed += n;
      }
    }
  }
  return summary;
}

/** Store a message for each account and wake their phones at once (the bus approaching alert cannot wait for the next
 * worker pass). Callers decide who may receive it (e.g. riders of one route). Returns how many phones were woken. Members
 * who muted this kind for phones are not woken (the insert trigger records them as muted). Failures stay queued for the
 * worker to retry; gone subscriptions (404/410) are removed. */
export async function sendPush(institution: string, accounts: string[], note: PushNote, fetcher: Fetcher = fetch as unknown as Fetcher) {
  const message = z.object({ title: z.string().trim().min(1).max(120), body: z.string().max(300), url: z.string().regex(/^\/[^/]/).max(300),
    kind: z.enum(["bus", "transport"]).default("transport") }).parse(note);
  if (!accounts.length) return 0;
  const queued = (await db.query<{ id: string; phone_state: string }>(`INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
    SELECT $1,a,$3,$4,$5,$6 FROM unnest($2::text[]) a RETURNING id,phone_state`,
    [institution, accounts, message.title, message.body, message.url, message.kind])).rows.filter(r => r.phone_state !== "muted");
  if (!queued.length) return 0;
  return (await deliverPush({ fetch: fetcher, ids: queued.map(r => r.id), limit: queued.length })).woken;
}

// A kind the member muted for phones after it was queued is not shown on the phone either; it is recorded as muted.
const mutedNow = (p: string) => `EXISTS (SELECT 1 FROM account_preference ap WHERE ap.institution_id=${p}.institution_id AND ap.account_id=${p}.account_id
  AND ${p}.kind = ANY(ap.muted_push_kinds))`;
const recordMuted = (where: string) => `UPDATE push_message q SET phone_state='muted' WHERE ${where} AND q.fetched_at IS NULL AND q.phone_state<>'muted' AND ${mutedNow("q")}`;

/** The member's unread messages, oldest first, marked as fetched. Used by the service worker and by in-app banners. */
export async function takePushMessages(scope: Scope) {
  await db.query(recordMuted("q.institution_id=$1 AND q.account_id=$2"), [scope.institution, scope.account]);
  return (await db.query<PushNote & { id: string; created_at: Date }>(`UPDATE push_message p SET fetched_at=clock_timestamp()
    WHERE p.institution_id=$1 AND p.account_id=$2 AND p.fetched_at IS NULL AND p.created_at > clock_timestamp()-interval '1 day'
      AND p.phone_state<>'muted' AND NOT ${mutedNow("p")}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.ended_at IS NULL)
    RETURNING p.id,p.title,p.body,p.url,p.created_at`, [scope.institution, scope.account])).rows.sort((a, b) => +a.created_at - +b.created_at);
}

/** Unread messages across every institution the account belongs to (the service worker does not know the workspace). */
export async function takeAllPushMessages(account: string) {
  await db.query(recordMuted("q.account_id=$1"), [account]);
  return (await db.query<PushNote & { id: string }>(`UPDATE push_message p SET fetched_at=clock_timestamp()
    WHERE p.account_id=$1 AND p.fetched_at IS NULL AND p.created_at > clock_timestamp()-interval '1 day'
      AND p.phone_state<>'muted' AND NOT ${mutedNow("p")}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p.institution_id AND m.account_id=$1 AND m.ended_at IS NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")}
        -- A notice addressed to one role (its link names it) is delivered only while that role is still held.
        AND m.role=coalesce(substring(p.url from '[?&]role=([a-z_]+)'),m.role))
    RETURNING p.id,p.title,p.body,p.url`, [account])).rows;
}

export type PhoneDelivery = { id: string; kind: PushKind; title: string; url: string; created_at: Date;
  phone_state: "waiting" | "sent" | "failed" | "no_phone" | "muted" | "skipped"; phone_attempted_at: Date | null; fetched_at: Date | null;
  error_category: string | null; retrying: boolean };
/** SL-011: the member's own phone messages in this workspace (latest first): what was queued and what happened on the phone.
 * A message addressed to another of the member's roles (its link names the role) is not shown here. */
export async function phoneHistory(scope: Scope, limit = 50) {
  return (await db.query<PhoneDelivery>(`SELECT p.id,p.kind,p.title,p.url,p.created_at,p.phone_state,p.phone_attempted_at,p.fetched_at,p.error_category,
      (p.phone_state='failed' AND p.next_attempt_at IS NOT NULL) AS retrying FROM push_message p
    WHERE p.institution_id=$1 AND p.account_id=$2 AND coalesce(substring(p.url from '[?&]role=([a-z_]+)'),$3)=$3
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY p.created_at DESC LIMIT $4`, [scope.institution, scope.account, scope.role, Math.min(Math.max(1, Math.trunc(limit)), 100)])).rows;
}
