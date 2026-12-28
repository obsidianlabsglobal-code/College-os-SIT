import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { ChannelError, type Env, type FetchLike } from "./channel-transport";
import { mailStatus, sendMail } from "./email";
import { mailCaps, mailRoom, mailUsage, nextReset, noticeOffice, notTaken, returnMail, takeMail, type MailLimit } from "./email/quota";
import { e164, sendSms, smsStatus } from "./sms";
import { currentPushStatus, pushStatus } from "./push";
import { heldCase, quickWindow } from "./quick-alerts-sql";
import type { Scope } from "./scope";

// AD-023 and OP-011: the worker step that sends staff email and the safety text page. The notification trigger
// (db/665) already captured each destination, so this step reads only channel_delivery, channel_setting, membership and
// case_record. Each row is claimed with FOR UPDATE SKIP LOCKED under a lease in one short statement, sent with no
// transaction open, then recorded as sent, retried with backoff, dead after five tries, or skipped. A finished row keeps
// no destination or message. In-app delivery and read acknowledgement are unchanged.

export const MAX_DELIVERY_ATTEMPTS = 5;
/** Seconds before the next try after the nth failed attempt: 30 s, 1 min, 2 min, 4 min (capped at an hour). */
export const deliveryBackoffSeconds = (attempt: number) => Math.min(30 * 2 ** Math.max(attempt - 1, 0), 3600);

type Claimed = { institution_id: string; id: string; channel: "email" | "sms"; destination: string; message: string; attempts: number;
  lease_token: string; staff: boolean; open: boolean; next_attempt_at: Date };
type Outcome = "sent" | "retried" | "dead" | "skipped" | "fenced";

const dueNow = `((d.state IN ('queued','failed') AND d.next_attempt_at<=clock_timestamp()) OR (d.state='sending' AND d.lease_until<clock_timestamp()))`;
/** The staff emails a quick pass sends (lib/quick-alerts.ts): recent, never a safety page and nothing about a safety or transport report. */
export const quickMail = `${dueNow} AND d.purpose='staff_update' AND ${quickWindow("d.institution_id", "d.next_attempt_at")} AND NOT ${heldCase("d.institution_id", "d.entity_id")}`;
const finish = "destination=NULL,message=NULL,lease_until=NULL,lease_token=NULL,finished_at=clock_timestamp()";

function appLink(env: Env) {
  try {
    const url = new URL(env.BETTER_AUTH_URL ?? "");
    return url.protocol === "https:" || url.protocol === "http:" ? `${url.origin}/notifications` : null;
  } catch { return null; }
}
// The stored message is the in-app title, which by design carries no case or request contents.
const emailText = (message: string, link: string | null) => `${message}\n\nOpen NEXUS to see it and mark it read${link ? `: ${link}` : "."}\n` +
  "The details stay in NEXUS; this email only tells you something is waiting.\n\n" +
  "You get this because your college switched on staff email updates. Muting this kind of update in NEXUS settings stops these emails too.";
const smsText = (message: string) => `NEXUS safety alert: ${message}. Open NEXUS to assign an owner.`;

/**
 * One delivery pass. `pool` is the worker's least-privilege connection in production (scripts/worker.ts); tests pass the
 * nexus_worker pool to prove its grants. `quick` handles recent staff email only and leaves every other row as it is. `fetch` and `env` are injectable so tests never reach a provider.
 */
