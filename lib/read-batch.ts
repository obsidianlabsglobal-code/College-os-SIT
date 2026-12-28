import { AsyncLocalStorage } from "node:async_hooks";
import { cache } from "react";
import { types, type FieldDef, type QueryResult } from "pg";
import { isDroppedConnectionError, isIdempotentRead } from "./db-connect";

// One page asks the database for several things that do not depend on each other. Sent one by one they take a connection each, and a
// serverless server has three. While React draws a page, the plain reads its parts ask for at the same moment go to the database as one
// request here, and each part still gets exactly the answer it would have got alone. Nothing is kept: every page view asks again, with its
// own account and college in the parameters, so no answer can reach another person and no permission can be old.
//
// What is never joined: writes and anything in a transaction (they use a client, not db.query), server actions, route handlers, scripts and
// the worker (React's request store does not exist there), and a read that took long the last time (it keeps its own connection, so
// it neither holds up the others nor takes them past the statement limit with it).

export const SLOW_READ_MS = 150;
const MOST = 40, REMEMBERED = 2_000;

type Row = Record<string, unknown>;
type Direct = (text: string, values?: unknown[]) => Promise<QueryResult<Row>>;
type Known = { read: boolean; /** The columns of its answer, known after it has run once on this server. */ fields?: FieldDef[]; /** Milliseconds of its quickest run alone: a busy moment does not make a read a slow one. */ quickest?: number };
type Ask = { text: string; values: unknown[]; fields: FieldDef[]; resolve: (r: QueryResult<Row>) => void; reject: (e: unknown) => void };

/** Without the semicolon it may end with: a statement inside another cannot have one. */
const bare = (text: string) => text.trim().replace(/;$/, "");

const known = new Map<string, Known>();
function about(text: string): Known {
  let k = known.get(text);
  if (!k) {
    if (known.size >= REMEMBERED) known.clear();
    // A semicolon in a comment or in quotes ends nothing: such a read was always sent alone, one more request for its page.
    known.set(text, k = { read: isIdempotentRead(text) && (!text.replace(quotedOrParameter, "").includes(";") || !bare(text).includes(";")) });
  }
  return k;
}

// Types whose JSON value is what the pg driver itself gives: boolean, small and normal whole numbers, text, uuid, json. All others travel as
// PostgreSQL's own text and go through the driver's own parser (dates, numeric, bigint, arrays).
const asJson = new Set([16, 21, 23, 25, 114, 1043, 2950, 3802]);
const BYTEA = 17;

const quotedOrParameter = /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/|\$(\d+)/g;
/** $1 becomes $4 when three parameters stand before it. Text in quotes and comments is left as it is. */
export const shiftParameters = (sql: string, by: number) => by === 0 ? sql
  : sql.replace(quotedOrParameter, (all, n?: string) => n === undefined ? all : `$${Number(n) + by}`);

/** One statement that answers every read: a JSON list of rows for each, with the parameters numbered through. */
export function joinReads(reads: readonly { text: string; values: readonly unknown[]; fields: readonly FieldDef[] }[]) {
  const values: unknown[] = [];
  const parts = reads.map((r, n) => {
    const shift = values.length;
    values.push(...r.values);
    const sql = shiftParameters(bare(r.text), shift);
    const cells = r.fields.map((f, c) => asJson.has(f.dataTypeID) ? `c${c}` : `c${c}::text`);
    return `(SELECT json_agg(json_build_array(${cells.join(",")})) FROM (\n${sql}\n) q(${r.fields.map((_, c) => `c${c}`).join(",")})) AS r${n}`;
  });
  return { text: `SELECT ${parts.join(",\n")}`, values };
}

/** The answer of one read, in the shape and with the values the driver gives. */
export function readAnswer(cells: unknown[][] | null, fields: FieldDef[]): QueryResult<Row> {
  const parse = fields.map(f => asJson.has(f.dataTypeID) ? null : types.getTypeParser(f.dataTypeID, "text"));
  const rows = (cells ?? []).map(list => {
    const row: Row = {};
    fields.forEach((f, c) => {
      const value = list[c], p = parse[c];
      row[f.name] = value === null || !p ? value : p(value as string);
    });
    return row;
  });
  return { command: "SELECT", rowCount: rows.length, oid: 0, rows, fields };
}

/** Runs one read by itself and remembers what its answer looks like and how long it takes. `again`: its group ran into the statement limit,
 * so only this run counts. */
async function alone(direct: Direct, text: string, values?: unknown[], again = false) {
  const at = performance.now(), k = about(text), result = await direct(text, values).catch(error => {
    // It ran into the statement limit alone: until it has answered once, it is asked alone, and the rest of the page does not wait for it twice.
    if ((error as { code?: unknown })?.code === "57014") k.quickest = Infinity;
    throw error;
  }), took = performance.now() - at;
  k.fields = result.fields;
  k.quickest = again ? took : Math.min(took, k.quickest ?? took);
  return result;
}

// When every read of a group ran into the statement limit even by itself, the database is not slow at one thing: for a while nothing is asked twice.
const HOPELESS_MS = 15_000;
let hopeless = 0;

export class ReadBatch {
  private waiting: Ask[] = [];
  constructor(private readonly direct: Direct) {}

  read(text: string, values: unknown[] = []): Promise<QueryResult<Row>> {
    const k = about(text);
    if (!k.read) return this.direct(text, values);
    if (!k.fields?.length || (k.quickest ?? 0) > SLOW_READ_MS || k.fields.some(f => f.dataTypeID === BYTEA)) return alone(this.direct, text, values);
    const fields = k.fields;
    return new Promise((resolve, reject) => {
      this.waiting.push({ text, values, fields, resolve, reject });
      // After everything that is ready to run now, so all parts of the page that can ask have asked.
      if (this.waiting.length === 1) setImmediate(AsyncLocalStorage.bind(() => this.flush()));
    });
  }

  private flush() {
    const all = this.waiting;
    this.waiting = [];
    for (let i = 0; i < all.length; i += MOST) void this.send(all.slice(i, i + MOST));
  }

  private async send(asks: Ask[]) {
    const each = async (again = false) => {
      const done = await Promise.all(asks.map(a => alone(this.direct, a.text, a.values, again).then(r => { a.resolve(r); return true; }, error => { a.reject(error); return false; })));
      if (again && !done.includes(true)) hopeless = Date.now();
    };
    if (asks.length === 1) return each();
    try {
      const { text, values } = joinReads(asks), { rows: [row] } = await this.direct(text, values);
      asks.forEach((a, n) => a.resolve(readAnswer(row[`r${n}`] as unknown[][] | null, a.fields)));
    } catch (error) {
      // One read of the group failed: ask each by itself, so only the part of the page that needs that one says so. When the database could
      // not be reached at all, asking many times more would only make it worse.
      const code = String((error as { code?: unknown })?.code ?? ""), timedOut = code === "57014";
      if (timedOut ? Date.now() - hopeless > HOPELESS_MS : /^[0-9A-Z]{5}$/.test(code) || isDroppedConnectionError(error)) await each(timedOut);
      else asks.forEach(a => a.reject(error));
    }
  }
}

const slot = cache((direct: Direct) => new ReadBatch(direct));
/** The group of the page being drawn now, or null outside a page (cache() then answers with a new one each time). */
export function pageReads(direct: Direct) {
  const batch = slot(direct);
  return batch === slot(direct) ? batch : null;
}
