import type { PoolClient } from "pg";

export const maxFileBytes = 4 * 1024 * 1024;
export type Upload = { filename: string; mime: string; bytes: Buffer };

export async function parseUpload(entry: FormDataEntryValue | null): Promise<Upload | null> {
  // Multipart decoders can supply a filename for the browser's empty file field.
  if (!(entry instanceof File) || (entry.size === 0 && entry.type === "application/octet-stream")) return null;
  if (!entry.size || entry.size > maxFileBytes) throw new Error("Choose a file between 1 byte and 4 MiB.");
  const bytes = Buffer.from(await entry.arrayBuffer());
  const filename = entry.name.replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 150).toWellFormed();
  if (/\.pdf$/i.test(filename) && entry.type === "application/pdf" &&
      bytes.subarray(0, 5).toString() === "%PDF-" &&
      bytes.subarray(-1024).toString().trimEnd().endsWith("%%EOF")) {
    return { filename, mime: "application/pdf", bytes };
  }
  if (/\.txt$/i.test(filename) && entry.type === "text/plain") {
    const decoded = new TextDecoder("utf-8", { fatal: true });
    try {
      if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(decoded.decode(bytes))) {
        return { filename, mime: "text/plain", bytes };
      }
    } catch { /* Report the same validation error for invalid UTF-8. */ }
  }
  throw new Error("Upload a valid PDF or UTF-8 text file.");
}

export async function saveFile(client: PoolClient, institution: string, owner: { assignment?: string; submission?: string }, upload: Upload) {
  await client.query(
    "INSERT INTO attachment (institution_id,assignment_id,submission_id,filename,mime,bytes) VALUES ($1,$2,$3,$4,$5,$6)",
    [institution, owner.assignment, owner.submission, upload.filename, upload.mime, upload.bytes],
  );
}

// OP-007 / OP-015: photo (JPEG or PNG) and, where allowed, PDF evidence. The type comes from the file's own bytes; the name's
// extension and the browser's stated type must agree with it. Anything else, SVG included, is refused.
const evidenceTypes = {
  "image/jpeg": { extension: /\.jpe?g$/i, stated: ["image/jpeg", "image/jpg", "image/pjpeg"] },
  "image/png": { extension: /\.png$/i, stated: ["image/png"] },
  "application/pdf": { extension: /\.pdf$/i, stated: ["application/pdf"] },
} as const;
export type EvidenceMime = keyof typeof evidenceTypes;
const pngEnd = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

/** The evidence type the bytes themselves show, or null. */
export function sniffEvidence(bytes: Buffer): EvidenceMime | null {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.subarray(-64).includes(Buffer.from([0xff, 0xd9]))) return "image/jpeg";
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
      bytes.subarray(12, 16).toString("latin1") === "IHDR" && bytes.subarray(-8).equals(pngEnd)) return "image/png";
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-" && bytes.subarray(-1024).toString("latin1").trimEnd().endsWith("%%EOF")) return "application/pdf";
  return null;
}

export async function parseEvidence(entry: FormDataEntryValue | null, allowPdf: boolean): Promise<Upload | null> {
  if (!(entry instanceof File) || (entry.size === 0 && (entry.type === "application/octet-stream" || entry.type === ""))) return null;
  const refusal = allowPdf ? "Attach a JPEG or PNG photo, or a PDF, of up to 4 MiB." : "Attach a JPEG or PNG photo of up to 4 MiB.";
  if (!entry.size || entry.size > maxFileBytes) throw new Error(refusal);
  const bytes = Buffer.from(await entry.arrayBuffer());
  const filename = entry.name.replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 150).toWellFormed();
  const mime = sniffEvidence(bytes);
  if (!mime || (mime === "application/pdf" && !allowPdf)) throw new Error(refusal);
  const rule = evidenceTypes[mime];
  if (!rule.extension.test(filename) || (entry.type && !(rule.stated as readonly string[]).includes(entry.type.toLowerCase()))) throw new Error(refusal);
  return { filename, mime, bytes };
}

