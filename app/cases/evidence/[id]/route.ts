import { scope } from "../../../../lib/scope";
import { caseEvidenceFile } from "../../../../lib/cases";
import { recordOpened } from "../../../../lib/record-access";

// OP-007 / OP-015: a private evidence download for people who can read the report. Photos open inline as images only; PDFs
// download. The stored type was taken from the file's bytes, and the browser is told not to guess another one.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const secure = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" };
  let file: Awaited<ReturnType<typeof caseEvidenceFile>> = null;
  try {
    const current = await scope(query.get("institution"), query.get("role"));
    file = await caseEvidenceFile(current, id);
    await recordOpened(current, "file", [file?.from]);
  } catch {
    return new Response(null, { status: 404, headers: secure });
  }
  if (!file) return new Response(null, { status: 404, headers: secure });
  const filename = encodeURIComponent(file.filename).replace(/['()*]/g, value => "%" + value.charCodeAt(0).toString(16));
  const image = file.mime === "image/jpeg" || file.mime === "image/png";
  return new Response(new Uint8Array(file.bytes), { headers: { ...secure, "Content-Type": file.mime,
    "Content-Disposition": `${image ? "inline" : "attachment"}; filename*=UTF-8''${filename}` } });
}
