// ID-010, AI-013 (free hosting): connection settings and retry rules for a PostgreSQL that scales to zero (Neon Free).
// A suspended compute takes about a second to start, so the first connection after a quiet spell can time out or be
// refused. New connections are retried a bounded number of times with backoff. A connection that drops while a query
// runs is retried only for a plain read (readQuery in lib/db.ts), never for a write, so nothing is done twice.
// Pure functions only: lib/db.ts wires them to the pool, and tests/hosting-free.test.ts drives them with fakes.

export type DbEnv = Readonly<Record<string, string | undefined>>;

export type PoolSettings = {
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
  statementTimeoutMillis: number;
  retries: number;
  retryBaseMs: number;
  retryMaxMs: number;
  serverless: boolean;
  keptPlans: number;
  keepPlansAfter: number;
};

const number = (value: string | undefined, fallback: number, min: number, max: number) => {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.min(Math.max(parsed, min), max) : fallback;
};

/** Serverless hosts (Vercel, or NEXUS_DB_SERVERLESS=true) get a small pool that lets go of idle connections quickly. */
export function poolSettings(env: DbEnv = process.env): PoolSettings {
  const serverless = env.NEXUS_DB_SERVERLESS === "true" || (env.VERCEL === "1" && env.NEXUS_DB_SERVERLESS !== "false");
  return {
    serverless,
    // Plans of joined page reads that stay on a connection (lib/read-batch.ts). Behind a shared pooler many servers' plans meet on the same few
    // connections of a small database, so there only what is asked for again and again. 0 keeps none.
    keptPlans: number(env.NEXUS_DB_KEPT_PLANS, serverless ? 4 : 16, 0, 100),
    keepPlansAfter: serverless ? 20 : 3,
    max: number(env.NEXUS_DB_POOL_MAX, serverless ? 3 : 10, 1, 50),
    idleTimeoutMillis: number(env.NEXUS_DB_IDLE_MS, serverless ? 5_000 : 10_000, 1_000, 600_000),
    connectionTimeoutMillis: number(env.NEXUS_DB_CONNECT_TIMEOUT_MS, serverless ? 5_000 : 2_500, 500, 30_000),
    // "role": the 5 s limit is set on the database role (ALTER ROLE ... SET statement_timeout) instead of being sent when
    // connecting. A transaction pooler such as PgBouncer can refuse unknown connection settings, so pooled hosts use it.
    statementTimeoutMillis: env.NEXUS_DB_STATEMENT_TIMEOUT === "role" ? 0 : 5_000,
    retries: number(env.NEXUS_DB_CONNECT_RETRIES, serverless ? 3 : 2, 0, 5),
    retryBaseMs: number(env.NEXUS_DB_RETRY_BASE_MS, 250, 10, 5_000),
    retryMaxMs: number(env.NEXUS_DB_RETRY_MAX_MS, 2_000, 10, 10_000),
  };
}

type PgError = { code?: unknown; message?: unknown; cause?: unknown };
const fields = (error: unknown): PgError => (error && typeof error === "object" ? error as PgError : {});
const message = (error: unknown) => String(fields(error).message ?? "");
const code = (error: unknown) => String(fields(error).code ?? "");

// Socket errors and server states that mean "the database is starting, restarting or briefly unreachable".
const socketCodes = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);
// 57P01 admin_shutdown (Neon suspending a compute), 57P02 crash_shutdown, 57P03 cannot_connect_now (starting up),
// 08001/08004/08006 connection failures, 53300 too_many_connections (pooler briefly full).
const serverCodes = new Set(["57P01", "57P02", "57P03", "08001", "08004", "08006", "53300"]);

/**
 * True for a failure to OPEN a connection that is worth another try. No query has run yet, so a retry is always safe.
 * A pool that is merely full ("timeout exceeded when trying to connect") is not retried: waiting longer would only
 * pile more work onto a busy pool. Wrong passwords and refused targets are never retried.
 */
export function isTransientConnectError(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 3; current = fields(current).cause, depth++) {
    const text = message(current);
    if (/timeout exceeded when trying to connect/i.test(text)) return false;
    if (socketCodes.has(code(current)) || serverCodes.has(code(current))) return true;
    if (/Connection terminated (due to connection timeout|unexpectedly)/i.test(text)) return true;
    if (/terminating connection|the database system is (starting up|shutting down)|Couldn't connect to compute node/i.test(text)) return true;
  }
  return false;
}

/** True when a connection that was open has dropped (the server ended it or the socket reset). */
export function isDroppedConnectionError(error: unknown): boolean {
  const text = message(error);
  return ["ECONNRESET", "EPIPE", "57P01", "57P02", "57P03", "08003", "08006"].includes(code(error)) ||
    /Connection terminated unexpectedly|terminating connection|Client has encountered a connection error|connection is closed/i.test(text);
}

// A read is "plain" when it starts with SELECT, WITH or VALUES and has no word that changes data or session state.
// Functions called from a SELECT can still write; callers name readQuery only for their own fixed reads.
const writeWords = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|LISTEN|NOTIFY|SET|RESET|PREPARE|EXECUTE|VACUUM|ANALYZE|REFRESH|nextval|setval|pg_notify|set_config|pg_advisory\w*|lo_\w+|dblink\w*)\b|\bFOR\s+(NO\s+KEY\s+)?(UPDATE|SHARE)\b|\bFOR\s+KEY\s+SHARE\b/i;
export function isIdempotentRead(sql: string): boolean {
  const text = sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/'(?:[^']|'')*'/g, "''").trim();
  if (!/^(SELECT|WITH|VALUES)\b/i.test(text)) return false;
  if (text.replace(/;\s*$/, "").includes(";")) return false;
  return !writeWords.test(text);
}

/** Full jitter: a random wait up to base * 2^attempt, capped. */
export function retryDelay(attempt: number, baseMs: number, maxMs: number, random: () => number = Math.random) {
  return Math.floor(random() * Math.min(maxMs, baseMs * 2 ** attempt));
}

export type RetryOptions = {
  retries: number;
  baseMs: number;
  maxMs: number;
  retryable: (error: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (attempt: number, error: unknown) => void;
};

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Runs attempt() at most retries + 1 times, waiting between tries, and only while the error is retryable. */
export async function withRetry<T>(attempt: () => Promise<T>, options: RetryOptions): Promise<T> {
  const sleep = options.sleep ?? wait;
  for (let tried = 0; ; tried++) {
    try {
      return await attempt();
    } catch (error) {
      if (tried >= options.retries || !options.retryable(error)) throw error;
      options.onRetry?.(tried + 1, error);
      await sleep(retryDelay(tried, options.baseMs, options.maxMs, options.random));
    }
  }
}