export async function deliverChannels({ pool = db as Pick<Pool, "query">, env = process.env as Env, fetch, limit = 20, leaseSeconds = 60, quick = false }:
  { pool?: Pick<Pool, "query">; env?: Env; fetch?: FetchLike; limit?: number; leaseSeconds?: number; quick?: boolean } = {}) {
  const due = quick ? quickMail : dueNow;
  const summary: Record<Outcome, number> = { sent: 0, retried: 0, dead: 0, skipped: 0, fenced: 0 };
  const mail = mailStatus(env), sms = smsStatus(env);

  // Nothing waits holding a destination for a channel the college switched off or this server cannot send.
  summary.skipped += (await pool.query(`UPDATE channel_delivery d SET state='skipped',error_category='switched_off',${finish}
    WHERE ${due} AND NOT EXISTS (SELECT 1 FROM channel_setting s WHERE s.institution_id=d.institution_id
      AND CASE d.channel WHEN 'email' THEN s.staff_email ELSE s.safety_sms END)`)).rowCount ?? 0;
  const unconfigured = [...(mail.state === "not_configured" ? ["email"] : []), ...(sms.state === "not_configured" ? ["sms"] : [])];
  if (unconfigured.length) summary.skipped += (await pool.query(
    `UPDATE channel_delivery d SET state='skipped',error_category='not_configured',${finish} WHERE ${due} AND d.channel = ANY($1)`, [unconfigured])).rowCount ?? 0;
  // A worker that stopped mid-send may already have handed the message over. Only Resend takes an idempotency key that
  // makes a second try safe; for any other provider the row is closed as dead rather than risk a duplicate text or email.
  summary.dead += (await pool.query(`UPDATE channel_delivery d SET state='dead',error_category='outcome_unknown',${finish}
    WHERE ${due} AND d.state='sending' AND NOT (d.channel='email' AND $1)`, [mail.provider === "resend"])).rowCount ?? 0;

  // AD-023: staff email shares the deployment's email allowance with sign-in codes (lib/email/quota.ts) and always leaves
  // the sign-in reserve. When the staff share is used up, email rows are not claimed at all: they stay queued exactly as
  // they are (no attempt counted, no failure, same backoff) and go out oldest first once the UTC day or month resets.
  const room = mail.state === "not_configured" ? { room: Infinity, limit: null } : await mailRoom("staff", { env, store: pool });
  const held = room.room === 0 ? ["email"] : [];
  if (held.length && (await pool.query(`SELECT 1 FROM channel_delivery d WHERE ${due} AND d.channel='email' LIMIT 1`)).rowCount)
    await noticeOffice(room.limit ?? "day", pool);

  const { rows } = await pool.query<Claimed>(
    `WITH next AS (SELECT d.institution_id,d.id FROM channel_delivery d WHERE ${due} AND d.channel = ANY($3)
       AND (d.state<>'sending' OR (d.channel='email' AND $4)) ORDER BY d.next_attempt_at,d.id LIMIT $1 FOR UPDATE SKIP LOCKED)
     UPDATE channel_delivery d SET state='sending',attempts=d.attempts+1,lease_token=gen_random_uuid(),
       lease_until=clock_timestamp()+make_interval(secs=>$2)
     FROM next WHERE (d.institution_id,d.id)=(next.institution_id,next.id)
     RETURNING d.institution_id,d.id::text,d.channel,d.destination,d.message,d.attempts,d.lease_token,d.next_attempt_at,
       EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=d.institution_id AND m.account_id=d.recipient_id AND m.ended_at IS NULL
         AND m.role = ANY(CASE d.purpose WHEN 'safety_page' THEN ARRAY['admin','principal'] ELSE ARRAY['admin','principal','hod','faculty'] END)) AS staff,
       d.purpose<>'safety_page' OR EXISTS (SELECT 1 FROM case_record k WHERE k.institution_id=d.institution_id AND k.id=d.entity_id
         AND k.kind='safety' AND k.state='open' AND k.assigned_to IS NULL) AS open`,
    [limit, leaseSeconds, ["email", "sms"].filter(c => !unconfigured.includes(c) && !held.includes(c)), mail.provider === "resend"]);
  // Oldest first, so when only part of the allowance is left the earliest waiting emails take it.
  rows.sort((a, b) => +a.next_attempt_at - +b.next_attempt_at || Number(a.id) - Number(b.id));

  const link = appLink(env);
  for (const row of rows) {
    const fence = [row.institution_id, row.id, row.lease_token];
    const record = async (sql: string, params: unknown[] = []) =>
      ((await pool.query(`UPDATE channel_delivery SET ${sql} WHERE institution_id=$1 AND id=$2 AND lease_token=$3 AND state='sending'`, [...fence, ...params])).rowCount ?? 0) > 0;
    let outcome: Outcome;
    if (!row.staff || !row.open) {
      // Re-read at send time: the person left the staff, or the safety report got an owner after it was queued.
      outcome = await record(`state='skipped',error_category=$4,${finish}`, [row.staff ? "handled" : "not_staff"]) ? "skipped" : "fenced";
    } else {
      const slot = row.channel === "email" ? await takeMail("staff", { env, store: pool }) : { ok: true as const, day: null };
      if (!slot.ok) {
        // Another worker took the last of the allowance first: put the row back untouched (this claim is not an attempt).
        await record(`state=CASE WHEN attempts<=1 THEN 'queued' ELSE 'failed' END,attempts=attempts-1,lease_until=NULL,lease_token=NULL`);
        continue;
      }
      try {
        const sent = row.channel === "email"
          ? await sendMail({ to: row.destination, subject: row.message, text: emailText(row.message, link) },
            { env, fetch, store: pool, idempotencyKey: `nexus-delivery-${row.institution_id}-${row.id}` })
          : await sendSms({ to: e164(row.destination) ?? "", body: smsText(row.message) }, { env, fetch, store: pool });
        outcome = await record(`state='sent',provider=$4,provider_message_id=$5,error_category=NULL,${finish}`, [sent.provider, sent.id]) ? "sent" : "fenced";
      } catch (error) {
        if (row.channel === "email" && notTaken(error)) await returnMail("staff", slot.day, { store: pool });
        const failure = error instanceof ChannelError ? error : null;
        const category = failure?.category ?? "internal";
        const retry = (failure ? failure.retryable : true) && row.attempts < MAX_DELIVERY_ATTEMPTS;
        outcome = retry
          ? (await record(`state='failed',error_category=$4,lease_until=NULL,lease_token=NULL,next_attempt_at=clock_timestamp()+make_interval(secs=>$5)`,
            [category, deliveryBackoffSeconds(row.attempts)]) ? "retried" : "fenced")
          : (await record(`state='dead',error_category=$4,${finish}`, [category]) ? "dead" : "fenced");
        if (!failure) console.error("Channel delivery failed", { code: (error as { code?: string }).code ?? "unknown" });
      }
    }
    summary[outcome]++;
  }
  return summary;
}

