import { readCalendarFeed } from "../../../../lib/calendar-feed";

export const dynamic = "force-dynamic";
// The answer belongs to one person: no shared cache, proxy or search engine may keep it.
const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };

/** A phone's calendar reads the private address a student or teacher made in Settings. No session: the address is the key (lib/calendar-feed.ts). */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const feed = await readCalendarFeed((await params).token);
  if (feed.state === "gone") return new Response(null, { status: 404, headers });
  if (feed.state === "busy") return new Response(null, { status: 429, headers: { ...headers, "Retry-After": "3600" } });
  return new Response(feed.body, { headers: { ...headers, "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="my-college.ics"' } });
}
