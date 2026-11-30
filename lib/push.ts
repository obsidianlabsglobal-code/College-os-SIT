import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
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

export type PushKind = "bus" | "transport";
export type PushNote = { title: string; body: string; url: string; kind?: PushKind };
type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; redirect: "manual"; signal: AbortSignal }) => Promise<{ status: number }>;

/** Queue a message for each account and wake their phones. Callers decide who may receive it (e.g. riders of one route).
 * Returns how many phones were woken. Members who muted this kind for phones are not woken (the insert trigger records
 * them as muted). Each message records the outcome: sent, failed, or no phone set up. Gone subscriptions (404/410) are
 * removed; other failures leave the message unread in NEXUS. */
export async function sendPush(institution: string, accounts: string[], note: PushNote, fetcher: Fetcher = fetch as unknown as Fetcher) {
  const message = z.object({ title: z.string().trim().min(1).max(120), body: z.string().max(300), url: z.string().regex(/^\/[^/]/).max(300),
    kind: z.enum(["bus", "transport"]).default("transport") }).parse(note);
  if (!accounts.length) return 0;
  const queued = (await db.query<{ id: string; account_id: string; phone_state: string }>(`INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
    SELECT $1,a,$3,$4,$5,$6 FROM unnest($2::text[]) a RETURNING id,account_id,phone_state`,
    [institution, accounts, message.title, message.body, message.url, message.kind])).rows.filter(r => r.phone_state !== "muted");
  if (!queued.length) return 0;
  const outcome = new Map<string, "sent" | "failed" | "no_phone">(queued.map(r => [r.account_id, "no_phone"]));
  let woken = 0;
  if (pushPublicKey()) {
    const { rows } = await db.query<{ account_id: string; endpoint: string }>(
      "SELECT account_id,endpoint FROM push_subscription WHERE institution_id=$1 AND account_id=ANY($2)", [institution, [...outcome.keys()]]);
    for (const row of rows) {
      if (!pushHostAllowed(row.endpoint)) continue;  // stored before the allowlist existed: never contacted
      if (outcome.get(row.account_id) === "no_phone") outcome.set(row.account_id, "failed");
      try {
        const response = await fetcher(row.endpoint, { method: "POST", headers: { Authorization: vapidAuthorization(row.endpoint), TTL: "300", Urgency: "high", "Content-Length": "0" },
          redirect: "manual", signal: AbortSignal.timeout(5000) });
        if (response.status === 404 || response.status === 410) await db.query("DELETE FROM push_subscription WHERE institution_id=$1 AND account_id=$2 AND endpoint=$3",
          [institution, row.account_id, row.endpoint]);
        else if (response.status < 300) { woken++; outcome.set(row.account_id, "sent"); }
      } catch { /* network failure: the message stays unread for the in-app view */ }
    }
  }
  await db.query(`UPDATE push_message p SET phone_state=o.state,phone_attempted_at=clock_timestamp()
    FROM unnest($2::uuid[],$3::text[]) AS o(id,state) WHERE p.institution_id=$1 AND p.id=o.id AND p.phone_state='waiting'`,
    [institution, queued.map(r => r.id), queued.map(r => outcome.get(r.account_id)!)]);
  return woken;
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

export type PhoneDelivery = { id: string; kind: PushKind; title: string; url: string; created_at: Date; phone_state: "waiting" | "sent" | "failed" | "no_phone" | "muted";
  phone_attempted_at: Date | null; fetched_at: Date | null };
/** SL-011: the member's own phone messages in this workspace (latest first): what was queued and what happened on the phone.
 * A message addressed to another of the member's roles (its link names the role) is not shown here. */
export async function phoneHistory(scope: Scope, limit = 50) {
  return (await db.query<PhoneDelivery>(`SELECT p.id,p.kind,p.title,p.url,p.created_at,p.phone_state,p.phone_attempted_at,p.fetched_at FROM push_message p
    WHERE p.institution_id=$1 AND p.account_id=$2 AND coalesce(substring(p.url from '[?&]role=([a-z_]+)'),$3)=$3
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY p.created_at DESC LIMIT $4`, [scope.institution, scope.account, scope.role, Math.min(Math.max(1, Math.trunc(limit)), 100)])).rows;
}
