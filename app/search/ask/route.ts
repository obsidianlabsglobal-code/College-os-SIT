import { NextResponse } from "next/server";
import { ask, askInput } from "../../../lib/ask";
import { feesPreviewAvailable } from "../../../lib/fees-preview";
import { account, scope } from "../../../lib/scope";

// What the ask box shows while someone types. A POST, so the words stay out of the address and the server's request log. It only reads:
// scope() refuses a workspace the signed-in person does not have, and lib/ask answers from that workspace alone. Nothing typed is stored.
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && URL.parse(origin)?.host !== (request.headers.get("x-forwarded-host") ?? request.headers.get("host"))) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  const body = await request.json().catch(() => null) as { institution?: unknown; role?: unknown; q?: unknown } | null;
  const q = askInput.safeParse(body?.q);
  if (!q.success) return NextResponse.json({ error: "Type 2 to 200 letters." }, { status: 400 });
  const [user, current] = await Promise.all([account(), scope(body?.institution, body?.role)]);
  return NextResponse.json(await ask(current, q.data, { fees: feesPreviewAvailable(current, user) }), { headers: { "Cache-Control": "no-store" } });
}