// ---- Office settings and read model ----

async function requireOffice(client: PoolClient, current: Scope) {
  if (current.role !== "admin") throw new WorkflowError("This action is unavailable.");
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
    [current.institution, current.account]);
  if (!rowCount) throw new WorkflowError("This action is unavailable.");
}

// webPush is optional so a caller that only changes email and SMS keeps the phone alert switch as it is.
const settingInput = z.object({ staffEmail: z.boolean(), safetySms: z.boolean(), webPush: z.boolean().optional() });

/** Office only. Switching a channel off also closes its waiting deliveries, so no destination is kept for them. */
export async function setChannels(current: Scope, raw: unknown) {
  const input = settingInput.parse(raw);
  await transaction(async client => {
    await requireOffice(client, current);
    const { rows: [saved] } = await client.query<{ web_push: boolean }>(`INSERT INTO channel_setting (institution_id,staff_email,safety_sms,web_push,changed_by)
      VALUES ($1,$2,$3,coalesce($5,true),$4)
      ON CONFLICT (institution_id) DO UPDATE SET staff_email=EXCLUDED.staff_email,safety_sms=EXCLUDED.safety_sms,
        web_push=coalesce($5,channel_setting.web_push),changed_by=EXCLUDED.changed_by,changed_at=clock_timestamp() RETURNING web_push`,
      [current.institution, input.staffEmail, input.safetySms, current.account, input.webPush ?? null]);
    const off = [...(input.staffEmail ? [] : ["email"]), ...(input.safetySms ? [] : ["sms"])];
    if (off.length) await client.query(`UPDATE channel_delivery SET state='skipped',error_category='switched_off',${finish}
      WHERE institution_id=$1 AND channel = ANY($2) AND state IN ('queued','failed')`, [current.institution, off]);
    // Phone wake-ups not yet sent are closed too; the messages stay readable in the app.
    if (!saved.web_push) await client.query(`UPDATE push_message SET phone_state='skipped',error_category='switched_off',next_attempt_at=NULL,
      lease_until=NULL,lease_token=NULL WHERE institution_id=$1 AND phone_state IN ('waiting','failed') AND next_attempt_at IS NOT NULL`, [current.institution]);
    // Metadata only: which channels are on.
    await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) VALUES ($1,$2,$1,'channels.changed',$3)",
      [current.institution, current.account,
        `staff_email=${input.staffEmail ? "on" : "off"};safety_sms=${input.safetySms ? "on" : "off"}${input.webPush === undefined ? "" : `;web_push=${saved.web_push ? "on" : "off"}`}`]);
  });
}

export type ChannelCounts = Record<"waiting" | "sent" | "failed" | "skipped", number>;
export type PushCounts = ChannelCounts & { no_phone: number; muted: number };
/** Roles shown in the subscribed-member counts, in this order. */
export const pushRoles = ["student", "faculty", "hod", "admin", "principal", "transport", "driver"] as const;

