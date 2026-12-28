// covers: ID-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import type { QueryResult } from "pg";
import { db } from "../lib/db";
import { joinReads, pageReads, ReadBatch, shiftParameters } from "../lib/read-batch";

// The reads of one page view travel as one request (lib/read-batch.ts). Each part must get exactly what it would have got alone, one that
// fails must fail alone, and nothing that writes is ever joined.
after(() => db.end());

type Direct = ConstructorParameters<typeof ReadBatch>[0];
/** The real database, with every statement that was sent written down. */
function counted(fail?: (text: string) => Error | undefined) {
  const sent: string[] = [];
  const direct: Direct = async (text, values) => { sent.push(text); const error = fail?.(text); if (error) throw error; return db.query(text, values) as Promise<QueryResult<Record<string, unknown>>>; };
  return { sent, direct };
}
const joined = (sent: string[]) => sent.filter(t => t.includes("json_build_array"));
const tag = randomUUID().slice(0, 8);

test("joined reads give the same rows, values and types as reading one by one", async () => {
  const kinds = `SELECT $1::text AS words,$2::int AS n,7::smallint AS small,9007199254740993::bigint AS big,12.50::numeric AS money,0.1::float8 AS f,true AS yes,false AS no,NULL::int AS none,
    timestamptz '2026-12-28 09:00:00.123456+05:30' AS at,date '2026-12-28' AS day,time '14:30' AS clock,ARRAY['a,b','"c"',NULL]::text[] AS list,ARRAY[1,2]::int[] AS numbers,
    '{"a":[1,null,"x"],"t":"é"}'::jsonb AS j,'[1, 2]'::json AS k,gen_random_uuid() IS NOT NULL AS fine,'00000000-0000-4000-8000-000000000001'::uuid AS id,interval '2 days' AS span,
    ARRAY['2026-01-01 00:00+00']::timestamptz[] AS times,'x' AS dup,'y' AS dup -- ${tag}`;
  const reads: [string, unknown[]][] = [
    [kinds, ["it's \"quoted\" \\ and $1 long", 5]],
    [`SELECT n,to_char(n,'"$1"') AS label FROM generate_series(1,$1::int) n ORDER BY n DESC /* ${tag} */;`, [4]],
    [`WITH x AS (SELECT $1::text AS a) SELECT a FROM x WHERE a=$2 AND a<>';' -- none; a semicolon here ends nothing ${tag}`, ["one", "two"]],
  ];
  const plain = await Promise.all(reads.map(([text, values]) => db.query(text, values)));
  const { sent, direct } = counted(), batch = new ReadBatch(direct);
  await Promise.all(reads.map(([text, values]) => batch.read(text, values)));
  assert.equal(joined(sent).length, 0, "the first time each read runs by itself, so that its columns are known");
  sent.length = 0;
  const together = await Promise.all(reads.map(([text, values]) => batch.read(text, values)));
  assert.equal(sent.length, 1, "after that they are one request");
  for (const [n, one] of plain.entries()) {
    assert.deepEqual(together[n].rows, one.rows);
    assert.equal(together[n].rowCount, one.rowCount);
  }
  assert.ok(together[0].rows[0].at instanceof Date);
});

test("a read that fails fails alone, and the others still get their answer", async () => {
  const good = `SELECT 1 AS a /* ${tag} good */`, bad = `SELECT 1/(n-1) AS a FROM generate_series($1::int,2) n /* ${tag} bad */`;
  const { sent, direct } = counted(), batch = new ReadBatch(direct);
  await Promise.all([batch.read(good), batch.read(bad, [2])]);
  sent.length = 0;
  const [a, b] = await Promise.allSettled([batch.read(good), batch.read(bad, [1])]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status === "rejected" && (b.reason as { code: string }).code, "22012");
  assert.equal(sent.length, 3, "one request, then each by itself once");
});

