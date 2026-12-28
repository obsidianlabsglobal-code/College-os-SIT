import { outsideCall } from "../../../../../lib/outside-key";

export const dynamic = "force-dynamic";

// For other software of the college. The rules are in lib/outside-key.ts and in plain words on /help/software. No cookie is read here: a signed-in
// browser gets nothing without a key, so another website cannot use it.
type Context = { params: Promise<{ college: string; what: string }> };
const LONGEST = 40_000;
const bearer = (request: Request) => /^Bearer (\S{1,200})$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
const answer = ({ status, body }: Awaited<ReturnType<typeof outsideCall>>) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...(status === 429 ? { "Retry-After": "3600" } : {}), ...(status === 401 ? { "WWW-Authenticate": "Bearer" } : {}) } });

export async function GET(request: Request, { params }: Context) {
  const { college, what } = await params;
  return answer(await outsideCall(bearer(request), college, what, "GET", { query: new URL(request.url).searchParams }));
}

export async function POST(request: Request, { params }: Context) {
  const { college, what } = await params, key = bearer(request);
  // Without a key nothing of the body is read.
  const text = key ? await request.text() : "";
  let body: unknown = null;
  try { body = text.length <= LONGEST ? JSON.parse(text) : null; } catch { /* Not JSON: refused below with the words for it. */ }
  return answer(await outsideCall(key, college, what, "POST", { body, sendKey: request.headers.get("idempotency-key") ?? undefined }));
}
