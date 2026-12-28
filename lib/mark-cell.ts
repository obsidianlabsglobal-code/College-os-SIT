// One box of a marks sheet and what a full sheet says. Used by the server's rules and by the page that types, so both read a box the same way.

export type Entry = { marks: number | null; absent: boolean };
/** Parses one grid cell: blank is "not entered", AB (any case) is absent, otherwise a mark in steps of 0.5 from 0 to max. */
export function parseCell(raw: string, max: number): Entry | null | "invalid" {
  const text = raw.trim();
  if (!text) return null;
  if (/^(ab|absent)$/i.test(text)) return { marks: null, absent: true };
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return "invalid";
  const marks = Number(text);
  return marks <= max && Number.isInteger(marks * 2) ? { marks, absent: false } : "invalid";
}
export const cellText = (e: Entry | undefined | null) => !e ? "" : e.absent ? "AB" : String(e.marks);

export type SheetSummary = { students: number; marked: number; absent: number; empty: number; wrong: number; highest: { name: string; marks: number } | null; lowest: { name: string; marks: number } | null };
/** What will go out: how many marks, how many absent, how many boxes are still empty, and the highest and lowest mark with the names. */
export function sheetSummary(rows: readonly { name: string; value: string }[], max: number): SheetSummary {
  const read = rows.map(r => ({ name: r.name, cell: parseCell(r.value, max) }));
  const scored = read.flatMap(r => r.cell && r.cell !== "invalid" && r.cell.marks !== null ? [{ name: r.name, marks: r.cell.marks }] : []);
  const end = (better: (a: number, b: number) => boolean) => scored.reduce<{ name: string; marks: number } | null>((best, r) => !best || better(r.marks, best.marks) ? r : best, null);
  return { students: rows.length, marked: scored.length, absent: read.filter(r => r.cell && r.cell !== "invalid" && r.cell.absent).length, empty: read.filter(r => r.cell === null).length,
    wrong: read.filter(r => r.cell === "invalid").length, highest: end((a, b) => a > b), lowest: end((a, b) => a < b) };
}
