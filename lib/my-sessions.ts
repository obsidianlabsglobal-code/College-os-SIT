import { auth } from "./auth";
import { db } from "./db";
import { sessionHeaders } from "./session-headers";

export type MySession = { id: string; device: string; started: Date; active: Date; expires: Date; current: boolean };

/** Bible p13 session list: the signed-in person's own open sessions (device from the browser's name, start, last use,
 * expiry). IP addresses are not shown. Only the account's own rows are read. */
export async function mySessions(): Promise<MySession[]> {
  const session = await auth.api.getSession({ headers: await sessionHeaders() });
  if (!session) return [];
  const { rows } = await db.query<{ id: string; ua: string | null; started: Date; active: Date; expires: Date }>(
    `SELECT id,"userAgent" AS ua,"createdAt" AS started,"updatedAt" AS active,"expiresAt" AS expires FROM "session"
      WHERE "userId"=$1 AND "expiresAt" > clock_timestamp() ORDER BY "updatedAt" DESC LIMIT 20`, [session.user.id]);
  return rows.map(r => ({ id: r.id, device: device(r.ua), started: r.started, active: r.active, expires: r.expires, current: r.id === session.session.id }));
}

/** A plain name for a browser and system from its user-agent text, e.g. "Chrome on Android". */
export function device(ua: string | null) {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "A browser";
  const system = /Android/.test(ua) ? "Android" : /iPhone|iPad|iPod/.test(ua) ? "iPhone or iPad" : /Windows/.test(ua) ? "Windows"
    : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "an unknown system";
  return `${browser} on ${system}`;
}
