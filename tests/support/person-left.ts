import type { PoolClient } from "pg";

// Looks for a word, or for a person's account, in every column of every table of the database, as the database itself lists them.
type Client = Pick<PoolClient, "query">;

/** The tables that hold this word anywhere, also inside a stored file or a list. */
export async function tablesWith(client: Client, word: string): Promise<string[]> {
  const { rows: tables } = await client.query<{ name: string }>("SELECT format('%I',relname) AS name FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace ORDER BY relname");
  const found: string[] = [];
  for (let n = 0; n < tables.length; n += 40) {
    const part = tables.slice(n, n + 40);
    const { rows } = await client.query<{ name: string }>(part.map((t, k) => `SELECT ${k} AS at,'${t.name.replace(/'/g, "''")}' AS name WHERE EXISTS (SELECT 1 FROM ${t.name} t WHERE strpos(lower(t::text),lower($1))>0 OR strpos(lower(t::text),$2)>0)`).join(" UNION ALL ") + " ORDER BY at",
      [word, Buffer.from(word).toString("hex")]);
    found.push(...rows.map(r => r.name));
  }
  return found;
}

/** table.column of every text column that holds exactly this account. */
export async function leftOf(client: Client, account: string): Promise<string[]> {
  const { rows: columns } = await client.query<{ table: string; column: string }>(`SELECT k.relname AS table,a.attname AS column FROM pg_attribute a JOIN pg_class k ON k.oid=a.attrelid
    WHERE k.relkind='r' AND k.relnamespace='public'::regnamespace AND a.attnum>0 AND NOT a.attisdropped AND a.atttypid='text'::regtype AND (k.relname,a.attname)<>('user','id') ORDER BY 1,2`);
  const found: string[] = [];
  for (let n = 0; n < columns.length; n += 200) {
    const { rows } = await client.query<{ name: string }>(columns.slice(n, n + 200).map(c => `SELECT '${c.table}.${c.column}' AS name WHERE EXISTS (SELECT 1 FROM "${c.table}" WHERE "${c.column}"=$1)`).join(" UNION ALL "), [account]);
    found.push(...rows.map(r => r.name));
  }
  return found.sort();
}
