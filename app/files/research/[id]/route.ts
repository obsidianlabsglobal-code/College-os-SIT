import { z } from "zod";
import { scope } from "../../../../lib/scope";
import { researchFile } from "../../../../lib/research-records";

// CR-024 / CR-037: private files on research outputs and contributions, for the people who may read the record.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const kind = z.enum(["output", "contribution"]).safeParse(query.get("kind"));
  if (!kind.success || !z.uuid().safeParse(id).success) return new Response(null, { status: 404 });
  const current = await scope(query.get("institution"), query.get("role"));
  const file = await researchFile(current, kind.data, id);
  if (!file) return new Response(null, { status: 404 });
  const filename = encodeURIComponent(file.filename).replace(/['()*]/g, value => "%" + value.charCodeAt(0).toString(16));
  return new Response(new Uint8Array(file.bytes), { headers: {
    "Content-Type": file.mime,
    "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  } });
}
