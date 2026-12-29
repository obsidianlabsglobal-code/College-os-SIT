import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { cache } from "react";
import { types, type FieldDef, type Pool, type QueryResult } from "pg";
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
type Direct = (text: string, values?: unknown[], /** Keep the plan on the connection under this name. */ name?: string) => Promise<QueryResult<Row>>;
type Describe = (texts: string[]) => Promise<FieldDef[][]>;
type Known = { read: boolean; /** The columns of its answer. */ fields?: FieldDef[]; /** Milliseconds of its quickest run alone, or of a whole group it was in: a busy moment does not make a read a slow one. */ quickest?: number };
type Ask = { text: string; values: unknown[]; resolve: (r: QueryResult<Row>) => void; reject: (e: unknown) => void };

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

/** The columns each statement would answer with, for all of them in one round trip. PostgreSQL only plans them; nothing is run. */
export async function describeReads(pool: Pick<Pool, "connect">, texts: string[]): Promise<FieldDef[][]> {
  type Wire = { parse(q: { name: string; text: string }): void; describe(of: { type: "S"; name: string }): void; sync(): void; stream: { cork(): void; uncork(): void } };
  const client = await pool.connect();
  try {
    return await new Promise((resolve, reject) => {
      const found: FieldDef[][] = [];
      // The form pg gives to a query class of one's own (as pg-cursor is).
      const asked = {
        submit(wire: Wire) {
          wire.stream.cork();
          for (const text of texts) { wire.parse({ name: "", text }); wire.describe({ type: "S", name: "" }); }
          wire.sync();
          wire.stream.uncork();
        },
        handleRowDescription: (message: { fields: FieldDef[] }) => { found.push(message.fields); },
        handleReadyForQuery: () => found.length === texts.length ? resolve(found) : reject(new Error("A read has no columns.")),
        handleError: reject,
      };
      client.query(asked as unknown as Parameters<typeof client.query>[0]);
    });
  } finally { client.release(); }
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

// Most of a joined request's time went into planning it, again for every view. A joined request that keeps coming back is sent under a name, so
// PostgreSQL can keep its plan; it does so only where that plan is as good as one made for the person who asks. Only the busiest few: each
// connection holds its own plans, up to five megabytes for a home page. How many, and after how many uses: poolSettings (lib/db-connect.ts).
let plans = { most: 0, after: 0 };
export const keepPlans = (most: number, after: number) => { plans = { most, after }; };
const uses = new Map<string, number>(), names = new Map<string, string | undefined>();
function planName(text: string): string | undefined {
  if (names.has(text)) return names.get(text);
  if (names.size >= plans.most) return undefined;
  if (uses.size >= REMEMBERED) uses.clear();
  const n = (uses.get(text) ?? 0) + 1;
  uses.set(text, n);
  if (n < plans.after) return undefined;
  names.set(text, `nx_${createHash("sha256").update(text).digest("hex").slice(0, 32)}`);
  return names.get(text);
}

export class ReadBatch {
  private waiting: Ask[] = [];
  constructor(private readonly direct: Direct, private readonly describe?: Describe) {}

  read(text: string, values: unknown[] = []): Promise<QueryResult<Row>> {
    const k = about(text);
    // A read seen for the first time joins the others: its columns are asked for first. One whose time is still unknown after that runs alone once.
    const fresh = this.describe && !k.fields && k.quickest === undefined;
    if (!k.read) return this.direct(text, values);
    if (!fresh && (!joinable(k) || (k.quickest ?? Infinity) > SLOW_READ_MS)) return alone(this.direct, text, values);
    return new Promise((resolve, reject) => {
      this.waiting.push({ text, values, resolve, reject });
      // After everything that is ready to run now, so all parts of the page that can ask have asked.
      if (this.waiting.length === 1) setImmediate(AsyncLocalStorage.bind(() => void this.flush()));
    });
  }

  private async flush() {
    let all = this.waiting;
    this.waiting = [];
    const unknown = [...new Set(all.map(a => a.text))].filter(text => !about(text).fields);
    if (unknown.length > 1) try {
      const found = await this.describe!(unknown);
      unknown.forEach((text, n) => { about(text).fields = found[n]; });
    } catch (error) {
      // One of them cannot be planned: each is asked by itself below. A database that cannot be reached is not asked again for each.
      if (!answered(error)) return all.forEach(a => a.reject(error));
    }
    const single = all.filter(a => !joinable(about(a.text)));
    all = all.filter(a => !single.includes(a));
    for (const a of single) void this.each([a]);
    for (let i = 0; i < all.length; i += MOST) void this.send(all.slice(i, i + MOST));
  }

  private async each(asks: Ask[], again = false) {
    const done = await Promise.all(asks.map(a => alone(this.direct, a.text, a.values, again).then(r => { a.resolve(r); return true; }, error => { a.reject(error); return false; })));
    if (again && !done.includes(true)) hopeless = Date.now();
  }

  private async send(asks: Ask[]) {
    if (asks.length === 1) return this.each(asks);
    const reads = asks.map(a => ({ ...a, fields: about(a.text).fields! })), { text, values } = joinReads(reads), name = planName(text), at = performance.now();
    try {
      const { rows: [row] } = await this.direct(text, values, name), took = performance.now() - at;
      if (took <= SLOW_READ_MS) for (const a of asks) about(a.text).quickest ??= took;
      reads.forEach((a, n) => a.resolve(readAnswer(row[`r${n}`] as unknown[][] | null, a.fields)));
    } catch (error) {
      // Whatever went wrong with a kept plan (a table changed, a pooler that keeps none), this request goes without one from now on.
      if (name) names.set(text, undefined);
      // One read of the group failed: ask each by itself, so only the part of the page that needs that one says so. When the database could
      // not be reached at all, asking many times more would only make it worse.
      const timedOut = (error as { code?: unknown })?.code === "57014";
      if (timedOut ? Date.now() - hopeless > HOPELESS_MS : answered(error)) await this.each(asks, timedOut);
      else asks.forEach(a => a.reject(error));
    }
  }
}
/** The database was there: it refused the statement, or the connection dropped while it ran. */
const answered = (error: unknown) => /^[0-9A-Z]{5}$/.test(String((error as { code?: unknown })?.code ?? "")) || isDroppedConnectionError(error);
/** Its columns are known, and none holds a file. */
const joinable = (k: Known) => Boolean(k.fields?.length) && !k.fields!.some(f => f.dataTypeID === BYTEA);

const slot = cache((direct: Direct, describe?: Describe) => new ReadBatch(direct, describe));
/** The group of the page being drawn now, or null outside a page (cache() then answers with a new one each time). */
export function pageReads(direct: Direct, describe?: Describe) {
  const batch = slot(direct, describe);
  return batch === slot(direct, describe) ? batch : null;
}
