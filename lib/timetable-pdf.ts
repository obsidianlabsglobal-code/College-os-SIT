import { FileReadError, type Table, type TableCell } from "./office-files";

// Reads the timetable grid out of a PDF that holds real text (a PDF saved from Excel or Word). A PDF stores each piece of text
// with its position and no table, so the grid is rebuilt from positions: the day labels (MON, Tuesday, ...) give the rows, the
// header text above the first day gives the columns, and every piece of text joins the row and column it sits in. A scanned
// PDF is a picture with no text; it is refused here with a plain message.

export type Word = { text: string; x0: number; x1: number; y: number; h: number };

const dayWord = /^(mon|tue|tues|wed|thu|thur|thurs|fri|sat)(day|nesday|rsday|urday|sday)?\.?$/i;

/** Pieces of text on one page, top to bottom (y grows downward). Rotated text (a vertical "LUNCH BREAK") is skipped. */
async function pageWords(bytes: Uint8Array) {
  const { getDocumentProxy } = await import("unpdf");
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, disableFontFace: true, useSystemFonts: false } as Parameters<typeof getDocumentProxy>[1]);
  } catch {
    throw new FileReadError("This PDF can't be opened. It may be damaged or locked with a password.");
  }
  const pages: Word[][] = [];
  for (let n = 1; n <= Math.min(pdf.numPages, 6); n++) {
    const page = await pdf.getPage(n);
    const { height } = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const words: Word[] = [];
    for (const item of content.items as { str?: string; transform?: number[]; width?: number; height?: number }[]) {
      const text = item.str?.trim();
      const t = item.transform;
      if (!text || !t || Math.abs(t[1]) > 0.01 || Math.abs(t[2]) > 0.01) continue;
      const h = Math.abs(t[3]) || item.height || 10;
      words.push({ text, x0: t[4], x1: t[4] + (item.width ?? text.length * h * 0.5), y: height - t[5], h });
    }
    pages.push(words);
  }
  return pages;
}

/** Joins neighbouring pieces on one line into cells (a wide gap starts a new cell). */
function lineCells(words: Word[]) {
  const sorted = [...words].sort((a, b) => a.x0 - b.x0);
  const cells: Word[] = [];
  for (const w of sorted) {
    const last = cells.at(-1);
    if (last && w.x0 - last.x1 < Math.max(4, w.h * 0.9)) { last.text += (w.x0 - last.x1 > w.h * 0.15 ? " " : "") + w.text; last.x1 = Math.max(last.x1, w.x1); }
    else cells.push({ ...w });
  }
  return cells;
}

function lines(words: Word[]) {
  const sorted = [...words].sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const out: Word[][] = [];
  for (const w of sorted) {
    const line = out.at(-1);
    if (line && Math.abs(line[0].y - w.y) < Math.min(line[0].h, w.h) * 0.5) line.push(w); else out.push([w]);
  }
  return out.map(l => ({ y: l.reduce((s, w) => s + w.y, 0) / l.length, h: Math.max(...l.map(w => w.h)), cells: lineCells(l) }));
}

