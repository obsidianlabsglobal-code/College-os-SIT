import { z } from "zod";
import { scope } from "../../../../lib/scope";
import { sharedMaterialFile } from "../../../../lib/faculty-collaboration";

// FC-023: private download of shared course material for its collaborator while the share is active.
export async function GET(request: Request, { params }: { params: Promise<{ share: string }> }) {
  const { share } = await params;
  if (!z.uuid().safeParse(share).success) return new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams;
  const current = await scope(query.get("institution"), query.get("role"));
  const file = await sharedMaterialFile(current, share);
  if (!file) return new Response(null, { status: 404 });
  const filename = encodeURIComponent(file.filename).replace(/['()*]/g, value => "%" + value.charCodeAt(0).toString(16));
  return new Response(new Uint8Array(file.bytes), { headers: {
    "Content-Type": file.mime,
    "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  } });
}
