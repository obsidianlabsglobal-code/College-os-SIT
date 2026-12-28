// Runs the app's real server actions and route handlers the way the browser reaches them, for refusal tests: a real session
// cookie, the real scope() check, real PostgreSQL as the app's own database role. Everything happens inside one database
// transaction that is rolled back at the end, so nothing is left behind and one case cannot disturb another.
import "../../scripts/environment";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { Client, type Pool, type PoolClient } from "pg";

export const load = createRequire(import.meta.url);
const jar = new Map<string, string>();
let extraHeaders: Record<string, string> = {};
// Patched before any app module is imported (the caller imports the app through load() below).
Object.assign(load("next/headers"), {
  headers: async () => new Headers({ host: "127.0.0.1:3000", origin: process.env.BETTER_AUTH_URL ?? "", "x-forwarded-for": "198.51.100.7",
    ...extraHeaders, ...(jar.size ? { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") } : {}) }),
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name)! } : undefined, getAll: () => [], has: (name: string) => jar.has(name),
    set: () => undefined, delete: () => undefined, toString: () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ") }),
});
const nothing = () => undefined;
Object.assign(load("next/cache"), { revalidatePath: nothing, revalidateTag: nothing, updateTag: nothing, refresh: nothing, unstable_noStore: nothing });
const after = nothing;
try { Object.defineProperty(load("next/server"), "after", { value: after, configurable: true, writable: true }); } catch { /* the real one throws outside a request; only the ones that use it notice */ }

type Statement = { text: string; values?: unknown[] };
/** One connection, inside one open transaction. BEGIN, COMMIT and ROLLBACK from the app become savepoints. */
export class Stage {
  readonly client = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  private queue: Promise<unknown> = Promise.resolve();
  private count = 0;
  private skip = new Set<string>();

  async open(logs: string[]) {
    this.skip = new Set(logs);
    await this.client.connect();
    this.client.on("error", nothing);
    await this.client.query("BEGIN");
  }
  async close() { await this.client.query("ROLLBACK").catch(nothing); await this.client.end(); }

  /** As the database owner: used only to set up fictional records and to compare tables. */
  owner<R = Record<string, unknown>>(text: string, values?: unknown[]) {
    if (/^(savepoint|rollback|release)/i.test(text)) return this.lock(async () => (await this.client.query(text)).rows as R[]);
    return this.lock(async () => {
      const name = `o${++this.count}`;
      await this.client.query("RESET ROLE");
      await this.client.query(`SAVEPOINT ${name}`);
      try { const { rows } = await this.client.query(text, values); await this.client.query(`RELEASE SAVEPOINT ${name}`); return rows as R[]; }
      catch (error) { await this.undo(name); throw error; }
    });
  }
  /** Puts everything since the savepoint back and lets the savepoint go too: one that stays open would hold a lock and sit around all that follows. */
  private async undo(name: string) { await this.client.query(`ROLLBACK TO SAVEPOINT ${name}`); return this.client.query(`RELEASE SAVEPOINT ${name}`); }
  private lock<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(nothing);
    return next;
  }
  private async guarded(statement: Statement, inside = false) {
    // The app's own savepoints must stay on the connection, not inside one of ours.
    if (/^\s*(savepoint|release|rollback to)\b/i.test(statement.text)) return this.client.query(statement.text);
    // Inside a transaction of the app a failed statement spoils it until its ROLLBACK, as it does for real. Its own savepoint is enough:
    // one for each statement would leave thousands of locks behind in this one long transaction.
    if (inside) { await this.client.query("SET LOCAL ROLE nexus_app"); return this.client.query(statement.text, statement.values); }
    const name = `s${++this.count}`;
    await this.client.query(`SAVEPOINT ${name}`);
    await this.client.query("SET LOCAL ROLE nexus_app");
    try {
      const result = await this.client.query(statement.text, statement.values);
      await this.client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) { await this.undo(name); throw error; }
  }
  /** What the app sees as its connection pool. */
  pool(): Pool {
    const query = (first: string | { text: string; values?: unknown[] }, second?: unknown, third?: unknown, inside = false) => {
      const statement = typeof first === "string" ? { text: first, values: Array.isArray(second) ? second : undefined } : { text: first.text, values: first.values ?? (Array.isArray(second) ? second : undefined) };
      const callback = [second, third].find(value => typeof value === "function") as undefined | ((error: unknown, result?: unknown) => void);
      const result = this.lock(() => this.guarded(statement, inside));
      if (!callback) return result;
      result.then(value => callback(undefined, value), error => callback(error));
      return undefined;
    };
    const connection = () => {
      const open: string[] = [];
      const own = (first: string | { text: string; values?: unknown[] }, second?: unknown, third?: unknown) => {
        const text = (typeof first === "string" ? first : first.text).trim();
        const word = /^(begin|start transaction|commit|end|rollback)\b(?!\s+to)/i.exec(text)?.[1].toLowerCase();
        if (!word) return query(first, second, third, open.length > 0);
        const done = this.lock(async () => {
          if (word === "begin" || word === "start transaction") {
            const name = `t${++this.count}`;
            open.push(name);
            return this.client.query(`SAVEPOINT ${name}`);
          }
          const name = open.pop();
          if (!name) return { rows: [], rowCount: 0 };
          if (word === "rollback") return this.undo(name);
          // A real COMMIT also checks the rules that wait for the end of a transaction.
          try { await this.client.query("SET CONSTRAINTS ALL IMMEDIATE"); await this.client.query("SET CONSTRAINTS ALL DEFERRED"); }
          catch (error) { await this.undo(name); throw error; }
          return this.client.query(`RELEASE SAVEPOINT ${name}`);
        });
        const callback = [second, third].find(value => typeof value === "function") as undefined | ((error: unknown, result?: unknown) => void);
        if (!callback) return done;
        done.then(value => callback(undefined, value), error => callback(error));
        return undefined;
      };
      return { query: own, release: nothing, on: nothing, off: nothing, once: nothing, removeListener: nothing } as unknown as PoolClient;
    };
    const connect = (callback?: (error: undefined, client: PoolClient, done: () => void) => void) => {
      const client = connection();
      if (callback) return void callback(undefined, client, nothing);
      return Promise.resolve(client);
    };
    return { query: (first: string | { text: string; values?: unknown[] }, second?: unknown, third?: unknown) => query(first, second, third), connect, on: nothing, end: async () => undefined } as unknown as Pool;
  }

  private async touched() {
    const rows = await this.owner<{ name: string; n: string }>(`SELECT format('%I', relname) AS name, (n_tup_ins + n_tup_upd + n_tup_del)::text AS n
      FROM pg_stat_xact_user_tables WHERE schemaname='public' AND n_tup_ins + n_tup_upd + n_tup_del > 0`);
    return new Map(rows.map(row => [row.name, row.n]));
  }
  private async hash(table: string, college?: string) {
    if (college) {
      const [{ scoped }] = await this.owner<{ scoped: boolean }>("SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=$1::regclass AND attname='institution_id' AND NOT attisdropped) AS scoped", [table]);
      if (scoped) return (await this.owner<{ h: string }>(`SELECT count(*) || ':' || coalesce(sum(hashtextextended(t::text, 0)::numeric), 0) AS h FROM ${table} t WHERE institution_id=$1`, [college]))[0].h;
      if (table !== "institution") return "not this college's";
      return (await this.owner<{ h: string }>("SELECT hashtextextended(t::text, 0)::text AS h FROM institution t WHERE id=$1", [college]))[0].h;
    }
    const [row] = await this.owner<{ h: string }>(`SELECT count(*) || ':' || coalesce(sum(hashtextextended(t::text, 0)::numeric), 0) AS h FROM ${table} t`);
    return row.h;
  }
  /**
   * Runs `run`, says which tables that are not logs ended up different (by row count and content), then puts everything
   * back. A table the run never wrote to cannot differ, so only written ones are read. With `college`, only that college's rows count.
   */
  async changes(run: () => Promise<unknown>, college?: string) {
    const before = await this.touched();
    const mark = `m${++this.count}`;
    await this.owner(`SAVEPOINT ${mark}`);
    let outcome: unknown;
    try { outcome = await run(); } catch (error) { outcome = error; }
    const written = [...await this.touched()].filter(([name, n]) => before.get(name) !== n && !this.skip.has(name)).map(([name]) => name);
    const now = new Map<string, string>();
    for (const table of written) now.set(table, await this.hash(table, college));
    await this.lock(() => this.undo(mark));
    const changed: string[] = [];
    for (const [table, hash] of now) if (hash !== await this.hash(table, college)) changed.push(table);
    return { outcome, changed: changed.sort() };
  }
}

/** A person signed in with a real session row and a real signed cookie. */
export async function person(stage: Stage, email: string) {
  const [user] = await stage.owner<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [email]);
  if (!user) throw new Error(`No fictional person ${email}.`);
  const token = randomBytes(24).toString("hex");
  await stage.owner(`INSERT INTO session (id,"expiresAt",token,"createdAt","updatedAt","userId") VALUES ($1,now()+interval '1 day',$2,now(),now(),$3)`, [randomUUID(), token, user.id]);
  const signature = createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(token).digest("base64");
  return { id: user.id, email, cookie: encodeURIComponent(`${token}.${signature}`) };
}
export type Person = Awaited<ReturnType<typeof person>>;

