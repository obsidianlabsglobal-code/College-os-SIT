import { account, scope } from "../../../../lib/scope";
import { copyPage, dataCopy, NOT_IN_THE_COPY } from "../../../../lib/data-copy";

/** The signed-in person's own records at this college as one file: a page to read, or the same as JSON for another program. */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const [user, current] = await Promise.all([account(), scope(query.get("institution"), query.get("role"))]);
  const copy = await dataCopy(current);
  const json = query.get("format") === "json";
  return new Response(json ? JSON.stringify({ about: NOT_IN_THE_COPY, ...copy }, null, 2) : copyPage(copy, user.name || user.email), { headers: {
    "Content-Type": json ? "application/json; charset=utf-8" : "text/html; charset=utf-8",
    "Content-Disposition": `attachment; filename="my-college-data-${copy.made.slice(0, 10)}.${json ? "json" : "html"}"`,
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
  } });
}
