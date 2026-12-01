import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Env, FetchLike } from "./channel-transport";

// Shared by the outside publication index (FC-022, lib/literature-index.ts) and the outside opportunity feeds (FC-021,
// lib/research-feeds.ts): one GET with a timeout, a size cap and checked redirects. Failures become plain categories that
// never carry a URL, a query or a response body, so they are safe to store and show.

export type ExternalErrorCategory = "timeout" | "network" | "too_large" | "bad_status" | "blocked_address" | "rate_limited";
export class ExternalFetchError extends Error {
  constructor(readonly category: ExternalErrorCategory) {
    super(`Outside source unavailable: ${category}`);
    this.name = "ExternalFetchError";
  }
}

/** Resolves a host name to its addresses. Injectable so tests never use real DNS. */
export type Lookup = (host: string) => Promise<string[]>;
export const systemLookup: Lookup = async host => (await dnsLookup(host, { all: true, verbatim: true })).map(entry => entry.address);

/** True when DATABASE_URL points at this machine or the deployment is the fictional pilot: the only places fixtures run. */
export function localOrFictional(env: Env) {
  const host = (() => { try { return new URL(env.DATABASE_URL ?? "").hostname; } catch { return ""; } })();
  return ["127.0.0.1", "localhost"].includes(host) || env.NEXUS_FICTIONAL_PILOT === "true";
}

/** The comma-separated college ids an environment variable approves. */
export const approvedColleges = (value: string | undefined) => (value ?? "").split(",").map(part => part.trim()).filter(Boolean);

const v4 = (address: string) => address.split(".").map(Number);
/** Loopback, private, link-local, shared, documentation, multicast and reserved addresses are never fetched. */
export function privateAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) {
    const [a, b, c] = v4(address);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2))
      || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }
  if (kind === 6) {
    const text = address.toLowerCase();
    const mapped = text.match(/^(?:0*:)*:?(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/) ?? text.match(/^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return privateAddress(mapped[1]);
    return text === "::" || text === "::1" || /^f[cd]/.test(text) || /^fe[89ab]/.test(text) || /^ff/.test(text) || text.startsWith("2001:db8:")
      || text.startsWith("::ffff:") || text.startsWith("64:ff9b:");
  }
  return true;
}

/** An https URL on a public-looking host: no credentials, default port, no local or internal names, no private literal IP. */
export function publicHttpsUrl(raw: string): URL | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(".") && !isIP(host)) return null;
  if (host === "localhost" || /\.(localhost|local|internal|intranet|lan|home|corp|invalid|test)$/.test(host)) return null;
  if (isIP(host) && privateAddress(host)) return null;
  return url;
}

export type GetOptions = { fetch: FetchLike; timeoutMs: number; maxBytes: number; accept: string;
  /** When given, every host (including redirect targets) must resolve only to public addresses. */
  lookup?: Lookup; maxRedirects?: number };

async function checkHost(url: URL, lookup: Lookup | undefined) {
  if (!lookup) return;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  try { addresses = isIP(host) ? [host] : await lookup(host); } catch { throw new ExternalFetchError("network"); }
  if (!addresses.length || addresses.some(privateAddress)) throw new ExternalFetchError("blocked_address");
}

/** Reads at most maxBytes of the body; anything longer is refused rather than cut, so a truncated document is never parsed. */
async function cappedText(response: Response, maxBytes: number) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new ExternalFetchError("too_large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ExternalFetchError("too_large");
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
}

/**
 * GET an https URL. Redirects are followed by hand (at most maxRedirects, default 0), each target re-checked as a public
 * https URL; the whole exchange is aborted after timeoutMs. Returns the body text of a 2xx answer.
 */
export async function externalGet(raw: string, options: GetOptions): Promise<string> {
  const signal = AbortSignal.timeout(options.timeoutMs);
  const first = publicHttpsUrl(raw);
  if (!first) throw new ExternalFetchError("blocked_address");
  let url: URL = first;
  for (let hop = 0; ; hop++) {
    await checkHost(url, options.lookup);
    let response: Response;
    try {
      response = await options.fetch(url.toString(), { method: "GET", headers: { Accept: options.accept }, redirect: "manual", signal });
    } catch (error) {
      const name = (error as { name?: string })?.name;
      throw new ExternalFetchError(name === "TimeoutError" || name === "AbortError" || signal.aborted ? "timeout" : "network");
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      const next: URL | null = location ? (() => { try { return publicHttpsUrl(new URL(location, url).toString()); } catch { return null; } })() : null;
      if (!next) throw new ExternalFetchError("blocked_address");
      if (hop >= (options.maxRedirects ?? 0)) throw new ExternalFetchError("network");
      url = next;
      continue;
    }
    if (response.status === 429) { await response.body?.cancel().catch(() => undefined); throw new ExternalFetchError("rate_limited"); }
    if (response.status < 200 || response.status >= 300) { await response.body?.cancel().catch(() => undefined); throw new ExternalFetchError("bad_status"); }
    try {
      return await cappedText(response, options.maxBytes);
    } catch (error) {
      if (error instanceof ExternalFetchError) throw error;
      throw new ExternalFetchError(signal.aborted ? "timeout" : "network");
    }
  }
}
