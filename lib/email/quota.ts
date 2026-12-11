import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "../db";
import { ChannelError, type Env } from "../channel-transport";

// AD-002 and AD-023: the deployment's email allowance (db/820). Resend's free plan allows 100 emails a day and 3,000 a
// month for the whole account, and counts the day as a UTC calendar day; NEXUS counts the same way, and counts a month as a
// UTC calendar month (Resend does not say when a free account's month resets). Sign-in codes come first: staff emails
// always leave NEXUS_MAIL_SIGNIN_RESERVE emails of the day and of the month for sign-in codes, and wait in the outbox,
// oldest first, when their share is used up. Nothing here sees a recipient, a subject or a body.

export type MailKind = "sign_in" | "staff";
export type MailCaps = { daily: number; monthly: number; reserve: number };
export type MailLimit = "day" | "month";
export type Slot = { ok: true; day: string | null } | { ok: false; reason: MailLimit };
type Store = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export const DEFAULT_DAILY_CAP = 100;
export const DEFAULT_MONTHLY_CAP = 3000;
export const DEFAULT_SIGNIN_RESERVE = 30;
// Gmail (personal account, SMTP): about 500 recipients a day. NEXUS stops at 400 to keep a margin for the founder's own mail.
export const GMAIL_DAILY_CAP = 400;
export const GMAIL_MONTHLY_CAP = 12000;

const set = (value: string | undefined) => value !== undefined && value.trim() !== "";
/** A whole number from env, or the default when the value is missing or not a usable number (a typo never lifts a cap). */
function whole(value: string | undefined, fallback: number, min: number) {
  if (!set(value) || !/^\d{1,7}$/.test(value!.trim())) return fallback;
  const n = Number(value!.trim());
  return n >= min ? n : fallback;
}

/**
 * The caps this server enforces, or null when none apply. Caps apply whenever email goes through Resend or Gmail, and to the
 * console adapter only when one of the three settings is set, so local development and tests are unaffected by default.
 */
export function mailCaps(env: Env = process.env): MailCaps | null {
  const provider = (env.NEXUS_MAIL_PROVIDER ?? "console").trim() || "console";
  const capped = provider === "resend" || provider === "gmail";
  if (!capped && !set(env.NEXUS_MAIL_DAILY_CAP) && !set(env.NEXUS_MAIL_MONTHLY_CAP) && !set(env.NEXUS_MAIL_SIGNIN_RESERVE)) return null;
  const gmail = provider === "gmail";
  const daily = whole(env.NEXUS_MAIL_DAILY_CAP, gmail ? GMAIL_DAILY_CAP : DEFAULT_DAILY_CAP, 1);
  const monthly = whole(env.NEXUS_MAIL_MONTHLY_CAP, gmail ? GMAIL_MONTHLY_CAP : DEFAULT_MONTHLY_CAP, 1);
  const reserve = Math.min(whole(env.NEXUS_MAIL_SIGNIN_RESERVE, DEFAULT_SIGNIN_RESERVE, 0), daily, monthly);
  return { daily, monthly, reserve };
}

const isoDay = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);

/** Take one email from the allowance, atomically across every worker and web server (db/820 locks the counter rows). */
export async function takeMail(kind: MailKind, { env = process.env as Env, store = db as Store }: { env?: Env; store?: Store } = {}): Promise<Slot> {
  const caps = mailCaps(env);
  if (!caps) return { ok: true, day: null };
  const { rows: [row] } = await store.query("SELECT allowed,reason,counted_on::text AS counted_on FROM mail_quota_take($1,$2,$3,$4)",
    [kind, caps.daily, caps.monthly, caps.reserve]) as { rows: { allowed: boolean; reason: MailLimit | null; counted_on: string }[] };
  if (row.allowed) return { ok: true, day: isoDay(row.counted_on) };
  await noticeOffice(row.reason ?? "day", store);
  return { ok: false, reason: row.reason ?? "day" };
}

/** Give a counted email back on the day it was counted. Does nothing when no cap applied. */
export async function returnMail(kind: MailKind, day: string | null, { store = db as Store }: { store?: Store } = {}) {
  if (day) await store.query("SELECT mail_quota_give($1,$2::date)", [kind, day]);
}

