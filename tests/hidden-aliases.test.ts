// A short table name used twice, once inside a subquery and once around it, makes a condition compare a table with itself: it is then
// always true, and a list shows everyone. Every SQL text of lib/ and app/ is read from the source and checked for the shapes that are
// always such a mistake (tests/support/alias-hiding.ts), so a new query is checked without anyone thinking of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hiddenAliases } from "./support/alias-hiding";
import { Sources, sqlTexts } from "./support/sql-texts";

const read = (source: string) => [...new Set(new Sources("", { "lib/x.ts": source }, true).texts(["lib/x.ts"]).flatMap(t => hiddenAliases(t.text)).map(h => `${h.alias}.${h.column} ${h.why}`))];

test("no query in the source hides a table it means to name", () => {
  const { texts } = sqlTexts(undefined, true);
  assert.ok(texts.length > 3000, "the source was read");
  const found = texts.flatMap(t => hiddenAliases(t.text).map(h => `${t.file}#${t.where} line ${t.line}: ${h.alias}.${h.column} (${h.why})`));
  assert.deepEqual([...new Set(found)], [], "Give the inner table another short name");
});

test("the check finds each of the three shapes, and leaves right queries alone", () => {
  // The cover list as it was: the helper has its own m, so the teacher outside was never looked at.
  assert.deepEqual(read('const teaches = (who: string) => `EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id) WHERE r.account_id=${who} AND m.ended_at IS NULL)`;\n'
    + 'export const q = () => db.query(`SELECT 1 FROM membership m WHERE m.institution_id=$1 AND ${teaches("m.account_id")}`);'), ["m.account_id handed in"]);
  // The training clash as it was: x.slot stands inside a joined list whose own exam is called x.
  assert.deepEqual(read('const clash = (slot: string) => `(SELECT json_agg(k) FROM player p JOIN LATERAL (SELECT 1 FROM class_session s WHERE s.slot && ${slot} UNION ALL SELECT 2 FROM exam_sitting x WHERE x.slot && ${slot}) k ON true)`;\n'
    + 'export const q = () => db.query(`SELECT ${clash("x.slot")} FROM team_training x`);'), ["x.slot handed in"]);
  // The volunteering list as it was: the inner a hides the activity outside, and the last condition repeats the join.
  assert.deepEqual(read('export const q = () => db.query(`SELECT (SELECT count(*) FROM service_contribution c JOIN service_activity a ON (a.institution_id,a.id)=(c.institution_id,c.activity_id) WHERE (c.institution_id,c.activity_id)=(a.institution_id,a.id)) FROM service_activity a`);'),
    ["c.institution_id said twice", "c.activity_id said twice"]);
  assert.deepEqual(read('export const q = () => db.query("SELECT 1 FROM course c WHERE EXISTS (SELECT 1 FROM course c WHERE c.id = c.id)");'), ["c.id compared with itself"]);
  // Right ones: other names inside; a whole condition written for the helper's own names; a name outside that is not used inside.
  for (const right of [
    'const t = (who: string) => `EXISTS (SELECT 1 FROM roster tr JOIN membership tm USING (institution_id,account_id) WHERE tr.account_id=${who})`;\nexport const q = () => db.query(`SELECT 1 FROM membership m WHERE ${t("m.account_id")}`);',
    'const all = (where: string) => `SELECT q.id FROM push_message q WHERE ${where} AND q.state=1`;\nexport const q = () => db.query(all("q.account_id=$1"));',
    'export const q = () => db.query("SELECT 1 FROM course c JOIN offering o ON o.course_id=c.id WHERE c.id=$1 AND EXISTS (SELECT 1 FROM membership c WHERE c.account_id=$2)");',
  ]) assert.deepEqual(read(right), []);
});
