import { z } from "zod";
import { FileReadError, type Table } from "./office-files";

// Reading a photo (or a scanned PDF) of a timetable needs a model that can see. A free reader that runs without any account
// (Tesseract) was tried on a real phone photo of a college timetable and misread most subject codes (BEE501 as "ugesor",
// BEE515C as "BEESISC"), which would put the wrong subject in a period, so it is not used. When the college sets up Google's
// Gemini API (its free tier needs only a Google account and a key), a photo is sent to it once, to copy the table cell by
// cell; the same strict matching as for an Excel file then runs on that copy, and the person checks it before saving.
//
// Settings: TIMETABLE_PHOTO_READER=gemini, GEMINI_API_KEY, TIMETABLE_PHOTO_MODEL (the Gemini model id). Off without all three.

export const photoReaderOn = (env: Record<string, string | undefined> = process.env) =>
  env.TIMETABLE_PHOTO_READER === "gemini" && Boolean(env.GEMINI_API_KEY) && Boolean(env.TIMETABLE_PHOTO_MODEL);

const answer = z.object({ tables: z.array(z.object({ title: z.string().max(600).default(""),
  rows: z.array(z.array(z.object({ text: z.string().max(400), span: z.number().int().min(0).max(40) })).max(40)).max(200) })).min(1).max(8) });

const instructions = `Copy the timetable in this file exactly, as tables of cells.
- Return every table you see: the timetable grid, and the course list (codes, titles, faculty) as a second table if there is one.
- One row per printed row, starting with the header rows (period numbers, period times) and then one row per day.
- Copy each cell's text exactly as printed. Do not correct, expand or guess codes or names. If a cell can't be read, write "?".
- A cell merged across several columns: give its text once with "span" set to the number of columns, then one cell with span 0 for each other column it covers.
- A cell merged down several rows (like a vertical "LUNCH BREAK"): repeat its text in every row it covers.
- Empty cells: text "" and span 1. Every row of a table has the same number of columns once spans are counted.
- "title": the heading text above that table (college, semester, room number), or "".`;

const schema = { type: "OBJECT", properties: { tables: { type: "ARRAY", items: { type: "OBJECT", properties: {
  title: { type: "STRING" }, rows: { type: "ARRAY", items: { type: "ARRAY", items: { type: "OBJECT",
    properties: { text: { type: "STRING" }, span: { type: "INTEGER" } }, required: ["text", "span"] } } } }, required: ["title", "rows"] } } }, required: ["tables"] };

export async function readPhoto(bytes: Uint8Array, mime: string, deps: { fetch?: typeof fetch; env?: Record<string, string | undefined> } = {}): Promise<Table[]> {
  const env = deps.env ?? process.env;
  if (!photoReaderOn(env)) {
    throw new FileReadError("Photos and scanned pages can't be read yet. Upload the Excel, Word or PDF file of the timetable, or fill the sample sheet.");
  }
  const send = deps.fetch ?? fetch;
  let response: Response;
  try {
    response = await send(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.TIMETABLE_PHOTO_MODEL!)}:generateContent`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(Number(env.TIMETABLE_PHOTO_TIMEOUT_MS) || 45000),
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY! },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data: Buffer.from(bytes).toString("base64") } }, { text: instructions }] }],
        generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: schema, maxOutputTokens: 16000 } }),
    });
  } catch {
    throw new FileReadError("The photo reader didn't answer in time. Try again, or upload the Excel or PDF file.");
  }
  if (response.status === 429) throw new FileReadError("The photo reader is busy (its free daily limit may be used up). Try again later, or upload the Excel or PDF file.");
  if (!response.ok) throw new FileReadError("The photo reader couldn't read this file. Try a clearer, straight photo, or upload the Excel or PDF file.");
  const body = await response.json().catch(() => null) as { candidates?: { content?: { parts?: { text?: string }[] } }[] } | null;
  const text = body?.candidates?.[0]?.content?.parts?.map(p => p.text ?? "").join("") ?? "";
  let parsed;
  try { parsed = answer.parse(JSON.parse(text)); } catch { throw new FileReadError("The photo reader's copy of the timetable was incomplete. Try a clearer photo, or upload the Excel or PDF file."); }
  // An unreadable cell keeps its "?", so it shows in the draft as a class to check instead of vanishing.
  return parsed.tables.map(t => ({ title: t.title, rows: t.rows.map(r => r.map(c => ({ text: c.text.trim(), span: c.span }))) }));
}