// Staff documents: what a teacher, HOD, principal or the office (and a student handing in work) can attach. The type comes
// from the file's own bytes and must agree with the name's extension; the browser's stated type is ignored because phones often
// send none. Every download is sent as an attachment with nosniff, so nothing opens inside the app.
export const documentTypes = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "application/msword": "Word",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "application/vnd.ms-excel": "Excel",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
  "application/vnd.ms-powerpoint": "PowerPoint",
  "image/jpeg": "Photo",
  "image/png": "Photo",
  "text/csv": "CSV",
  "text/plain": "Text",
} as const;
export type DocumentMime = keyof typeof documentTypes;
export const documentMimes = Object.keys(documentTypes) as DocumentMime[];
/** For a file picker's accept attribute. */
export const documentAccept = ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png,.csv,.txt";
export const documentHint = "PDF, Word, Excel, PowerPoint, photo (JPG or PNG), CSV or text, up to 4 MB";
const documentRefusal = `Attach a ${documentHint}.`;

const zipStart = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const oleStart = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const officeZip: [RegExp, string, DocumentMime][] = [
  [/\.docx$/i, "word/", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [/\.xlsx$/i, "xl/", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [/\.pptx$/i, "ppt/", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
];
const officeOld: [RegExp, DocumentMime][] = [
  [/\.doc$/i, "application/msword"], [/\.xls$/i, "application/vnd.ms-excel"], [/\.ppt$/i, "application/vnd.ms-powerpoint"],
];

/** The document type that both the bytes and the file name show, or null. */
export function sniffDocument(filename: string, bytes: Buffer): DocumentMime | null {
  const evidence = sniffEvidence(bytes);
  if (evidence === "application/pdf") return /\.pdf$/i.test(filename) ? evidence : null;
  if (evidence === "image/jpeg") return /\.jpe?g$/i.test(filename) ? evidence : null;
  if (evidence === "image/png") return /\.png$/i.test(filename) ? evidence : null;
  if (bytes.subarray(0, 4).equals(zipStart)) {
    // An Office file is a zip whose entry names (stored as plain text) start with word/, xl/ or ppt/, beside [Content_Types].xml.
    const match = officeZip.find(([extension]) => extension.test(filename));
    const names = bytes.toString("latin1");
    return match && names.includes("[Content_Types].xml") && names.includes(match[1]) ? match[2] : null;
  }
  if (bytes.subarray(0, 8).equals(oleStart)) return officeOld.find(([extension]) => extension.test(filename))?.[1] ?? null;
  if (/\.(csv|txt)$/i.test(filename)) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return /\.csv$/i.test(filename) ? "text/csv" : "text/plain";
    } catch { /* Not UTF-8 text. */ }
  }
  return null;
}

export async function parseDocument(entry: FormDataEntryValue | null): Promise<Upload | null> {
  if (!(entry instanceof File) || (entry.size === 0 && (entry.type === "application/octet-stream" || entry.type === "" || entry.name === ""))) return null;
  if (!entry.size || entry.size > maxFileBytes) throw new Error(documentRefusal);
  const bytes = Buffer.from(await entry.arrayBuffer());
  const filename = entry.name.replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 150).toWellFormed();
  const mime = sniffDocument(filename, bytes);
  if (!mime) throw new Error(documentRefusal);
  return { filename, mime, bytes };
}

/** Up to `most` documents from one form field (a multiple file picker), 4 MB in all. */
export async function parseDocuments(entries: FormDataEntryValue[], most: number): Promise<Upload[]> {
  const files: Upload[] = [];
  for (const entry of entries) { const file = await parseDocument(entry); if (file) files.push(file); }
  if (files.length > most) throw new Error(`Attach at most ${most} files.`);
  if (files.reduce((sum, file) => sum + file.bytes.length, 0) > maxFileBytes) throw new Error("Attach files of up to 4 MB in all.");
  return files;
}
