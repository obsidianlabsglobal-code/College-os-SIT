import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { holdsDuty } from "./delegation";
import { tellNextInQueue, wakePhones } from "./operations";
import { parseCsv } from "./roster-import";
import type { Scope } from "./scope";

// AD-025: external library integration without a network. The office (or the library desk) loads a catalogue file exported
// from another library system: a CSV with either plain headers (title,author,isbn,copies) or MARC-style field tags
// (245a,100a,020a,copies; "245$a" also works). Loading only stages the rows and marks each one that duplicates a holding
// (same ISBN, or same title and author) or an earlier line of the file. Nothing reaches the holdings until the office
// reviews the rows and applies them; the office may also discard the file. The file is fictional test data.
const unavailable = () => new WorkflowError("This action is unavailable.");
const MAX_ROWS = 1000;
const headers: Record<string, "title" | "author" | "isbn" | "copies"> = {
  title: "title", author: "author", isbn: "isbn", copies: "copies", "245a": "title", "100a": "author", "020a": "isbn",
};
const normal = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
/** Hyphens and spaces removed; a 10- or 13-digit ISBN, or null when the cell is empty. Throws on anything else. */
export function cleanIsbn(raw: string) {
  const value = raw.replace(/[\s-]/g, "").toUpperCase();
  if (!value) return null;
  if (!/^([0-9]{9}[0-9X]|[0-9]{13})$/.test(value)) throw new Error("bad isbn");
  return value;
}

export type ParsedRow = { line: number; title: string; author: string; isbn: string | null; copies: number };
/** Parse and check a catalogue file. Returns the rows, or plain-language problems with their line numbers. */
export function parseCatalogue(text: string): { rows: ParsedRow[]; problems: string[] } {
  const table = parseCsv(text.replace(/^﻿/, ""));
  if (!table.length) return { rows: [], problems: ["The file is empty."] };
  const columns = table[0].map(h => headers[h.trim().toLowerCase().replace("$", "")]);
  const at = (name: string) => columns.indexOf(name as never);
  if (at("title") < 0 || at("author") < 0) return { rows: [], problems: ["The first line must name the columns: title, author, isbn and copies (or 245a, 100a, 020a and copies)."] };
  if (table.length - 1 > MAX_ROWS) return { rows: [], problems: [`A file can hold at most ${MAX_ROWS} books.`] };
  if (table.length < 2) return { rows: [], problems: ["The file has no books after its first line."] };
  const rows: ParsedRow[] = [], problems: string[] = [];
  table.slice(1).forEach((cells, n) => {
    const line = n + 2, cell = (name: string) => at(name) < 0 ? "" : (cells[at(name)] ?? "").trim();
    const title = cell("title"), author = cell("author"), copiesText = cell("copies") || "1";
    let isbn: string | null = null;
    if (!title || title.length > 200) problems.push(`Line ${line}: the title is missing or longer than 200 characters.`);
    if (!author || author.length > 160) problems.push(`Line ${line}: the author is missing or longer than 160 characters.`);
    try { isbn = cleanIsbn(cell("isbn")); } catch { problems.push(`Line ${line}: the ISBN must have 10 or 13 digits.`); }
    const copies = Number(copiesText);
    if (!/^[0-9]+$/.test(copiesText) || copies < 1 || copies > 500) problems.push(`Line ${line}: copies must be a whole number from 1 to 500.`);
    rows.push({ line, title, author, isbn, copies });
  });
  return { rows: problems.length ? [] : rows, problems: problems.slice(0, 20) };
}

