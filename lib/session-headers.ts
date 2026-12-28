import { cookies, headers } from "next/headers";

/** The visitor's headers with the cookies as they are now. A form that gives the person a new session (a changed password, a second step) draws its page
 * again in the same request: `headers()` still holds the session that has just ended, `cookies()` already holds the new one. */
export async function sessionHeaders() {
  const [now, jar] = await Promise.all([headers(), cookies()]), all = new Headers(now);
  all.set("cookie", jar.toString());
  return all;
}