export function signInAs(who: Person | null) {
  jar.clear();
  if (who) jar.set(process.env.BETTER_AUTH_URL?.startsWith("https:") ? "__Secure-better-auth.session_token" : "better-auth.session_token", who.cookie);
}
export const withHeaders = (values: Record<string, string>) => { extraHeaders = values; };

export type Fields = Record<string, string | File | (string | File)[] | undefined>;
export function formOf(fields: Fields) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const one of Array.isArray(value) ? value : [value]) if (one !== undefined) form.append(name, one);
  return form;
}

/** What an action answered: the page it sent the person to, a refusal in words, "not found", or done. */
export function outcomeOf(value: unknown): { kind: "done" | "refused" | "missing" | "sent" | "crashed"; text: string } {
  if (value instanceof Error) {
    const digest = (value as { digest?: string }).digest ?? "";
    if (digest.startsWith("NEXT_REDIRECT")) return { kind: "sent", text: digest.split(";")[2] ?? "" };
    if (digest.includes("404")) return { kind: "missing", text: "not found" };
    return { kind: "crashed", text: `${value.name}: ${value.message}`.slice(0, 300) };
  }
  if (value instanceof Response) return value.status >= 400 ? { kind: "refused", text: `HTTP ${value.status}` } : value.status >= 300 ? { kind: "sent", text: value.headers.get("location") ?? "" } : { kind: "done", text: `HTTP ${value.status}` };
  const error = (value as { error?: unknown } | undefined)?.error;
  if (typeof error === "string") return { kind: "refused", text: error };
  return { kind: "done", text: JSON.stringify(value) ?? "" };
}
