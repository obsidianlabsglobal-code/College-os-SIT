import { AsyncLocalStorage } from "node:async_hooks";
import { databaseConnection } from "./database-target";
import { Pool, type PoolClient } from "pg";

export const db = new Pool({ connectionString: databaseConnection(process.env.NEXUS_DB_ROLE === "worker" ? "worker" : "runtime"), connectionTimeoutMillis: 2500, statement_timeout: 5000 });

// Opt-in only: inside joinTransaction(client, run), a domain service's own transaction() call runs as a savepoint on the
// caller's client, so an AURA approval, the domain write it confirms and their audit events commit or roll back together.
// Nothing else sets this store, so every other caller keeps its own connection and transaction exactly as before.
const joined = new AsyncLocalStorage<{ client: PoolClient; savepoints: number }>();

export function joinTransaction<T>(client: PoolClient, run: () => Promise<T>): Promise<T> {
  return joined.run({ client, savepoints: 0 }, run);
}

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
      throw error;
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
    throw error;
  } finally {
    client.release();
  }
}
