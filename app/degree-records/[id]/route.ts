import { z } from "zod";
import { scope } from "../../../lib/scope";
import { entryProof } from "../../../lib/degree-records";
import { recordOpened } from "../../../lib/record-access";

// The proof attached to an activity, internship or project record: for the student and the staff who may check it.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  if (!z.uuid().safeParse(id).success) return new Response(null, { status: 404 });
  const current = await scope(query.get("institution"), query.get("role"));
  const file = await entryProof(current, id);
  if (!file) return new Response(null, { status: 404 });
  await recordOpened(current, "file", [file.from]);
  const filename = encodeURIComponent(file.filename).replace(/['()*]/g, value => "%" + value.charCodeAt(0).toString(16));
  return new Response(new Uint8Array(file.bytes), { headers: {
    "Content-Type": file.mime, "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
    "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
  } });
}