/** Office only: the three switches, each provider's status, delivery counts for the last 7 days and the latest problems.
 * For phone alerts also: how many current members of each role have a phone set up, and the latest wake-ups (kind,
 * outcome and time only; never a member, a title, an endpoint or a key). */
export async function channelOverview(current: Scope, env: Env = process.env) {
  if (current.role !== "admin") return null;
  const params = [current.institution, current.account];
  const office = "EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role='admin' AND a.ended_at IS NULL)";
  const [setting, counts, problems, paging, pushCounts, pushProblems, subscribed, recent] = await Promise.all([
    db.query<{ staff_email: boolean; safety_sms: boolean; web_push: boolean; changed_by: string | null; changed_at: Date | null }>(
      `SELECT coalesce(s.staff_email,false) AS staff_email,coalesce(s.safety_sms,false) AS safety_sms,coalesce(s.web_push,true) AS web_push,
         u.name AS changed_by,s.changed_at
       FROM (SELECT 1) one LEFT JOIN channel_setting s ON s.institution_id=$1 LEFT JOIN "user" u ON u.id=s.changed_by WHERE ${office}`, params),
    db.query<{ channel: "email" | "sms"; waiting: number; sent: number; failed: number; skipped: number }>(
      `SELECT d.channel,count(*) FILTER (WHERE d.state IN ('queued','sending','failed'))::int AS waiting,count(*) FILTER (WHERE d.state='sent')::int AS sent,
         count(*) FILTER (WHERE d.state='dead')::int AS failed,count(*) FILTER (WHERE d.state='skipped')::int AS skipped
       FROM channel_delivery d WHERE d.institution_id=$1 AND d.created_at>clock_timestamp()-interval '7 days' AND ${office} GROUP BY d.channel`, params),
    db.query<{ channel: "email" | "sms" | "push"; error_category: string; n: number }>(
      `SELECT d.channel,d.error_category,count(*)::int AS n FROM channel_delivery d
       WHERE d.institution_id=$1 AND d.created_at>clock_timestamp()-interval '7 days' AND d.state IN ('dead','skipped','failed') AND d.error_category IS NOT NULL
         AND ${office} GROUP BY d.channel,d.error_category ORDER BY n DESC,d.channel,d.error_category LIMIT 10`, params),
    // Who a safety page would reach: current office and principal accounts, and how many have a +country number on file.
    db.query<{ phone: string | null; push: boolean }>(
      `SELECT p.phone,EXISTS (SELECT 1 FROM push_subscription s WHERE s.institution_id=$1 AND s.account_id=m.account_id) AS push
       FROM (SELECT DISTINCT account_id FROM membership WHERE institution_id=$1 AND role IN ('admin','principal') AND ended_at IS NULL) m
       LEFT JOIN person_detail p ON p.institution_id=$1 AND p.account_id=m.account_id WHERE ${office}`, params),
    db.query<PushCounts & { last_sent: Date | null; last_failed: Date | null }>(
      `SELECT max(p.phone_attempted_at) FILTER (WHERE p.phone_state='sent') AS last_sent,
         max(p.phone_attempted_at) FILTER (WHERE p.phone_state='failed') AS last_failed,count(*) FILTER (WHERE p.phone_state IN ('waiting','failed') AND p.next_attempt_at IS NOT NULL)::int AS waiting,
         count(*) FILTER (WHERE p.phone_state='sent')::int AS sent,
         count(*) FILTER (WHERE p.phone_state='failed' AND p.next_attempt_at IS NULL)::int AS failed,
         count(*) FILTER (WHERE p.phone_state='skipped')::int AS skipped,count(*) FILTER (WHERE p.phone_state='no_phone')::int AS no_phone,
         count(*) FILTER (WHERE p.phone_state='muted')::int AS muted
       FROM push_message p WHERE p.institution_id=$1 AND p.created_at>clock_timestamp()-interval '7 days' AND ${office}`, params),
    db.query<{ error_category: string; n: number }>(
      `SELECT p.error_category,count(*)::int AS n FROM push_message p WHERE p.institution_id=$1 AND p.created_at>clock_timestamp()-interval '7 days'
         AND p.phone_state IN ('failed','skipped') AND p.error_category IS NOT NULL AND ${office}
       GROUP BY p.error_category ORDER BY n DESC,p.error_category LIMIT 10`, params),
    // Current members with at least one phone set up, by role (a member with two roles counts in each).
    db.query<{ role: string; n: number }>(
      `SELECT m.role,count(DISTINCT m.account_id)::int AS n FROM membership m
       WHERE m.institution_id=$1 AND m.ended_at IS NULL AND EXISTS (SELECT 1 FROM push_subscription s WHERE s.institution_id=$1 AND s.account_id=m.account_id)
         AND ${office} GROUP BY m.role`, params),
    db.query<{ kind: "bus" | "transport" | "safety"; phone_state: string; retrying: boolean; at: Date }>(
      `SELECT p.kind,p.phone_state,(p.phone_state='failed' AND p.next_attempt_at IS NOT NULL) AS retrying,p.phone_attempted_at AS at FROM push_message p
       WHERE p.institution_id=$1 AND p.phone_attempted_at IS NOT NULL AND p.created_at>clock_timestamp()-interval '7 days' AND ${office}
       ORDER BY p.phone_attempted_at DESC,p.id LIMIT 5`, params),
  ]);
  if (!setting.rows[0]) return null;
  const allowance = await emailAllowance(current.institution, env);
  const empty: ChannelCounts = { waiting: 0, sent: 0, failed: 0, skipped: 0 };
  const of = (channel: "email" | "sms") => { const row = counts.rows.find(r => r.channel === channel); return row ? { waiting: row.waiting, sent: row.sent, failed: row.failed, skipped: row.skipped } : empty; };
  const { last_sent: lastSent = null, last_failed: lastFailed = null, ...pushTotals } = pushCounts.rows[0] ?? {} as Partial<(typeof pushCounts.rows)[number]>;
  const perRole = pushRoles.map(role => ({ role, members: subscribed.rows.find(r => r.role === role)?.n ?? 0 }));
  return { setting: setting.rows[0], email: { status: mailStatus(env), counts: of("email") }, sms: { status: smsStatus(env), counts: of("sms") },
    push: { status: env === process.env ? await currentPushStatus() : pushStatus(env), counts: Object.assign({ ...empty, no_phone: 0, muted: 0 }, pushTotals) as PushCounts, subscribed: perRole, recent: recent.rows,
      lastSent, lastFailed, safetyReach: paging.rows.filter(r => r.push).length },
    problems: [...problems.rows, ...pushProblems.rows.map(r => ({ channel: "push" as const, ...r }))].sort((a, b) => b.n - a.n).slice(0, 12),
    paging: { people: paging.rows.length, withPhone: paging.rows.filter(r => e164(r.phone)).length }, allowance };
}

