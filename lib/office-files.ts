import { inflateRawSync } from "node:zlib";

// Reads tables out of Excel (.xlsx), Word (.docx) and CSV files, and writes a simple .xlsx, with no outside service and no
// extra package. An Office file is a zip of XML parts; only the parts that hold cell text are read. Every reader is bounded
// (part size, cell and row counts) so a hostile or huge file is refused instead of exhausting the server.

export type TableCell = { text: string; span: number };
export type Table = { title: string; rows: TableCell[][] };
export class FileReadError extends Error {}

const MAX_PART = 8 * 1024 * 1024, MAX_ROWS = 400, MAX_COLS = 40;

/** The named entries of a zip archive (stored or deflated), read from the central directory. */
export function unzip(bytes: Uint8Array, wanted: (name: string) => boolean): Map<string, Buffer> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new FileReadError("This file is damaged or is not an Office file.");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count && at + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new FileReadError("This file is damaged or is not an Office file.");
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), raw = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28), extra = buf.readUInt16LE(at + 30), comment = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extra + comment;
    if (!wanted(name)) continue;
    if (raw > MAX_PART || local + 30 > buf.length) throw new FileReadError("This file is too large to read.");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, inflateRawSync(data, { maxOutputLength: MAX_PART }));
    else throw new FileReadError("This file uses a kind of compression that can't be read.");
  }
  return out;
}

const entity: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const xmlText = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : entity[e] ?? m);
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const tidy = (s: string) => s.replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").trim();