test("a read that runs into the time limit is asked alone next time; when nothing answers, nothing is asked twice", async () => {
  const texts = ["one", "two"].map(n => `SELECT '${n}' AS a /* ${tag} limit */`), slow = Object.assign(new Error("canceling statement"), { code: "57014" });
  let broken = (text: string) => text.includes("json_build_array") || text.startsWith("SELECT 'two'");
  const { sent, direct } = counted(text => broken(text) ? slow : undefined), batch = new ReadBatch(direct);
  const both = () => Promise.allSettled(texts.map(t => batch.read(t)));
  const still = broken; broken = () => false; await both(); broken = still; sent.length = 0;
  assert.deepEqual((await both()).map(r => r.status), ["fulfilled", "rejected"]);
  assert.equal(sent.length, 3);
  sent.length = 0;
  await both();
  assert.equal(joined(sent).length, 0, "the slow one no longer holds up the other");
  // Now the whole database hangs.
  broken = () => false; await both(); await both(); broken = () => true; sent.length = 0;
  assert.deepEqual((await both()).map(r => r.status), ["rejected", "rejected"]);
  const first = sent.length;
  broken = () => false; await both(); await both(); broken = () => true; sent.length = 0;
  assert.deepEqual((await both()).map(r => r.status), ["rejected", "rejected"]);
  assert.ok(first > sent.length && sent.length === 1, `asked ${first} times, then ${sent.length}`);
});

test("a database that cannot be reached is not asked again for each read", async () => {
  const texts = ["x", "y"].map(n => `SELECT '${n}' AS a /* ${tag} gone */`);
  let gone = false;
  const { sent, direct } = counted(() => gone ? new Error("timeout exceeded when trying to connect") : undefined), batch = new ReadBatch(direct);
  await Promise.all(texts.map(t => batch.read(t)));
  gone = true; sent.length = 0;
  assert.deepEqual((await Promise.allSettled(texts.map(t => batch.read(t)))).map(r => r.status), ["rejected", "rejected"]);
  assert.equal(sent.length, 1);
});

test("nothing that writes or locks is joined, and two page views never share a request", async () => {
  const writes = [`UPDATE institution SET name=name WHERE false /* ${tag} */`, `SELECT id FROM institution LIMIT 1 FOR UPDATE /* ${tag} */`, `WITH d AS (DELETE FROM part_failure WHERE false RETURNING part) SELECT * FROM d /* ${tag} */`];
  const none: string[] = [], fake: Direct = async text => { none.push(text); return { command: "", rowCount: 0, oid: 0, rows: [], fields: [{ name: "a", dataTypeID: 25 }] } as never; };
  const batch = new ReadBatch(fake);
  for (let i = 0; i < 2; i++) await Promise.all(writes.map(t => batch.read(t)));
  assert.deepEqual(none, [...writes, ...writes]);
  const { sent, direct } = counted(), mine = new ReadBatch(direct), yours = new ReadBatch(direct), who = [`SELECT $1::text AS me /* ${tag} who */`, `SELECT upper($1) AS me /* ${tag} who */`];
  await Promise.all(who.map(t => mine.read(t, ["a"])));
  sent.length = 0;
  const answers = await Promise.all([...who.map(t => mine.read(t, ["asha"])), ...who.map(t => yours.read(t, ["dev"]))]);
  assert.deepEqual(answers.map(r => r.rows[0].me), ["asha", "ASHA", "dev", "DEV"]);
  assert.equal(sent.length, 2, "one request for each view");
  assert.equal(pageReads(direct), null, "outside a page nothing waits for others");
});

test("parameters are numbered through, but not inside words, names or comments", () => {
  assert.equal(shiftParameters(`SELECT $1,$12,'$1 it''s $2',"a$3",$2::text -- $1\n/* $2 */ WHERE x=$1`, 3), `SELECT $4,$15,'$1 it''s $2',"a$3",$5::text -- $1\n/* $2 */ WHERE x=$4`);
  const field = { name: "a", dataTypeID: 25 } as never, { text, values } = joinReads([{ text: "SELECT $1 AS a", values: [1], fields: [field] }, { text: "SELECT $1||$2 AS a", values: [2, 3], fields: [field] }]);
  assert.deepEqual(values, [1, 2, 3]);
  assert.match(text, /\$2\|\|\$3/);
});