/** Rebuilds the grid of one page from positioned words. Exported for the photo reader's tests. */
export function gridFromWords(words: Word[], title = ""): Table | null {
  const all = lines(words);
  const dayLines = all.filter(l => l.cells.length > 0 && dayWord.test(l.cells[0].text.split(/\s+/)[0]));
  if (dayLines.length < 2) return null;
  const firstDay = dayLines[0].y, gap = (dayLines.at(-1)!.y - firstDay) / Math.max(1, dayLines.length - 1);
  // Header: the lines just above the first day (up to three row heights).
  const header = all.filter(l => l.y < firstDay - gap * 0.45 && l.y > firstDay - gap * 4.5);
  // Column positions come from header lines with several cells (a title line spanning the page is one cell and is ignored),
  // leaving out any cell much wider than the others.
  const headerCells = header.filter(l => l.cells.length >= 3).flatMap(l => l.cells);
  const widths = headerCells.map(c => c.x1 - c.x0).sort((a, b) => a - b), median = widths[Math.floor(widths.length / 2)] ?? 0;
  const anchorsRaw = headerCells.filter(c => c.x1 - c.x0 <= median * 2.5).map(c => ({ x0: c.x0, x1: c.x1 })).sort((a, b) => (a.x0 + a.x1) - (b.x0 + b.x1));
  const anchors: { x0: number; x1: number }[] = [];
  for (const a of anchorsRaw) {
    const last = anchors.at(-1);
    if (last && a.x0 < last.x1 - 1) { last.x0 = Math.min(last.x0, a.x0); last.x1 = Math.max(last.x1, a.x1); } else anchors.push({ ...a });
  }
  // The day label column is the left edge, whether or not the header names it.
  const left = Math.min(...dayLines.map(l => l.cells[0].x1));
  if (!anchors.length || anchors[0].x0 > left) anchors.unshift({ x0: Math.min(...dayLines.map(l => l.cells[0].x0)), x1: left });
  const centers = anchors.map(a => (a.x0 + a.x1) / 2);
  const place = (c: Word) => {
    const covered = centers.map((x, i) => [x, i] as const).filter(([x]) => x >= c.x0 - 1 && x <= c.x1 + 1).map(([, i]) => i);
    if (covered.length) return { col: covered[0], span: covered.length };
    const mid = (c.x0 + c.x1) / 2;
    return { col: centers.reduce((best, x, i) => Math.abs(x - mid) < Math.abs(centers[best] - mid) ? i : best, 0), span: 1 };
  };
  const emptyRow = () => centers.map((): TableCell => ({ text: "", span: 1 }));
  const fill = (row: TableCell[], cells: Word[]) => {
    for (const c of cells) {
      const { col, span } = place(c);
      row[col] = { text: row[col].text ? `${row[col].text}\n${c.text}` : c.text, span: Math.max(row[col].span, span) };
      for (let i = col + 1; i < col + span; i++) row[i] = { text: "", span: 0 };
    }
  };
  const rows: TableCell[][] = [];
  // Header lines become one combined header row per line.
  for (const l of header) { const row = emptyRow(); fill(row, l.cells); rows.push(row); }
  // Each day collects every line nearer to it than to the next day (a wrapped cell sits on two lines).
  const bands = dayLines.map((l, i) => ({ top: i === 0 ? l.y - gap * 0.45 : (dayLines[i - 1].y + l.y) / 2,
    bottom: i === dayLines.length - 1 ? l.y + gap * 0.8 : (l.y + dayLines[i + 1].y) / 2 }));
  for (const band of bands) {
    const row = emptyRow();
    fill(row, all.filter(l => l.y >= band.top && l.y < band.bottom).flatMap(l => l.cells).sort((a, b) => a.y - b.y));
    rows.push(row);
  }
  // Lines below the grid (a course list) keep their own cells, left to right.
  // Lines below the grid (a course list) are laid out on the columns of their widest line, so an empty cell keeps its place.
  // A line that starts to the right of the line above it is that row's wrapped text ("Fundamentals" under "Electric Vehicle").
  const below = all.filter(l => l.y >= bands.at(-1)!.bottom);
  const guide = below.reduce<Word[] | null>((best, l) => !best || l.cells.length > best.length ? l.cells : best, null);
  const at = (c: Word) => { const mid = (c.x0 + c.x1) / 2; return guide!.reduce((best, g, k) => Math.abs((g.x0 + g.x1) / 2 - mid) < Math.abs((guide![best].x0 + guide![best].x1) / 2 - mid) ? k : best, 0); };
  let previous: { x0: number; x1: number; y: number } | null = null;
  for (const l of below) {
    const wrapped = previous && l.cells[0].x0 > previous.x1 + 2 && l.y - previous.y < l.h * 1.8;
    const row: TableCell[] = wrapped ? rows.at(-1)! : guide!.map((): TableCell => ({ text: "", span: 1 }));
    for (const c of l.cells) { const i = at(c); row[i] = { text: row[i].text ? `${row[i].text} ${c.text}` : c.text, span: 1 }; }
    if (!wrapped) { rows.push(row); previous = { x0: l.cells[0].x0, x1: l.cells[0].x1, y: l.y }; }
  }
  // Lines above the header (college name, semester, room) become the title.
  const above = all.filter(l => l.y <= firstDay - gap * 4.5).map(l => l.cells.map(c => c.text).join("  "));
  return { title: [title, ...above].filter(Boolean).join("\n"), rows };
}

export async function readPdf(bytes: Uint8Array): Promise<Table[]> {
  const pages = await pageWords(bytes);
  if (!pages.some(p => p.length)) {
    throw new FileReadError("This PDF is a scanned picture, so it has no text to read. Upload the Excel or Word file of the timetable, a photo of it, or fill the sample sheet.");
  }
  const tables = pages.map((words, i) => gridFromWords(words, pages.length > 1 ? `Page ${i + 1}` : "")).filter((t): t is Table => t !== null);
  if (!tables.length) throw new FileReadError("No timetable grid was found in this PDF. Each row of days should start with the day's name (MON, Tuesday...).");
  return tables;
}
