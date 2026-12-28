import { APP_VERSION } from "./app-version";
import { db } from "./db";

// What happens when a part of a page cannot be read: it is logged once with a short code, counted, and the page says so in that part
// (app/part.tsx). /api/health reads the count, so an outside monitor notices without an account. Never a name, an address or the message.

/** "timeout", "database-busy", "database-down", "db-42P01" (PostgreSQL's own code) or "error". */
export function failureCode(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }, words = String(message ?? "");
  if (code === "57014") return "timeout";
  if (/timeout exceeded when trying to connect/i.test(words)) return "database-busy";
  if (typeof code === "string" && /^(08|57P)/.test(code) || /ECONN|ETIMEDOUT|EHOSTUNREACH|EAI_AGAIN|Connection terminated/.test(`${String(code)} ${words}`)) return "database-down";
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? `db-${code}` : "error";
}

/** Failures count for the health check during this long after the last one. */
export const RECENT_MINUTES = 15;
type Seen = { failures: number; at: number };
// On globalThis: the server's start-up file, its pages and its routes are separate bundles.
const key = Symbol.for("nexus.part-failures");
const here = (): Map<string, Seen> => { const g = globalThis as { [key]?: Map<string, Seen> }; return g[key] ??= new Map(); };

export function countFailure(part: string, error: unknown) {
  const name = part.toLowerCase().replace(/[^a-z0-9./_-]+/g, "-").slice(0, 80) || "page", code = failureCode(error), id = `${name} ${code}`, mine = here();
  if (mine.size > 500) mine.clear();
  mine.set(id, { failures: (mine.get(id)?.failures ?? 0) + 1, at: Date.now() });
  // Kept for the other servers too. When the database is what failed, this server's own count above still tells.
  db.query(`WITH old AS (DELETE FROM part_failure WHERE last_at<now()-interval '30 days')
    INSERT INTO part_failure (version,part,code,hour,last_at) VALUES ($1,$2,$3,date_trunc('hour',now()),now())
    ON CONFLICT (version,part,code,hour) DO UPDATE SET failures=part_failure.failures+1,last_at=now()`, [APP_VERSION.slice(0, 80), name, code]).catch(() => undefined);
  return { part: name, code };
}

/** A part the page can do without could not be read: one line in the log, and the count. */
export function reportPart(part: string, error: unknown) {
  console.error("A part of a page could not load", countFailure(part, error));
}

/** What failed in the last minutes on this release: from the database when it answers, and from this server's own memory. */
export async function recentFailures(read: (text: string, values: unknown[]) => Promise<{ rows: { part: string; code: string; failures: number }[] }>) {
  const since = Date.now() - RECENT_MINUTES * 60_000, found = new Map<string, number>();
  for (const [id, seen] of here()) if (seen.at > since) found.set(id, seen.failures);
  const { rows } = await read(`SELECT part,code,sum(failures)::int AS failures FROM part_failure WHERE version=$1 AND last_at>now()-make_interval(mins=>$2) GROUP BY part,code
    ORDER BY part,code LIMIT 50`, [APP_VERSION.slice(0, 80), RECENT_MINUTES]).catch(() => ({ rows: [] }));
  for (const r of rows) found.set(`${r.part} ${r.code}`, Math.max(r.failures, found.get(`${r.part} ${r.code}`) ?? 0));
  return [...found].map(([id, failures]) => { const [part, code] = id.split(" "); return { part, code, failures }; });
}

/**
 * Reads something the page can do without. When it fails, the failure is reported, `words` (what the person is missing, "your bus") joins
 * `missing`, and the page goes on with `instead`; it must then show `missing` (app/part.tsx, PartMissing).
 */
export async function orMissing<T>(part: string, read: Promise<T>, instead: T, missing: string[], words?: string): Promise<T> {
  try { return await read; }
  catch (error) {
    const digest = (error as { digest?: unknown })?.digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_")) throw error;  // a redirect or "not found" is an answer, not a failure
    reportPart(part, error);
    if (words && !missing.includes(words)) missing.push(words);
    return instead;
  }
}