/** True when the provider certainly did not take the message, so it does not count. A timeout or network error might have. */
export const notTaken = (error: unknown) => error instanceof ChannelError && !["timeout", "network"].includes(error.category);

/** The office's in-app notice that email is at its limit: at most once per college per UTC day (db/820). */
export async function noticeOffice(reason: MailLimit, store: Store = db) {
  await store.query("SELECT mail_limit_notify($1)", [reason]).catch(error =>
    console.error("Email limit notice failed", { code: (error as { code?: string }).code ?? "unknown" }));
}

export type MailUsage = { signIn: number; staff: number; total: number };
/** Today's and this month's counts (UTC), all kinds, for the whole deployment. */
export async function mailUsage(store: Store = db): Promise<{ today: MailUsage; month: MailUsage }> {
  const { rows } = await store.query(`SELECT period,sign_in,staff FROM mail_quota
    WHERE (period='day' AND starts=(clock_timestamp() AT TIME ZONE 'UTC')::date)
       OR (period='month' AND starts=date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date)`) as { rows: { period: string; sign_in: number; staff: number }[] };
  const of = (period: string): MailUsage => {
    const row = rows.find(r => r.period === period);
    return { signIn: row?.sign_in ?? 0, staff: row?.staff ?? 0, total: (row?.sign_in ?? 0) + (row?.staff ?? 0) };
  };
  return { today: of("day"), month: of("month") };
}

/** How many more emails of this kind fit right now, and which limit binds when none does. Infinity when no cap applies. */
export async function mailRoom(kind: MailKind, { env = process.env as Env, store = db as Store }: { env?: Env; store?: Store } = {}) {
  const caps = mailCaps(env);
  if (!caps) return { room: Infinity, limit: null as MailLimit | null };
  const { today, month } = await mailUsage(store);
  const keep = kind === "staff" ? caps.reserve : 0;
  const day = Math.max(caps.daily - keep - today.total, 0), monthly = Math.max(caps.monthly - keep - month.total, 0);
  return { room: Math.min(day, monthly), limit: (day === 0 ? "day" : monthly === 0 ? "month" : null) as MailLimit | null };
}

/** The next reset of the daily count: midnight UTC. */
export function nextReset(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

// ---- Sign-in codes ----
// The sign-in page reserves its email before asking the auth library for a code, so a person at the limit is told so
// plainly instead of waiting for a code that never comes (the library swallows errors from the code sender). The code
// sender (lib/auth.ts) claims that reservation, or takes its own when it is called from anywhere else.

type Ticket = { day: string | null; claimed: boolean };
const tickets = new AsyncLocalStorage<Ticket>();

/** Run `send` with one sign-in email reserved. The reservation is given back if the code sender never claimed it. */
export async function withSignInAllowance<T>(send: () => Promise<T>, options: { env?: Env; store?: Store } = {}):
  Promise<{ refused: MailLimit } | { refused: null; value: T }> {
  const slot = await takeMail("sign_in", options);
  if (!slot.ok) return { refused: slot.reason };
  const ticket: Ticket = { day: slot.day, claimed: false };
  try {
    return { refused: null, value: await tickets.run(ticket, send) };
  } finally {
    if (!ticket.claimed) await returnMail("sign_in", ticket.day, options).catch(() => undefined);
  }
}

/**
 * For the code sender: the reservation made by withSignInAllowance (claimed at once, before any await, so it is never
 * given back twice), or a new one. Give it back with returnMail when no email is sent after all.
 */
export function claimSignInSlot(options: { env?: Env; store?: Store } = {}): Promise<Slot> {
  const ticket = tickets.getStore();
  if (ticket && !ticket.claimed) {
    ticket.claimed = true;
    return Promise.resolve({ ok: true, day: ticket.day });
  }
  return takeMail("sign_in", options);
}

/** What the sign-in page says when no code could be sent because email is at its limit. */
export const signInLimitMessage = (reason: MailLimit) => reason === "day"
  ? "Email is at today's limit, so no code was sent. Sign in with your password, try again after 5:30 AM India time, or ask the college office."
  : "Email is at this month's limit, so no code was sent. Sign in with your password, or ask the college office.";
