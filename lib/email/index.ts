import { db } from "../db";
import { ChannelError, localOrFictional, post, providerId, type ChannelStatus, type Env, type FetchLike } from "../channel-transport";

// One mail adapter for the app, chosen only by environment variables:
//   console (default): stores the message in dev_mailbox for local use and tests. Allowed only against a local database
//     or the fictional pilot, never a real deployment.
//   resend: NEXUS_MAIL_PROVIDER=resend with RESEND_API_KEY and NEXUS_MAIL_FROM. One HTTPS call per message.
// Anything else, or a provider missing a setting, is "not configured" and sending refuses rather than silently dropping
// sign-in codes. Nothing here logs a recipient, a subject or a body: sign-in subjects carry the one-time code.
export type Mail = { to: string; subject: string; text: string };
export type MailOptions = { env?: Env; fetch?: FetchLike; timeoutMs?: number; idempotencyKey?: string;
  /** Where the console adapter stores the message (the worker passes its own connection). */
  store?: { query: (sql: string, params?: unknown[]) => Promise<unknown> } };
export type MailResult = { provider: "console" | "resend"; id: string | null };

const RESEND_URL = "https://api.resend.com/emails";
const address = /^[^\s@<>,;"()]+@[^\s@<>,;"()]+\.[^\s@<>,;"()]+$/;
const fromPattern = /^(?:[^<>\r\n"@]{1,80} <([^<>\s]+)>|([^<>\s]+))$/;

/** The sending address in NEXUS_MAIL_FROM, as "noreply@college.example" or "NEXUS <noreply@college.example>". */
function sender(env: Env) {
  const match = (env.NEXUS_MAIL_FROM ?? "").trim().match(fromPattern);
  const mail = match?.[1] ?? match?.[2];
  return mail && address.test(mail) && mail.length <= 254 ? mail : null;
}

/** Which mail provider this environment uses and whether it can send. Safe to show: no key, no recipient. */
export function mailStatus(env: Env = process.env): ChannelStatus {
  const provider = (env.NEXUS_MAIL_PROVIDER ?? "console").trim() || "console";
  if (provider === "console") return localOrFictional(env)
    ? { state: "test", provider: "console", detail: "Test mode: email is kept in the development mailbox and never leaves this server." }
    : { state: "not_configured", provider: "console", detail: "Not configured: the development mailbox works only on a local or fictional pilot database." };
  if (provider === "resend") {
    const from = sender(env);
    if (!env.RESEND_API_KEY?.trim()) return { state: "not_configured", provider: "resend", detail: "Not configured: the Resend key is missing." };
    if (!from) return { state: "not_configured", provider: "resend", detail: "Not configured: the sending address is missing or is not an email address." };
    return { state: "live", provider: "resend", detail: `Sent through Resend from ${from.split("@")[1]}.` };
  }
  return { state: "not_configured", provider: null, detail: "Not configured: the server names an email provider NEXUS does not support." };
}

/** The console adapter is allowed only against a local database or the fictional pilot; Resend only with its settings. */
export function mailConfigured(env: Env = process.env) {
  return mailStatus(env).state !== "not_configured";
}

export async function sendMail(mail: Mail, options: MailOptions = {}): Promise<MailResult> {
  const env = options.env ?? process.env;
  const status = mailStatus(env);
  if (status.state === "not_configured") throw new ChannelError("not_configured", "email");
  const to = mail.to.trim();
  if (!address.test(to) || to.length > 254) throw new ChannelError("invalid_destination", "email");
  const subject = mail.subject.replace(/[\r\n]+/g, " ").slice(0, 300);
  if (status.provider === "console") {
    const store = options.store ?? db;
    await store.query("INSERT INTO dev_mailbox (to_email,subject,body) VALUES ($1,$2,$3)", [to, subject, mail.text]);
    await store.query("DELETE FROM dev_mailbox WHERE created_at < now() - interval '1 day'");
    console.info("[mail:console] one message stored in the development mailbox");
    return { provider: "console", id: null };
  }
  const headers: Record<string, string> = { Authorization: `Bearer ${env.RESEND_API_KEY!.trim()}`, "Content-Type": "application/json" };
  // Resend keeps an idempotency key for 24 hours, so a retry after a crash cannot send the same message twice.
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  const body = await post("email", options.fetch ?? fetch, RESEND_URL,
    { headers, body: JSON.stringify({ from: env.NEXUS_MAIL_FROM!.trim(), to: [to], subject, text: mail.text }) }, options.timeoutMs ?? 10_000);
  return { provider: "resend", id: providerId(body.id) };
}
