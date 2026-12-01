import { db } from "../db";
import { ChannelError, localOrFictional, post, providerId, type ChannelStatus, type Env, type FetchLike } from "../channel-transport";

// One SMS adapter for the app, chosen only by environment variables (NEXUS_SMS_PROVIDER):
//   console (default): stores the message in dev_sms for local use and tests. Allowed only against a local database or
//     the fictional pilot, never a real deployment.
//   twilio: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and either TWILIO_FROM (an E.164 number) or
//     TWILIO_MESSAGING_SERVICE_SID. One form-encoded HTTPS call per message.
// Phone numbers and message bodies are never logged. Numbers must be E.164: a plus, the country code, then the number.
export type Sms = { to: string; body: string };
export type SmsOptions = { env?: Env; fetch?: FetchLike; timeoutMs?: number;
  store?: { query: (sql: string, params?: unknown[]) => Promise<unknown> } };
export type SmsResult = { provider: "console" | "twilio"; id: string | null };

const e164Pattern = /^\+[1-9][0-9]{7,14}$/;
const accountSid = /^AC[0-9a-f]{32}$/;
const serviceSid = /^MG[0-9a-f]{32}$/;

/** A number in E.164 form with spaces removed, or null when it has no country code or the wrong length. */
export function e164(raw: string | null | undefined) {
  const number = (raw ?? "").replace(/[\s-]/g, "");
  return e164Pattern.test(number) ? number : null;
}

/** Which SMS provider this environment uses and whether it can send. Safe to show: no SID, token or number. */
export function smsStatus(env: Env = process.env): ChannelStatus {
  const provider = (env.NEXUS_SMS_PROVIDER ?? "console").trim() || "console";
  if (provider === "console") return localOrFictional(env)
    ? { state: "test", provider: "console", detail: "Test mode: text messages are kept in a development table and never leave this server." }
    : { state: "not_configured", provider: "console", detail: "Not configured: the development text store works only on a local or fictional pilot database." };
  if (provider === "twilio") {
    if (!accountSid.test(env.TWILIO_ACCOUNT_SID?.trim() ?? "") || !env.TWILIO_AUTH_TOKEN?.trim())
      return { state: "not_configured", provider: "twilio", detail: "Not configured: TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN is missing or malformed." };
    const service = env.TWILIO_MESSAGING_SERVICE_SID?.trim(), from = env.TWILIO_FROM?.trim();
    if (service ? !serviceSid.test(service) : !e164(from))
      return { state: "not_configured", provider: "twilio", detail: "Not configured: set TWILIO_FROM to a +country number or TWILIO_MESSAGING_SERVICE_SID." };
    return { state: "live", provider: "twilio", detail: "Sent through Twilio." };
  }
  return { state: "not_configured", provider: null, detail: "Not configured: NEXUS_SMS_PROVIDER names a provider NEXUS does not support." };
}

export async function sendSms(sms: Sms, options: SmsOptions = {}): Promise<SmsResult> {
  const env = options.env ?? process.env;
  const status = smsStatus(env);
  if (status.state === "not_configured") throw new ChannelError("not_configured", "sms");
  const to = e164(sms.to);
  if (!to) throw new ChannelError("invalid_destination", "sms");
  const body = sms.body.slice(0, 480);  // at most three SMS segments
  if (status.provider === "console") {
    const store = options.store ?? db;
    await store.query("INSERT INTO dev_sms (to_phone,body) VALUES ($1,$2)", [to, body]);
    await store.query("DELETE FROM dev_sms WHERE created_at < now() - interval '1 day'");
    console.info("[sms:console] one message stored in the development text store");
    return { provider: "console", id: null };
  }
  const sid = env.TWILIO_ACCOUNT_SID!.trim();
  const form = new URLSearchParams({ To: to, Body: body });
  const service = env.TWILIO_MESSAGING_SERVICE_SID?.trim();
  if (service) form.set("MessagingServiceSid", service); else form.set("From", e164(env.TWILIO_FROM)!);
  const answer = await post("sms", options.fetch ?? fetch, `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN!.trim()}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  }, options.timeoutMs ?? 10_000);
  return { provider: "twilio", id: providerId(answer.sid) };
}
