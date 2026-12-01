// Shared by the email (lib/email) and SMS (lib/sms) adapters: one HTTPS call to a provider with a timeout, no redirects,
// and errors reduced to plain categories. A category never carries a recipient, a subject, a body, a key or a provider
// message, so it is safe to store, count and show to the office.

export type ChannelState = "not_configured" | "test" | "live";
/** What a settings page may show about a channel. Never holds a key, token, account id or recipient. */
export type ChannelStatus = { state: ChannelState; provider: string | null; detail: string };
export type Env = Record<string, string | undefined>;
/** The subset of fetch the adapters use, so tests can pass a stub and never reach the network. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ChannelErrorCategory =
  | "not_configured" | "invalid_destination" | "auth" | "rate_limited" | "rejected" | "provider_unavailable" | "timeout" | "network";

const retryable = new Set<ChannelErrorCategory>(["rate_limited", "provider_unavailable", "timeout", "network"]);

export class ChannelError extends Error {
  readonly retryable: boolean;
  constructor(readonly category: ChannelErrorCategory, channel: "email" | "sms") {
    super(`${channel === "email" ? "Email" : "SMS"} not sent: ${category}`);
    this.name = "ChannelError";
    this.retryable = retryable.has(category);
  }
}

/** Plain category for an HTTP status from a provider. 2xx is not an error and is never passed here. */
export function statusCategory(status: number): ChannelErrorCategory {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "provider_unavailable";
  return "rejected";
}

/** True when DATABASE_URL points at this machine: the only place the console adapters may run besides the fictional pilot. */
export function localOrFictional(env: Env) {
  const host = (() => { try { return new URL(env.DATABASE_URL ?? "").hostname; } catch { return ""; } })();
  return ["127.0.0.1", "localhost"].includes(host) || env.NEXUS_FICTIONAL_PILOT === "true";
}

/**
 * POST once to a provider. Redirects are refused (a redirect could move the credentials to another host), the call is
 * aborted after timeoutMs, and every failure becomes a ChannelError. Returns the parsed JSON body of a 2xx answer, or {}
 * when the body is not JSON (the provider still accepted the message).
 */
export async function post(channel: "email" | "sms", fetchImpl: FetchLike, url: string,
  init: { headers: Record<string, string>; body: string }, timeoutMs: number): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(url, { method: "POST", headers: init.headers, body: init.body, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    throw new ChannelError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", channel);
  }
  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel().catch(() => undefined);  // the error body can echo the recipient; it is never read
    throw new ChannelError(response.status >= 300 && response.status < 400 ? "network" : statusCategory(response.status), channel);
  }
  try {
    const parsed: unknown = await response.json();
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** A provider message id is kept only if it looks like an id: short, printable, no spaces. */
export const providerId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(value) ? value : null;
