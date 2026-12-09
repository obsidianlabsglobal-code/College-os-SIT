import { FileReadError, readCsv, readDocx, readXlsx, type Table } from "./office-files";
import { readPdf } from "./timetable-pdf";
import { photoReaderOn, readPhoto } from "./timetable-photo";

// Which reader a timetable file goes to, by its first bytes (not only its name, which can be wrong).
export const MAX_FILE = 4 * 1024 * 1024;
export const accepted = ".xlsx,.csv,.docx,.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif";

export async function readTimetableTables(bytes: Uint8Array, name: string, deps: Parameters<typeof readPhoto>[2] = {}): Promise<{ tables: Table[]; photo: boolean }> {
  if (!bytes.length) throw new FileReadError("This file is empty.");
  if (bytes.length > MAX_FILE) throw new FileReadError("This file is larger than 4 MB. Save a smaller copy, or crop the photo to the timetable.");
  const head = Buffer.from(bytes.subarray(0, 12));
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const zip = head[0] === 0x50 && head[1] === 0x4b;
  if (zip && ext !== "docx") return { tables: readXlsx(bytes), photo: false };
  if (zip) return { tables: readDocx(bytes), photo: false };
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") {
    try {
      return { tables: await readPdf(bytes), photo: false };
    } catch (error) {
      // A scanned PDF has no text; the photo reader can read it when it is set up.
      if (error instanceof FileReadError && /scanned/.test(error.message) && photoReaderOn()) return { tables: await readPhoto(bytes, "application/pdf", deps), photo: true };
      throw error;
    }
  }
  if (head[0] === 0xd0 && head[1] === 0xcf) throw new FileReadError("This is an old Excel or Word file (.xls or .doc). Open it and save it as .xlsx or .docx, then upload that.");
  const image = head[0] === 0xff && head[1] === 0xd8 ? "image/jpeg" : head.subarray(1, 4).toString("latin1") === "PNG" ? "image/png"
    : head.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp" : head.subarray(4, 12).toString("latin1").match(/ftyp(heic|heix|mif1|hevc)/) ? "image/heic" : null;
  if (image) return { tables: await readPhoto(bytes, image, deps), photo: true };
  if (ext === "csv" || ext === "txt") return { tables: readCsv(Buffer.from(bytes).toString("utf8")), photo: false };
  throw new FileReadError("This kind of file can't be read. Upload an Excel (.xlsx), Word (.docx), CSV or PDF file, or a photo.");
}