const stageInput = z.object({ source: z.string().trim().min(1).max(120), filename: z.string().trim().min(1).max(200), text: z.string().min(1).max(500_000) });
/** Stage a catalogue file for review, marking duplicates. Only checked files are stored. */
export function stageCatalogue(scope: Scope, raw: unknown) {
  const input = stageInput.parse(raw);
  const parsed = parseCatalogue(input.text);
  if (parsed.problems.length) throw new WorkflowError(parsed.problems.join(" "));
  return transaction(async client => {
    const { rows: [{ ok }] } = await client.query<{ ok: boolean }>(`SELECT ${holdsDuty("library")} AS ok`, [scope.institution, scope.account, scope.role]);
    if (!ok) throw unavailable();
    const { rows: holdings } = await client.query<{ id: string; title: string; author: string; isbn: string | null }>(
      "SELECT id,title,author,isbn FROM library_item WHERE institution_id=$1", [scope.institution]);
    const byIsbn = new Map(holdings.filter(h => h.isbn).map(h => [h.isbn!, h.id]));
    const byName = new Map(holdings.map(h => [`${normal(h.title)}|${normal(h.author)}`, h.id]));
    const seen = new Set<string>();
    const staged = parsed.rows.map(r => {
      const name = `${normal(r.title)}|${normal(r.author)}`;
      const match = (r.isbn && byIsbn.get(r.isbn)) || byName.get(name) || null;
      const repeat = (r.isbn && seen.has(`isbn:${r.isbn}`)) || seen.has(`name:${name}`);
      if (r.isbn) seen.add(`isbn:${r.isbn}`);
      seen.add(`name:${name}`);
      const duplicate = match ? "holding" : repeat ? "file" : "none";
      return { ...r, match, duplicate, action: duplicate === "none" ? "add" : "skip" };
    });
    const { rows: [batch] } = await client.query<{ id: string }>("INSERT INTO library_import (institution_id,source,filename,uploaded_by) VALUES ($1,$2,$3,$4) RETURNING id",
      [scope.institution, input.source, input.filename, scope.account]);
    await client.query(`INSERT INTO library_import_row (institution_id,import_id,line,title,author,isbn,copies,duplicate,match_id,action)
      SELECT $1,$2,* FROM unnest($3::int[],$4::text[],$5::text[],$6::text[],$7::int[],$8::text[],$9::uuid[],$10::text[])`,
    [scope.institution, batch.id, staged.map(r => r.line), staged.map(r => r.title), staged.map(r => r.author), staged.map(r => r.isbn),
      staged.map(r => r.copies), staged.map(r => r.duplicate), staged.map(r => r.match), staged.map(r => r.action)]);
    await audit(client, scope, batch.id, "library.import_staged", staged.length);
    return { id: batch.id, rows: staged.length, duplicates: staged.filter(r => r.duplicate !== "none").length };
  });
}

export type ImportRow = { line: number; title: string; author: string; isbn: string | null; copies: number; duplicate: "none" | "holding" | "file";
  match: string | null; action: "add" | "add_copies" | "skip" };
export type CatalogueImport = { id: string; source: string; filename: string; state: "review" | "applied" | "discarded"; uploaded_by: string; uploaded_at: Date;
  decided_by: string | null; decided_at: Date | null; added: number | null; merged: number | null; skipped: number | null; rows: ImportRow[] };
/** The office and the library desk: recent catalogue files, with rows for those awaiting review. */
export async function catalogueImports(scope: Scope): Promise<CatalogueImport[]> {
  const { rows } = await db.query<Omit<CatalogueImport, "rows">>(`SELECT i.id,i.source,i.filename,i.state,u.name AS uploaded_by,i.uploaded_at,d.name AS decided_by,i.decided_at,
      i.added,i.merged,i.skipped FROM library_import i JOIN "user" u ON u.id=i.uploaded_by LEFT JOIN "user" d ON d.id=i.decided_by
    WHERE i.institution_id=$1 AND ${holdsDuty("library")} ORDER BY (i.state='review') DESC,i.uploaded_at DESC LIMIT 20`, [scope.institution, scope.account, scope.role]);
  const review = rows.filter(r => r.state === "review").map(r => r.id);
  const { rows: lines } = review.length ? await db.query<ImportRow & { import_id: string }>(`SELECT r.import_id,r.line,r.title,r.author,r.isbn,r.copies,r.duplicate,
      b.title AS match,r.action FROM library_import_row r LEFT JOIN library_item b ON (b.institution_id,b.id)=(r.institution_id,r.match_id)
    WHERE r.institution_id=$1 AND r.import_id=ANY($2::uuid[]) ORDER BY r.line`, [scope.institution, review]) : { rows: [] };
  return rows.map(r => ({ ...r, rows: lines.filter(l => l.import_id === r.id).map(l => { const copy: Partial<typeof l> = { ...l }; delete copy.import_id; return copy as ImportRow; }) }));
}

async function lockReview(client: PoolClient, scope: Scope, id: string) {
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account]);
  if (scope.role !== "admin" || !rowCount) throw unavailable();
  const { rows: [batch] } = await client.query<{ state: string }>("SELECT state FROM library_import WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, id]);
  if (!batch) throw unavailable();
  if (batch.state !== "review") throw new WorkflowError("This file has already been applied or discarded.");
}