export type AllowanceLevel = "ok" | "warning" | "staff_paused" | "reached";
/** Share of a cap at which the office is warned. */
export const ALLOWANCE_WARNING = 0.8;

/**
 * The deployment's email allowance as the office sees it (called only after the office check above): today's and this
 * month's counts against the caps (UTC), how many of this college's staff emails wait for the next reset, and a level:
 * warning from 80% of either cap, staff_paused once staff email has used its share (the rest is kept for sign-in codes),
 * reached at either cap. The counts are the whole server's, because the provider account is shared; they carry no names.
 */
async function emailAllowance(institution: string, env: Env) {
  const caps = mailCaps(env);
  if (!caps || mailStatus(env).state === "not_configured") return null;
  const [usage, room, waiting] = await Promise.all([mailUsage(), mailRoom("staff", { env }),
    db.query<{ n: number }>("SELECT count(*)::int AS n FROM channel_delivery WHERE institution_id=$1 AND channel='email' AND state IN ('queued','sending','failed')",
      [institution])]);
  const reached: MailLimit | null = usage.today.total >= caps.daily ? "day" : usage.month.total >= caps.monthly ? "month" : null;
  const level: AllowanceLevel = reached ? "reached" : room.room === 0 ? "staff_paused"
    : usage.today.total >= caps.daily * ALLOWANCE_WARNING || usage.month.total >= caps.monthly * ALLOWANCE_WARNING ? "warning" : "ok";
  const pending = waiting.rows[0].n;
  return { caps, today: usage.today, month: usage.month, level, limit: reached ?? room.limit,
    waitingForReset: Math.max(pending - (Number.isFinite(room.room) ? room.room : pending), 0), resetsAt: nextReset() };
}