/** Column letters to a 0-based index ("A" 0, "AA" 26). */
const column = (ref: string) => [...ref.replace(/\d+/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Every sheet of an Excel workbook as a table; merged cells keep their text in the first cell with the merge width as span,
 * and the cells under a vertical merge repeat the text so each row reads alone. */
export function readXlsx(bytes: Uint8Array): Table[] {
  const parts = unzip(bytes, n => n === "xl/workbook.xml" || n === "xl/_rels/workbook.xml.rels" || n === "xl/sharedStrings.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(n));
  const book = parts.get("xl/workbook.xml")?.toString("utf8");
  if (!book) throw new FileReadError("This is not an Excel workbook. Save it as .xlsx and try again.");
  const shared = [...(parts.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map(m => xmlText([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t => t[1]).join("")));
  const rels = new Map([...(parts.get("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "").matchAll(/<Relationship\b[^>]*>/g)]
    .map(m => [attr(m[0], "Id") ?? "", (attr(m[0], "Target") ?? "").replace(/^\/?xl\//, "")]));
  const tables: Table[] = [];
  for (const sheet of book.matchAll(/<sheet\b[^>]*>/g)) {
    const target = rels.get(attr(sheet[0], "r:id") ?? "");
    const xml = target && parts.get(`xl/${target}`)?.toString("utf8");
    if (!xml) continue;
    const grid: string[][] = [];
    for (const cell of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cell[0], "r");
      if (!ref) continue;
      const r = Number(ref.replace(/\D+/g, "")) - 1, c = column(ref);
      if (r >= MAX_ROWS || c >= MAX_COLS || r < 0 || c < 0) continue;
      const body = cell[2] ?? "", type = attr(cell[0], "t");
      const value = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let text = type === "s" ? shared[Number(value)] ?? ""
        : type === "inlineStr" ? xmlText([...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t => t[1]).join(""))
        : value !== undefined ? xmlText(value) : "";
      // Times typed as Excel times arrive as a day fraction (0.375 = 09:00).
      if (!type && value && /^0?\.\d+$/.test(value)) {
        const minutes = Math.round(Number(value) * 1440);
        text = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
      }
      (grid[r] ??= [])[c] = tidy(text);
    }
    const rows: TableCell[][] = Array.from(grid, row => Array.from({ length: row?.length ?? 0 }, (_, c) => ({ text: row?.[c] ?? "", span: 1 })));
    for (const m of xml.matchAll(/<mergeCell\b[^>]*ref="([A-Z]+\d+):([A-Z]+\d+)"/g)) {
      const r0 = Number(m[1].replace(/\D+/g, "")) - 1, r1 = Number(m[2].replace(/\D+/g, "")) - 1, c0 = column(m[1]), c1 = column(m[2]);
      if (r0 < 0 || r1 >= MAX_ROWS || c1 >= MAX_COLS) continue;
      const text = rows[r0]?.[c0]?.text ?? "";
      for (let r = r0; r <= r1; r++) {
        const row = rows[r] ??= [];
        while (row.length <= c1) row.push({ text: "", span: 1 });
        row[c0] = { text, span: c1 - c0 + 1 };
        for (let c = c0 + 1; c <= c1; c++) row[c] = { text: "", span: 0 };
      }
    }
    tables.push({ title: xmlText(attr(sheet[0], "name") ?? `Sheet ${tables.length + 1}`), rows: Array.from(rows, r => r ?? []) });
  }
  if (!tables.length) throw new FileReadError("This workbook has no sheets to read.");
  return tables;
}

/** Every table of a Word document. A cell spanning columns keeps its text with that span; a vertically merged cell repeats the
 * text of the cell above it. */
export function readDocx(bytes: Uint8Array): Table[] {
  const xml = unzip(bytes, n => n === "word/document.xml").get("word/document.xml")?.toString("utf8");
  if (!xml) throw new FileReadError("This is not a Word document. Save it as .docx and try again.");
  const tables: Table[] = [];
  const body = xml.match(/<w:body>([\s\S]*)<\/w:body>/)?.[1] ?? xml;
  let heading = "";
  // Tables are not nested in timetables; a nested table's text simply joins its cell.
  for (const part of body.split(/(<w:tbl>[\s\S]*?<\/w:tbl>)/)) {
    if (!part.startsWith("<w:tbl>")) {
      const paragraphs = [...part.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map(p => paragraphText(p[0])).filter(Boolean);
      if (paragraphs.length) heading = paragraphs.slice(-3).join("\n");
      continue;
    }
    const rows: TableCell[][] = [];
    for (const tr of part.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)) {
      if (rows.length >= MAX_ROWS) break;
      const row: TableCell[] = [];
      for (const tc of tr[0].matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/g)) {
        const span = Math.min(MAX_COLS, Number(tc[0].match(/<w:gridSpan w:val="(\d+)"/)?.[1] ?? 1));
        const continued = /<w:vMerge\/>|<w:vMerge w:val="continue"\/>/.test(tc[0]);
        const above = rows.at(-1)?.[row.length];
        const text = continued && above ? above.text : tidy([...tc[0].matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map(p => paragraphText(p[0])).join("\n"));
        row.push({ text, span });
        for (let i = 1; i < span; i++) row.push({ text: "", span: 0 });
      }
      rows.push(row.slice(0, MAX_COLS));
    }
    tables.push({ title: heading, rows });
  }
  if (!tables.length) throw new FileReadError("This Word file has no table. Put the timetable in a table, or use the sample Excel sheet.");
  return tables;
}
const paragraphText = (p: string) => tidy(xmlText([...p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br)\/>/g)].map(t => t[1] ?? " ").join("")));

/** A CSV file (comma, semicolon or tab separated, quotes allowed) as one table. */
export function readCsv(text: string): Table[] {
  const clean = text.replace(/^﻿/, "");
  const first = clean.split(/\r?\n/, 1)[0] ?? "";
  const separator = [",", ";", "\t"].map(s => [s, first.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: TableCell[][] = [];
  let row: TableCell[] = [], cell = "", quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === separator) { row.push({ text: tidy(cell), span: 1 }); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push({ text: tidy(cell), span: 1 }); rows.push(row.slice(0, MAX_COLS)); row = []; cell = "";
      if (rows.length >= MAX_ROWS) break;
    } else cell += ch;
  }
  if (cell || row.length) { row.push({ text: tidy(cell), span: 1 }); rows.push(row.slice(0, MAX_COLS)); }
  return [{ title: "", rows }];
}

// --- Writing a small .xlsx (stored zip, no compression) ---

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function zip(files: { name: string; data: string | Buffer }[]): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const data = typeof f.data === "string" ? Buffer.from(f.data, "utf8") : f.data, name = Buffer.from(f.name, "utf8"), crc = crc32(data);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(head, name, data); centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ref = (r: number, c: number) => { let s = "", n = c + 1; while (n) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); } return `${s}${r + 1}`; };

export type SheetSpec = { name: string; rows: string[][]; bold?: number[]; widths?: number[]; merges?: string[];
  /** A dropdown list on a range, from a range (both A1 style, e.g. "B3:H8" from "'Subjects'!$A$2:$A$20"). */ lists?: { range: string; source: string }[] };

/** A workbook with plain text cells, bold header rows, column widths, merges and dropdown lists. */
export function writeXlsx(sheets: SheetSpec[]): Buffer {
  const files: { name: string; data: string }[] = [
    { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` },
    { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: "xl/styles.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF2F7"/></patternFill></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FFB8C2CC"/></left><right style="thin"><color rgb="FFB8C2CC"/></right><top style="thin"><color rgb="FFB8C2CC"/></top><bottom style="thin"><color rgb="FFB8C2CC"/></bottom></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment wrapText="1" vertical="center"/></xf><xf borderId="1" applyBorder="1"><alignment wrapText="1" vertical="center"/></xf></cellXfs></styleSheet>` },
  ];
  sheets.forEach((s, i) => {
    const cols = s.widths?.length ? `<cols>${s.widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
    const rows = s.rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => v === "" && !s.bold?.includes(r) ? "" :
      `<c r="${ref(r, c)}" t="inlineStr" s="${s.bold?.includes(r) ? 1 : 2}"><is><t xml:space="preserve">${esc(v)}</t></is></c>`).join("")}</row>`).join("");
    const merges = s.merges?.length ? `<mergeCells count="${s.merges.length}">${s.merges.map(m => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "";
    const lists = s.lists?.length ? `<dataValidations count="${s.lists.length}">${s.lists.map(l => `<dataValidation type="list" allowBlank="1" showErrorMessage="0" sqref="${l.range}"><formula1>${esc(l.source)}</formula1></dataValidation>`).join("")}</dataValidations>` : "";
    files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${rows}</sheetData>${merges}${lists}</worksheet>` });
  });
  return zip(files);
}
