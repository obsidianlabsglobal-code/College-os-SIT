import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { z } from "zod";
import { WorkflowError } from "./assignments";
import { db } from "./db";
import { mailSenderAddress } from "./email";
import { guardianTransportSql, type GuardianActor } from "./guardian";
import { batchVisible } from "./lab-batches";
import { handedOverSince } from "./class-revision";
import { quickWindow } from "./quick-alerts-sql";
import { notSuspendedSql } from "./suspension-sql";
import type { Scope } from "./scope";

// Phone notifications without a dependency and without sending content to push services: NEXUS stores the message,
// then sends an empty Web Push "wake-up" signed with VAPID (RFC 8292). The service worker fetches the member's own unread
// messages from /api/push with their session (public/sw.js). Keys: NEXUS_PUSH_PUBLIC_KEY (base64url, 65-byte uncompressed
// P-256 point), NEXUS_PUSH_PRIVATE_KEY (base64url, 32 bytes), NEXUS_PUSH_SUBJECT (mailto: or https: contact).
// When the two key settings are missing, the server makes one P-256 pair itself, once, and keeps it in the server-only
// push_key table (db/999_zzzzzzzzz_push_keys.sql); the settings still win when present. The private key is only ever read
// here, to sign a wake-up: it is never sent to a browser, a log or a page.

type Env = Record<string, string | undefined>;
type Queryable = { query: typeof db.query };
export type PushKeys = { publicKey: string; privateKey: string; subject: string | undefined; source: "settings" | "stored" };

const b64 = (value: Buffer) => value.toString("base64url");
const validPair = (publicKey: string | undefined, privateKey: string | undefined) => {
  const point = publicKey ? Buffer.from(publicKey, "base64url") : Buffer.alloc(0);
  const secret = privateKey ? Buffer.from(privateKey, "base64url") : Buffer.alloc(0);
  return point.length === 65 && point[0] === 4 && secret.length === 32;
};
const subjectPattern = /^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/;

/** The contact the push services see: NEXUS_PUSH_SUBJECT, else mailto: the app's own sending address (the one sign-in codes
 * come from), else the app's https address. Undefined when none is known. */
export function pushSubject(env: Env = process.env) {
  const set = env.NEXUS_PUSH_SUBJECT?.trim();
  if (set) return set;
  const mail = mailSenderAddress(env);
  if (mail) return `mailto:${mail}`;
  for (const candidate of [env.BETTER_AUTH_URL, env.VERCEL_PROJECT_PRODUCTION_URL && `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`]) {
    try {
      const url = new URL(candidate?.trim() ?? "");
      if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
    } catch { /* not an address */ }
  }
  return undefined;
}

