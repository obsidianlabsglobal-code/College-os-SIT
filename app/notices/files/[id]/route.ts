import { z } from "zod";
import { scope } from "../../../../lib/scope";
import { noticeFile } from "../../../../lib/connected";

// A notice's file, for whoever may read that notice. Always downloaded (never opened inside the app), never cached.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams;
  const current = await scope(query.get("institution"), query.get("role"));
  const file = await noticeFile(current, id);
  if (!file?.bytes) return new Response(null, { status: 404 });
  const filename = encodeURIComponent(file.filename).replace(/['()*]/g, value => "%" + value.charCodeAt(0).toString(16));
  return new Response(new Uint8Array(file.bytes), { headers: {
    "Content-Type": file.mime,
    "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, no-store",
  } });
}
