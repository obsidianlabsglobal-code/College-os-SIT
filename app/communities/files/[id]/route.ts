import { scope } from "../../../../lib/scope";
import { groupAttachment } from "../../../../lib/faculty-communities";

// FC-024: a private file on a faculty group post or draft revision, for current members who may read what it is attached to.
// Everyone else, including former members and other colleges, gets the same not-found answer. Files always download.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const secure = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" };
  let file: Awaited<ReturnType<typeof groupAttachment>> = null;
  try {
    file = await groupAttachment(await scope(query.get("institution"), query.get("role")), id);
  } catch {
    return new Response(null, { status: 404, headers: secure });
  }
  if (!file) return new Response(null, { status: 404, headers: secure });
  const filename = encodeURIComponent(file.filename).replace(/['()*]/g, value => "%" + value.charCodeAt(0).toString(16));
  return new Response(new Uint8Array(file.bytes), { headers: { ...secure, "Content-Type": file.mime,
    "Content-Disposition": `attachment; filename*=UTF-8''${filename}` } });
}