const actionInput = z.object({ import: z.uuid(), line: z.coerce.number().int().min(2).max(1001), action: z.enum(["add", "add_copies", "skip"]) });
/** The office's review: add a new book as a holding, add its copies to the matching holding, or skip it. A line that
 * repeats an earlier line of the file can only be skipped. */
export function reviewImportRow(scope: Scope, raw: unknown) {
  const input = actionInput.parse(raw);
  return transaction(async client => {
    await lockReview(client, scope, input.import);
    const { rows: [row] } = await client.query<{ duplicate: string }>("SELECT duplicate FROM library_import_row WHERE institution_id=$1 AND import_id=$2 AND line=$3",
      [scope.institution, input.import, input.line]);
    if (!row) throw unavailable();
    const allowed = { none: ["add", "skip"], holding: ["add_copies", "skip"], file: ["skip"] }[row.duplicate] ?? [];
    if (!allowed.includes(input.action)) throw new WorkflowError(row.duplicate === "holding"
      ? "This book is already held: add its copies to that holding or skip it." : row.duplicate === "file"
        ? "This line repeats an earlier line of the file, so it is skipped." : "Choose to add or skip this book.");
    await client.query("UPDATE library_import_row SET action=$4 WHERE institution_id=$1 AND import_id=$2 AND line=$3", [scope.institution, input.import, input.line, input.action]);
  });
}

/** The office applies a reviewed file: new holdings are added and matched holdings gain copies, all in one transaction. */
export async function applyImport(scope: Scope, id: unknown) {
  const batch = z.uuid().parse(id);
  const phones: string[] = [];
  const done = await transaction(async client => {
    await lockReview(client, scope, batch);
    const { rows } = await client.query<{ line: number; title: string; author: string; isbn: string | null; copies: number; match_id: string | null; action: string }>(
      "SELECT line,title,author,isbn,copies,match_id,action FROM library_import_row WHERE institution_id=$1 AND import_id=$2 ORDER BY line", [scope.institution, batch]);
    let added = 0, merged = 0, skipped = 0;
    for (const r of rows) {
      if (r.action === "skip") { skipped++; continue; }
      if (r.action === "add_copies") {
        const { rowCount } = await client.query("UPDATE library_item SET copies=copies+$3 WHERE institution_id=$1 AND id=$2 AND copies+$3 <= 500",
          [scope.institution, r.match_id, r.copies]);
        if (!rowCount) throw new WorkflowError(`Line ${r.line}: the matching holding would pass 500 copies.`);
        // OP-004: added copies go to the people waiting for this title, who are told in this transaction.
        phones.push(...await tellNextInQueue(client, scope, r.match_id!));
        merged++;
        continue;
      }
      // A holding added since the file was loaded must not be duplicated now.
      const { rowCount: taken } = await client.query(`SELECT 1 FROM library_item WHERE institution_id=$1 AND ((isbn IS NOT NULL AND isbn=$2)
        OR (lower(title)=lower($3) AND lower(author)=lower($4)))`, [scope.institution, r.isbn, r.title, r.author]);
      if (taken) throw new WorkflowError(`Line ${r.line}: this book is now already held. Discard the file and load it again.`);
      await client.query("INSERT INTO library_item (institution_id,title,author,copies,isbn,created_by) VALUES ($1,$2,$3,$4,$5,$6)",
        [scope.institution, r.title, r.author, r.copies, r.isbn, scope.account]);
      added++;
    }
    await client.query("UPDATE library_import SET state='applied',decided_by=$3,decided_at=clock_timestamp(),added=$4,merged=$5,skipped=$6 WHERE institution_id=$1 AND id=$2",
      [scope.institution, batch, scope.account, added, merged, skipped]);
    await audit(client, scope, batch, "library.import_applied", added + merged);
    return { added, merged, skipped };
  });
  await wakePhones(phones);
  return done;
}

export function discardImport(scope: Scope, id: unknown) {
  const batch = z.uuid().parse(id);
  return transaction(async client => {
    await lockReview(client, scope, batch);
    await client.query("UPDATE library_import SET state='discarded',decided_by=$3,decided_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
      [scope.institution, batch, scope.account]);
    await audit(client, scope, batch, "library.import_discarded");
  });
}
