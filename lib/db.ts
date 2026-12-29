import { AsyncLocalStorage } from "node:async_hooks";
import { databaseConnection } from "./database-target";
import { isDroppedConnectionError, isIdempotentRead, isTransientConnectError, poolSettings, withRetry, type DbEnv, type PoolSettings } from "./db-connect";
import { Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from "pg";
import { JOB_QUEUED, queuedWork } from "./queued-work";
import { describeReads, keepPlans, pageReads } from "./read-batch";
import { WorkflowError } from "./workflow-error";

type ConnectCallback = (err: Error | undefined, client: PoolClient | undefined, done: (release?: Error | boolean) => void) => void;

// While routeDatabase(pool, run) runs, every connection the shared `db` hands out (and so every db.query and
// transaction()) comes from that pool instead. Only the hosted worker route sets it, to run a worker pass as the
// least-privilege nexus_worker role inside a web process whose own pool is nexus_app.
const routed = new AsyncLocalStorage<Pool>();

// The request a connection is serving now. The message arrives outside that request's async context, so the context is kept here.
const serving = new WeakMap<PoolClient, <T>(run: () => T) => T>();

/**
 * A pg Pool whose new connections are retried with backoff when the server is starting (a scale-to-zero database),
 * bounded by NEXUS_DB_CONNECT_RETRIES. pg's Pool.query also opens its connection through connect(), so plain queries
 * get the same retry. Only connecting is retried here; a query that fails after it started is never re-run.
 */
export class NexusPool extends Pool {
  readonly settings: PoolSettings;

  constructor(connectionString: string, settings: PoolSettings, extra: Omit<PoolConfig, "connectionString"> = {}) {
    super({
      connectionString, max: settings.max, idleTimeoutMillis: settings.idleTimeoutMillis,
      connectionTimeoutMillis: settings.connectionTimeoutMillis,
      ...(settings.statementTimeoutMillis ? { statement_timeout: settings.statementTimeoutMillis } : {}), ...extra,
    });
    this.settings = settings;
    // A scale-to-zero server ends idle connections when it suspends (57P01). Without a listener, pg's idle-client error
    // would crash the process. Log the code only: never the message, which can name the host.
    this.on("error", error => console.error("Idle database connection closed", { code: (error as { code?: string }).code ?? "unknown" }));
    this.on("connect", client => client.on("notice", notice => {
      if ((notice as { code?: string }).code !== JOB_QUEUED) return;
      const inRequest = serving.get(client), handler = queuedWork();
      if (!inRequest || !handler) return;
      serving.delete(client);  // once per use of the connection is enough
      inRequest(() => handler.queued(this));
    }));
  }

  override connect(): Promise<PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    const target = routed.getStore();
    if (target && target !== this) return callback ? target.connect(callback) : target.connect();
    // A worker pass is not a request: it runs with its queries routed to the worker's pool.
    const handler = target ? undefined : queuedWork(), inRequest = handler && AsyncLocalStorage.snapshot();
    handler?.used(this);
    const result = withRetry(() => super.connect(), {
      retries: this.settings.retries, baseMs: this.settings.retryBaseMs, maxMs: this.settings.retryMaxMs, retryable: isTransientConnectError,
    }).then(client => {
      if (inRequest) serving.set(client, inRequest); else serving.delete(client);
      return client;
    });
    if (!callback) return result;
    result.then(client => callback(undefined, client, release => client.release(release)), error => callback(error, undefined, () => undefined));
  }
}

/** The web app's own pool. While a page is drawn, the plain reads its parts ask for at the same moment go out as one request (lib/read-batch.ts). */
class PagePool extends NexusPool {
  private readonly direct = (text: string, values?: unknown[], name?: string) => name ? super.query({ name, text, values }) : super.query(text, values);
  private readonly columns = (texts: string[]) => describeReads(this, texts);
  // pg's own query() has many forms; only the plain one, text and values, is a page's read.
  override query = ((...args: Parameters<Pool["query"]>) => {
    const [text, values, callback] = args as unknown as [unknown, unknown[] | undefined, unknown];
    const reads = typeof text === "string" && !callback && typeof values !== "function" && !routed.getStore() ? pageReads(this.direct, this.columns) : null;
    return reads ? reads.read(text as string, values) : super.query(...args);
  }) as Pool["query"];
}

/** A separate small pool for one purpose (the hosted worker route uses "worker"), checked like every other connection. */
export function createDatabasePool(purpose: "runtime" | "worker", env: DbEnv = process.env, extra: Omit<PoolConfig, "connectionString"> = {}) {
  return new NexusPool(databaseConnection(purpose, env), poolSettings(env), extra);
}

export const db = new PagePool(databaseConnection(process.env.NEXUS_DB_ROLE === "worker" ? "worker" : "runtime"), poolSettings());

keepPlans(db.settings.keptPlans, db.settings.keepPlansAfter);

/** Runs `run` with every use of `db` (queries and transactions) served by `pool`. */
export function routeDatabase<T>(pool: Pool, run: () => Promise<T>): Promise<T> {
  return routed.run(pool, run);
}

/**
 * A plain read that is tried again when its connection drops mid-query (for example a pooled connection that a
 * suspended database closed). Refuses anything that is not a plain SELECT/WITH/VALUES: writes are never re-run.
 */
export function readQuery<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[], pool: Pick<Pool, "query"> = db): Promise<QueryResult<R>> {
  if (!isIdempotentRead(text)) return Promise.reject(new Error("readQuery runs plain reads only."));
  const { retryBaseMs, retryMaxMs } = db.settings;
  return withRetry(() => pool.query<R>(text, values), {
    retries: 2, baseMs: retryBaseMs, maxMs: retryMaxMs, retryable: error => isDroppedConnectionError(error) || isTransientConnectError(error),
  });
}

// Opt-in only: inside joinTransaction(client, run), a domain service's own transaction() call runs as a savepoint on the
// caller's client, so an AURA approval, the domain write it confirms and their audit events commit or roll back together.
// Nothing else sets this store, so every other caller keeps its own connection and transaction exactly as before.
const joined = new AsyncLocalStorage<{ client: PoolClient; savepoints: number }>();

export function joinTransaction<T>(client: PoolClient, run: () => Promise<T>): Promise<T> {
  return joined.run({ client, savepoints: 0 }, run);
}

/** A rule the database itself keeps, whose message is written for people (SQLSTATE NX001, db/041), is a refusal like any other. */
const plain = (error: unknown) => (error as { code?: string } | null)?.code === "NX001" ? new WorkflowError((error as Error).message) : error;

export async function transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const outer = joined.getStore();
  if (outer) {
    const name = `joined_${++outer.savepoints}`;
    await outer.client.query(`SAVEPOINT ${name}`);
    try {
      const value = await run(outer.client);
      await outer.client.query(`RELEASE SAVEPOINT ${name}`);
      return value;
    } catch (error) {
      await outer.client.query(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => undefined);
      throw plain(error);
    }
  }
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const value = await run(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw plain(error);
  } finally {
    client.release();
  }
}