/** A new P-256 key pair as base64url: the 65-byte uncompressed public point and the 32-byte private scalar. */
export function newPushKeyPair() {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  return { publicKey: b64(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")])), privateKey: jwk.d! };
}

// The stored pair never changes once made, so one read per server process is enough.
let stored: { publicKey: string; privateKey: string } | null = null;
/** Tests only: forget the stored pair this process read. */
export const forgetStoredPushKeys = () => { stored = null; };

/**
 * The keys this server signs with and the browser subscribes with (always the same pair). The settings win when both keys
 * are set; otherwise the pair in push_key, made here once (with `create`) when there is none yet. Concurrent first calls
 * are safe: one insert wins and everyone reads that row. Null when there is no pair and none may be made now.
 */
export async function resolvePushKeys({ pool = db, env = process.env, create = true }: { pool?: Queryable; env?: Env; create?: boolean } = {}): Promise<PushKeys | null> {
  const publicKey = env.NEXUS_PUSH_PUBLIC_KEY?.trim(), privateKey = env.NEXUS_PUSH_PRIVATE_KEY?.trim();
  if (publicKey || privateKey) return publicKey && privateKey ? { publicKey, privateKey, subject: pushSubject(env), source: "settings" } : null;
  if (!stored) {
    const read = async () => (await pool.query<{ public_key: string; private_key: string }>("SELECT public_key,private_key FROM push_key WHERE id")).rows[0];
    let row = await read();
    if (!row && create) {
      const pair = newPushKeyPair();
      await pool.query("INSERT INTO push_key (id,public_key,private_key) VALUES (true,$1,$2) ON CONFLICT (id) DO NOTHING", [pair.publicKey, pair.privateKey]);
      row = await read();
    }
    if (!row || !validPair(row.public_key, row.private_key)) return null;
    stored = { publicKey: row.public_key, privateKey: row.private_key };
  }
  return { ...stored, subject: pushSubject(env), source: "stored" };
}

/** The public key a browser subscribes with (safe to send to a page), or null when phone alerts cannot work here. */
export async function pushPublicKey(env: Env = process.env) {
  try {
    const keys = await resolvePushKeys({ env });
    return keys && keyStatus(keys).state === "live" ? keys.publicKey : null;
  } catch (error) {
    console.error("Phone alert keys are unavailable", { code: (error as { code?: string })?.code ?? "unknown" });
    return null;
  }
}

/** A VAPID Authorization header value for one push service origin, valid for 12 hours. */
export function vapidAuthorization(endpoint: string, keys: { publicKey?: string; privateKey?: string; subject?: string } = {
  publicKey: process.env.NEXUS_PUSH_PUBLIC_KEY, privateKey: process.env.NEXUS_PUSH_PRIVATE_KEY, subject: process.env.NEXUS_PUSH_SUBJECT }, now = Date.now()) {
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

/** A linked parent turns bus alerts on for this phone from their guardian page: stored for the link's college while the
 * link is active with a live transport grant (a guardian holds no membership of the college). */
export async function saveGuardianPushSubscription(actor: GuardianActor, link: unknown, raw: unknown) {
  const { endpoint } = subscriptionInput.parse(raw);
  const id = z.uuid().parse(link);
  const { rows: [held] } = await db.query<{ institution_id: string }>(`SELECT l.institution_id FROM guardian_link l WHERE l.id=$1 AND l.guardian_id=$2
    AND ${guardianTransportSql("l.institution_id", "l.guardian_id", "l.student_id")}`, [id, actor.id]);
  if (!held) throw new WorkflowError("Bus alerts are unavailable for this link.");
  await db.query("INSERT INTO push_subscription (institution_id,account_id,endpoint) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    [held.institution_id, actor.id, endpoint]);
}
export async function removeGuardianPushSubscriptions(actor: GuardianActor, link: unknown) {
  const id = z.uuid().parse(link);
  await db.query(`DELETE FROM push_subscription s USING guardian_link l WHERE l.id=$1 AND l.guardian_id=$2
    AND (s.institution_id,s.account_id)=(l.institution_id,l.guardian_id)`, [id, actor.id]);
}

export type PushKind = "bus" | "transport" | "safety" | "notice" | "fee" | "library_hold" | "loan_due" | "class" | "reminder";
export type PushNote = { title: string; body: string; url: string; kind?: "bus" | "transport" };
type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; redirect: "manual"; signal: AbortSignal }) => Promise<{ status: number }>;
const keysFrom = (env: Env) => ({ publicKey: env.NEXUS_PUSH_PUBLIC_KEY?.trim() || undefined, privateKey: env.NEXUS_PUSH_PRIVATE_KEY?.trim() || undefined,
  subject: pushSubject(env) });
/** The command an operator runs to make a key pair (scripts/generate-vapid-keys.ts). */
export const vapidKeyCommand = "npx tsx scripts/generate-vapid-keys.ts";
/** The same with Node alone: a P-256 key pair, printed as base64url (65-byte public point, 32-byte private scalar). */
export const vapidNodeOneLiner = `node -e "const k=require('node:crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'});` +
  `console.log('NEXUS_PUSH_PUBLIC_KEY='+k.publicKey.export({type:'spki',format:'der'}).subarray(-65).toString('base64url'));` +
  `console.log('NEXUS_PUSH_PRIVATE_KEY='+k.privateKey.export({format:'jwk'}).d)"`;
/** Whether these keys can sign wake-ups. Safe to show: never includes a key. */
function keyStatus(keys: { publicKey?: string; privateKey?: string; subject?: string; source?: PushKeys["source"] }):
  { state: "not_configured" | "live"; provider: "web_push"; detail: string } {
  const { publicKey, privateKey, subject } = keys;
  if (!publicKey || !privateKey || !subject)
    return { state: "not_configured", provider: "web_push", detail: publicKey && privateKey
      ? "Not configured: no contact for the push services. Set NEXUS_PUSH_SUBJECT, a sending address (NEXUS_MAIL_FROM) or an https BETTER_AUTH_URL."
      : "Not configured: this server has no phone alert keys (NEXUS_PUSH_PUBLIC_KEY, NEXUS_PUSH_PRIVATE_KEY, NEXUS_PUSH_SUBJECT)." };
  if (!validPair(publicKey, privateKey))
    return { state: "not_configured", provider: "web_push", detail: "Not configured: the phone alert keys are not a P-256 key pair in base64url." };
  if (!subjectPattern.test(subject))
    return { state: "not_configured", provider: "web_push", detail: "Not configured: NEXUS_PUSH_SUBJECT must be a mailto: address or an https: link." };
  return { state: "live", provider: "web_push", detail: keys.source === "stored"
    ? "Free browser push, with a key pair this server made and keeps itself. Wake-ups carry no content; phones fetch the alert from NEXUS."
    : "Free browser push. Wake-ups carry no content; phones fetch the alert from NEXUS." };
}
/** Whether the settings alone let this server send free Web Push wake-ups. Safe to show: never includes a key. */
export function pushStatus(env: Env = process.env) {
  return keyStatus(keysFrom(env));
}
/** The same for the keys this server actually uses (the settings, else its stored pair). Reads, never makes, a pair. */
export async function currentPushStatus({ pool = db, env = process.env }: { pool?: Queryable; env?: Env } = {}) {
  const keys = await resolvePushKeys({ pool, env, create: false }).catch(() => null);
  return keys ? keyStatus(keys) : pushStatus(env);
}

export const MAX_PUSH_ATTEMPTS = 5;
/** Seconds before the next try after the nth failed attempt: 30 s, 1 min, 2 min, 4 min (capped at an hour). */
export const pushBackoffSeconds = (attempt: number) => Math.min(30 * 2 ** Math.max(attempt - 1, 0), 3600);
/** A phone wake-up older than this is not sent any more: a late bus or SOS alert would only mislead. A notice or a reminder is
 * still true later the same day, so one written at night can go out in the morning. */
const freshFor = "CASE WHEN p.kind IN ('notice','fee','library_hold','loan_due','class','reminder') THEN interval '18 hours' ELSE interval '1 hour' END";
/** Kinds that can wait for the morning: `holdAtNight` keeps them queued from 21:00 to 07:00 college time. */
export const reminderKinds = ["fee", "library_hold", "loan_due"] as const satisfies readonly PushKind[];

const night = (institution: string) => `EXISTS (SELECT 1 FROM institution i WHERE i.id=${institution}
         AND extract(hour FROM clock_timestamp() AT TIME ZONE i.timezone) NOT BETWEEN 7 AND 20)`;
/** Two kinds keep the quiet hours (21:00 to 07:00 college time) in every pass. The one exception: a change to a class that starts before 10:00
 * the next morning may ring until 22:00 and from 06:00, because by 07:00 the student may be on the way to it. */
const quietNow = `(p.kind='reminder' AND ${night("p.institution_id")} OR p.kind='class' AND ${night("p.institution_id")} AND NOT EXISTS (
         SELECT 1 FROM institution qi JOIN class_session qs ON (qs.institution_id,qs.id)=(p.institution_id,p.session_id)
         CROSS JOIN LATERAL (SELECT clock_timestamp() AT TIME ZONE qi.timezone AS now) c
         WHERE qi.id=p.institution_id AND c.now::time>='06:00' AND c.now::time<'22:00'
           AND lower(qs.slot) AT TIME ZONE qi.timezone < (c.now-interval '7 hours')::date+1+time '10:00'))`;
/** An alert about a class or work that no longer helps: the class has started, was changed once more or is not this student's any more; the work
 * was handed in, is past its deadline or was taken back; the notice was withdrawn (its first words stand in the alert). False for every other kind. */
const pastUse = `(p.kind='class' AND NOT EXISTS (SELECT 1 FROM class_session us WHERE (us.institution_id,us.id)=(p.institution_id,p.session_id)
         AND us.state IN ('published','cancelled') AND lower(us.slot)>clock_timestamp()
         AND us.revision=p.session_revision+${handedOverSince("us", "p.session_revision")} AND ${batchVisible("us", "p.account_id")}
         AND EXISTS (SELECT 1 FROM roster ur WHERE (ur.institution_id,ur.offering_id,ur.account_id)=(us.institution_id,us.offering_id,p.account_id) AND ur.role='student' AND ur.ended_at IS NULL))
       OR p.kind='reminder' AND NOT EXISTS (SELECT 1 FROM assignment ua JOIN roster ur ON (ur.institution_id,ur.offering_id,ur.account_id)=(ua.institution_id,ua.offering_id,p.account_id)
           AND ur.role='student' AND ur.ended_at IS NULL
         WHERE (ua.institution_id,ua.id)=(p.institution_id,p.assignment_id) AND ua.published_at IS NOT NULL AND ua.deadline>clock_timestamp()
           AND NOT EXISTS (SELECT 1 FROM submission uw WHERE (uw.institution_id,uw.assignment_id,uw.student_id)=(ua.institution_id,ua.id,p.account_id)))
       OR p.kind='notice' AND EXISTS (SELECT 1 FROM notice un WHERE un.institution_id=p.institution_id AND un.id::text=substring(p.url from '#notice-(.+)$') AND un.published_at IS NULL))`;
/** What a worker pass on free hosting holds at night, and what it never sends (lib/cron-worker.ts says why). */
export const nightHeldKinds = ["notice", ...reminderKinds] as const satisfies readonly PushKind[];
export const neverHostedKinds = ["safety", "transport"] as const satisfies readonly PushKind[];
const list = (kinds: readonly string[]) => kinds.map(k => `'${k}'`).join(",");
const duePush = `p.phone_state IN ('waiting','failed') AND p.next_attempt_at<=clock_timestamp() AND (p.lease_until IS NULL OR p.lease_until<clock_timestamp())`;
const quickRecent = `${quickWindow("p.institution_id", "p.next_attempt_at")} AND p.kind NOT IN (${list(neverHostedKinds)})`;
/** Phone alerts a quick pass would send now (lib/quick-alerts.ts): recent, not a safety or transport-office alert, not held for the night. */
export const quickPush = `${duePush} AND ${quickRecent} AND NOT (p.kind IN (${list(nightHeldKinds)}) AND ${night("p.institution_id")}) AND NOT ${quietNow}`;

type Claimed = { institution_id: string; id: string; account_id: string; kind: PushKind; attempts: number; member: boolean; open: boolean; over: boolean };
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
 * or skipped. Gone subscriptions (404/410) are removed. `ids` limits the pass to those messages; `holdAtNight` leaves those
 * kinds waiting at night, so a nightly worker pass never wakes a sleeping member for a reminder. `leave` never claims those kinds.
 * `quick` looks at recent messages only and leaves every other row as it is. `parallel` members are woken at the same time; nobody new is
 * started after `until`, and what was not started is handed back untouched.
 */
export async function deliverPush({ pool = db, env = process.env, fetch: fetcher = fetch as unknown as Fetcher, limit = 50, leaseSeconds = 60, ids, holdAtNight = [], leave = [], quick = false, parallel = 1, until = Infinity }:
  { pool?: Queryable; env?: Env; fetch?: Fetcher; limit?: number; leaseSeconds?: number; ids?: string[]; holdAtNight?: readonly PushKind[]; leave?: readonly PushKind[];
    quick?: boolean; parallel?: number; until?: number } = {}): Promise<PushSummary> {
  const summary: PushSummary = { sent: 0, retried: 0, failed: 0, no_phone: 0, skipped: 0, muted: 0, woken: 0, gone: 0 };
  const only = ids ? [...new Set(ids)] : null;
  if (only && !only.length) return summary;
  const due = `${duePush} AND ($1::uuid[] IS NULL OR p.id = ANY($1))${quick ? ` AND ${quickRecent}` : ""}`;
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
  // The server's own settings may fall back to its stored pair; an explicit env (a test, a tool) is used as given.
  const keys = env === process.env ? await resolvePushKeys({ pool, env, create: false }).catch(() => null) : keysFrom(env);
  const configured = Boolean(keys) && keyStatus(keys!).state === "live";
  if (!configured) summary.skipped += await count(`UPDATE push_message p SET ${close("skipped", "not_configured")} WHERE ${due}`);
  if (!configured) return summary;

  const token = randomUUID();
  const { rows } = await pool.query<Claimed>(
    `WITH next AS (SELECT p.institution_id,p.id FROM push_message p WHERE ${due} AND NOT p.kind = ANY($6)
       AND NOT (p.kind = ANY($5) AND ${night("p.institution_id")}) AND NOT ${quietNow}
       ORDER BY p.next_attempt_at,p.id LIMIT $2 FOR UPDATE SKIP LOCKED)
     UPDATE push_message p SET attempts=least(p.attempts+1,10),lease_token=$4,lease_until=clock_timestamp()+make_interval(secs=>$3)
     FROM next WHERE (p.institution_id,p.id)=(next.institution_id,next.id)
     RETURNING p.institution_id,p.id::text,p.account_id,p.kind,p.attempts,
       -- Re-read at send time: still a current, unsuspended member, in the role the message is addressed to.
       (EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p.institution_id AND m.account_id=p.account_id AND m.ended_at IS NULL
         AND m.role=coalesce(substring(p.url from '[?&]role=([a-z_]+)'),m.role) AND ${notSuspendedSql("m.institution_id", "m.account_id")})
         -- A linked parent's bus alert (its link opens their guardian page) while they still hold a link at the college. The
         -- wake-up carries nothing; the phone gets the words only under the full link and grant check (takeAllPushMessages).
         OR (p.kind='bus' AND p.url LIKE '/guardian/%' AND EXISTS (SELECT 1 FROM guardian_link gl WHERE gl.institution_id=p.institution_id
           AND gl.guardian_id=p.account_id AND gl.ended_at IS NULL))) AS member,
       (p.case_id IS NULL OR EXISTS (SELECT 1 FROM case_record k WHERE k.institution_id=p.institution_id AND k.id=p.case_id
         AND k.kind='safety' AND k.state='open' AND k.assigned_to IS NULL)) AS open,
       -- A notice held for the morning may be past its last day by then: readers no longer see it, so the alert would open nothing.
       ${pastUse} OR p.kind='notice' AND EXISTS (SELECT 1 FROM notice n JOIN institution i ON i.id=n.institution_id WHERE n.institution_id=p.institution_id
         AND n.id::text=substring(p.url from '#notice-(.+)$') AND n.expires_on<(clock_timestamp() AT TIME ZONE i.timezone)::date) AS over`,
    [only, limit, leaseSeconds, token, holdAtNight, leave]);
  const record = async (claimed: Claimed[], sql: string, params: unknown[] = []) => claimed.length
    ? (await pool.query(`UPDATE push_message SET ${sql} WHERE institution_id=$1 AND id=ANY($2::uuid[]) AND lease_token=$3 AND phone_state IN ('waiting','failed')`,
      [claimed[0].institution_id, claimed.map(r => r.id), token, ...params])).rowCount ?? 0 : 0;

  const byMember = new Map<string, Claimed[]>();
  for (const row of rows) {
    if (!row.member || !row.open || row.over) {
      // The member left (or lost the addressed role), the safety report got an owner after it was queued, or the notice ended.
      summary.skipped += await record([row], close("skipped", !row.member ? "not_member" : row.over ? "expired" : "handled"));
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

  /** Wakes every phone of one member and says how each answered. No database transaction is open. */
  const wake = async (group: Claimed[]) => {
    const [{ institution_id: institution, account_id: account }] = group;
    // Stored before the allowlist existed: never contacted.
    const endpoints = subscriptions.filter(s => s.institution_id === institution && s.account_id === account && pushHostAllowed(s.endpoint)).map(s => s.endpoint);
    const results: { wake: Wake; category: string | null }[] = [];
    for (const endpoint of endpoints) {
      try {
        const response = await fetcher(endpoint, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000), headers: {
          Authorization: vapidAuthorization(endpoint, keys!), TTL: group.some(r => r.kind !== "bus") ? "3600" : "300", Urgency: "high", "Content-Length": "0" } });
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
    return { group, results };
  };
  const settle = async ({ group, results }: Awaited<ReturnType<typeof wake>>) => {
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
  };
  for (let at = 0; at < groups.length; at += parallel) {
    if (Date.now() >= until) {
      const rest = groups.slice(at).flat();
      for (const college of new Set(rest.map(r => r.institution_id)))
        await record(rest.filter(r => r.institution_id === college), "attempts=greatest(attempts-1,0),lease_until=NULL,lease_token=NULL");
      break;
    }
    for (const done of await Promise.all(groups.slice(at, at + parallel).map(wake))) await settle(done);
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
      -- Another alert woke the phone: a class change or a reminder that is held for the night stays held, and one that no longer helps is not shown.
      AND NOT ${quietNow} AND NOT ${pastUse}
      AND (EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p.institution_id AND m.account_id=$1 AND m.ended_at IS NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")}
        -- A notice addressed to one role (its link names it) is delivered only while that role is still held.
        AND m.role=coalesce(substring(p.url from '[?&]role=([a-z_]+)'),m.role))
        -- A linked parent's bus alert, while the link and its transport grant hold.
        OR (p.kind='bus' AND p.url LIKE '/guardian/%' AND ${guardianTransportSql("p.institution_id", "$1")}))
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
