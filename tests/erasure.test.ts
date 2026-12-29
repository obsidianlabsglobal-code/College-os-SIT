// covers: ID-010 (an agreed request to delete one's data is carried out by two people, in one step, and leaves no name, contact or words)
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool, type PoolClient } from "pg";
import { WorkflowError } from "../lib/workflow-error";
import { db, joinTransaction } from "../lib/db";
import { carryOutErasure, erasures, erasuresDone, partWords, prepareErasure, stopErasure } from "../lib/erasure";
import { myWork } from "../lib/work";
import type { Scope } from "../lib/scope";
import { answerDeletion, askDeletion, myDeletionRequests, withdrawDeletion } from "../lib/your-data";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import { leftOf, tablesWith } from "./support/person-left";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), one = (alias: string) => as.get(alias)!, tag = randomUUID().slice(0, 6), i = f.institution;
const admin2: Scope = { institution: i, account: `erase-admin-${tag}`, role: "admin" };
const made: string[] = [admin2.account];
const toDelete = async (who: Scope) => (await myWork(who, "q")).filter(w => w.source === "Data to delete");
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,'Second Office',$2,true)`, [admin2.account, `${admin2.account}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin')", [i, admin2.account]);
});
after(async () => {
  await owner.query("DELETE FROM audit_event WHERE entity_id IN (SELECT id FROM deletion_request WHERE account_id=ANY($1)) OR actor_id=ANY($1)", [made]);
  await owner.query("DELETE FROM erasure WHERE request_id IN (SELECT id FROM deletion_request WHERE account_id=ANY($1))", [made]);
  for (const table of ["deletion_request", "person_detail", "person_detail_change", "search_recent", "membership", "roster", "signup_request", "consent_record", "session"])
    await owner.query(`DELETE FROM ${table} WHERE ${table === "session" ? '"userId"' : "account_id"}=ANY($1)`, [made]);
  await owner.query("DELETE FROM learning_goal WHERE student_id=ANY($1)", [made]);
  await Promise.all([db.end(), owner.end()]);
});

/** Free text: every text, list or file column of the table that is not one of a few fixed words, and not an account. */
const catalogue = async (client: Pick<PoolClient, "query">) => {
  const { rows: tables } = await client.query<{ name: string }>("SELECT relname AS name FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace ORDER BY 1");
  const { rows: people } = await client.query<{ table: string; column: string }>(`SELECT k.relname AS table,a.attname AS column FROM pg_constraint c JOIN pg_class k ON k.oid=c.conrelid JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.contype='f' AND c.confrelid='"user"'::regclass UNION SELECT k.relname,a.attname FROM pg_attribute a JOIN pg_class k ON k.oid=a.attrelid JOIN pg_type y ON y.oid=a.atttypid
    WHERE k.relkind='r' AND k.relnamespace='public'::regnamespace AND NOT a.attisdropped AND y.typname='text' AND a.attname IN ('student_id','account_id','reporter_id','reader_id','subject_id','outgoing_id','incoming_id')`);
  const { rows: texts } = await client.query<{ table: string; column: string }>(`SELECT k.relname AS table,a.attname AS column FROM pg_attribute a JOIN pg_class k ON k.oid=a.attrelid JOIN pg_type y ON y.oid=a.atttypid
    WHERE k.relkind='r' AND k.relnamespace='public'::regnamespace AND a.attnum>0 AND NOT a.attisdropped AND y.typname IN ('text','varchar','json','jsonb','_text','bytea')
      AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid=k.oid AND c.contype='c' AND c.conkey=ARRAY[a.attnum] AND (pg_get_constraintdef(c.oid) LIKE '%= ANY (ARRAY[%' OR pg_get_constraintdef(c.oid) ~ '= '''))`);
  const { rows: rules } = await client.query<{ table: string; key: string; how: string; condition: string | null; change: string | null }>("SELECT table_name AS table,key,how,condition,change FROM erasure_rule ORDER BY position,table_name,key");
  const { rows: plain } = await client.query<{ table: string; columns: string; why: string }>("SELECT table_name AS table,column_names AS columns,why FROM erasure_plain");
  return { tables: tables.map(t => t.name), people, texts: texts.filter(t => !people.some(p => p.table === t.table && p.column === t.column)), rules, plain };
};
const how = "Add its rows to erasure_rule in the migration that makes it (see db/…_185_erasure.sql)";
const changed = (change: string | null) => [...(change ?? "").matchAll(/(?:^|,)"?(\w+)"?=/g)].map(m => m[1]);

test("every table, every column that names a person and every text that stays has a rule", async () => {
  const c = await catalogue(owner), of = (table: string) => c.rules.filter(r => r.table === table);
  assert.ok(c.tables.length > 450 && c.people.length > 500, "the catalogue was read");
  assert.deepEqual(c.tables.filter(t => !of(t).length), [], `Tables without a rule. ${how}`);
  assert.deepEqual(c.rules.filter(r => !c.tables.includes(r.table)).map(r => r.table), [], "rules only for tables that exist");
  assert.deepEqual(c.people.filter(p => !of(p.table).some(r => r.key === p.column)).map(p => `${p.table}.${p.column}`), [], `Columns that name a person, without a rule. ${how}`);
  assert.deepEqual(c.people.filter(p => of(p.table).some(r => r.how === "none")).map(p => p.table), [], "a table that names people is not 'none'");
  // Where a row stays, each of its texts is replaced by a rule or listed with the reason why it says nothing about the person.
  const words = c.texts.filter(t => {
    const rules = of(t.table);
    if (!rules.some(r => r.how === "keep" || r.how === "blank")) return false;
    if (rules.some(r => r.how === "delete" && r.condition === `t.institution_id=$1 AND t.${r.key}=$2`) && !rules.some(r => r.how === "blank")) return false;
    return !rules.some(r => changed(r.change).includes(t.column)) && !c.plain.some(p => p.table === t.table && p.columns.split(" ").includes(t.column));
  });
  assert.deepEqual(words.map(t => `${t.table}.${t.column}`), [], `Texts that would stay. Replace them in a 'blank' rule, or say in erasure_plain why they may stay.`);
  assert.deepEqual(Object.keys(partWords).sort(), (await owner.query<{ part: string }>("SELECT DISTINCT part FROM erasure_rule WHERE part IS NOT NULL ORDER BY 1")).rows.map(r => r.part), "the office has words for every part");
});

test("a made-up student with a record in every table: nothing of theirs is left in any of them", async () => {
  const client = await owner.connect(), secret = `Zxq${tag}words`, person = `erase-${tag}`, name = `Zara Zxq${tag}`, email = `zara.zxq${tag}@nexus.example.invalid`, phone = `+9198${String(parseInt(tag, 16)).padStart(8, "0").slice(0, 8)}`;
  try {
    // All of it in one transaction that is put back: the checks of the tables are lifted so that one row can be made in each without
    // its whole story, and every text in it carries the secret word.
    await client.query("BEGIN");
    const c = await catalogue(client), same = randomUUID(), request = randomUUID();
    const { rows: checks } = await client.query<{ table: string; column: string; rule: string }>(`SELECT k.relname AS table,a.attname AS column,pg_get_expr(c.conbin,c.conrelid) AS rule FROM pg_constraint c JOIN pg_class k ON k.oid=c.conrelid
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1] WHERE c.contype='c' AND k.relnamespace='public'::regnamespace AND cardinality(c.conkey)=1`);
    await client.query(`DO $$ DECLARE r record; BEGIN FOR r IN SELECT c.conname,c.conrelid::regclass AS t FROM pg_constraint c JOIN pg_class k ON k.oid=c.conrelid WHERE c.contype='c' AND k.relnamespace='public'::regnamespace AND k.relkind='r'
      LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',r.t,r.conname); END LOOP; END $$`);
    await client.query(`INSERT INTO "user"(id,name,email,image,"emailVerified") VALUES ($1,$2,$3,$4,true)`, [person, name, email, `https://example.invalid/${secret}.png`]);
    await client.query("SET LOCAL session_replication_role=replica");
    // A number that the database counts itself (skip) is left to it: a row that another test left behind may hold the first one.
    const { rows: columns } = await client.query<{ table: string; column: string; type: string; skip: boolean }>(`SELECT k.relname AS table,a.attname AS column,format_type(a.atttypid,NULL) AS type,a.attidentity<>'' OR a.attgenerated<>'' OR coalesce(pg_get_expr(d.adbin,d.adrelid) LIKE 'nextval(%',false) AS skip
      FROM pg_attribute a JOIN pg_class k ON k.oid=a.attrelid LEFT JOIN pg_attrdef d ON (d.adrelid,d.adnum)=(a.attrelid,a.attnum) WHERE k.relkind='r' AND k.relnamespace='public'::regnamespace AND a.attnum>0 AND NOT a.attisdropped ORDER BY k.relname,a.attnum`);
    const values: Record<string, string> = { uuid: same, integer: "1", smallint: "1", bigint: "1", numeric: "1", "double precision": "1", real: "1", boolean: "false", date: "2026-01-05", "timestamp with time zone": "2026-01-05T10:00:00Z", "timestamp without time zone": "2026-01-05T10:00:00Z",
      "time without time zone": "10:00", tstzrange: "[2026-01-05T10:00Z,2026-01-05T11:00Z)", daterange: "[2026-01-05,2026-01-06)", interval: "1 hour", text: "x", "character varying": "x", json: "{}", jsonb: "{}", bytea: "\\x00", "text[]": "{}", "uuid[]": "{}", "smallint[]": "{}", "integer[]": "{}", "boolean[]": "{}" };
    // The words of a rule that finds the person in a longer way, and the few states the tool waits for.
    const special: Record<string, Record<string, string>> = { membership: { role: "student" }, person_detail: { phone, usn: "4ZZ26EE001" }, signup_request: { name, phone, institution_id: i }, record_name: { name }, custody_loan: { returned_at: "2026-01-05T10:00:00Z" }, ragging_report: { state: "closed" },
      certificate: { body: `This certifies that ${name} ${secret}` }, guardian_link: { guardian_id: one("tenant").account }, transport_bus_rider: { name } };
    const found: Record<string, Record<string, string>> = { "notification|title": { title: `${name}'s bus is late` }, "push_message|body": { body: `${name}'s bus is late` }, "roster_import|rows": { rows: JSON.stringify([{ name, email }]) }, "transport_bus|import_notes": { import_notes: `{"${name} moved"}` },
      "person_detail_change|usn": { field: "usn", account_id: person }, "person_detail_change|account_id": { field: "phone" }, "fee_record|decision_reason": { student_id: person }, "team_player|reason": { student_id: person }, "service_request|handled_by": { student_id: person }, "alumni_record|contact_email": { contact_email: email, name },
      "student_admission|email": { email }, "import_reconciliation_row|outside_email": { outside_email: email }, "sign_in_code_request|email": { email }, "sign_in_failure|email": { email }, "sign_in_lock|email": { email: `${email} password code` }, "dev_mailbox|to_email": { to_email: email }, "verification|identifier": { identifier: `sign-in-otp-${email}` }, "dev_sms|to_phone": { to_phone: phone } };
    let rows = 0;
    const filled = new Set<string>();
    for (const rule of c.rules) {
      if (!["delete", "blank", "keep", "account"].includes(rule.how) || rule.table === "user" || rule.table === "deletion_request") continue;
      const mine = columns.filter(x => x.table === rule.table && !x.skip), names = c.people.filter(p => p.table === rule.table).map(p => p.column);
      const said = c.plain.filter(p => p.table === rule.table).flatMap(p => p.columns.split(" "));
      // A text that only another rule of this table replaces belongs to somebody else in this row.
      const others = c.rules.filter(r => r.table === rule.table && r !== rule).flatMap(r => changed(r.change)).filter(x => !changed(rule.change).includes(x));
      const row = (first: boolean) => Object.fromEntries(mine.map(x => {
        const given = found[`${rule.table}|${rule.key}`]?.[x.column] ?? special[rule.table]?.[x.column];
        if (given !== undefined) return [x.column, given];
        if (x.column === rule.key && names.includes(x.column)) return [x.column, person];
        if (names.includes(x.column)) return [x.column, one("admin").account];
        if (x.column === "institution_id") return [x.column, i];
        const free = c.texts.some(t => t.table === rule.table && t.column === x.column) && !said.includes(x.column) && !others.includes(x.column);
        if (free) return [x.column, x.type === "jsonb" || x.type === "json" ? JSON.stringify({ note: secret }) : x.type === "text[]" ? `{${secret}}` : x.type === "bytea" ? `\\x${Buffer.from(secret).toString("hex")}` : `${secret} by ${name}, ${email}, ${phone}`];
        assert.ok(x.type in values, `${rule.table}.${x.column} has a type this test does not know: ${x.type}`);
        return [x.column, x.type === "uuid" && !first && x.column !== "institution_id" ? randomUUID() : values[x.type]];
      }));
      for (const first of [true, false]) {
        const r = row(first);
        await client.query("SAVEPOINT row");
        try {
          await client.query(`INSERT INTO "${rule.table}" (${Object.keys(r).map(k => `"${k}"`).join(",")}) VALUES (${Object.keys(r).map((_, n) => `$${n + 1}`).join(",")})`, Object.values(r));
          rows++; filled.add(rule.table); break;
        } catch (error) {
          // The same key as another made row: once more with keys of its own.
          if (!["23505", "23P01"].includes((error as { code?: string }).code!)) throw new Error(`${rule.table} (${rule.key}): ${(error as Error).message}`);
          await client.query("ROLLBACK TO row");
        }
      }
    }
    const wanted = new Set(c.rules.filter(r => ["delete", "blank", "keep", "account"].includes(r.how) && !["user", "deletion_request"].includes(r.table)).map(r => r.table));
    assert.deepEqual([...wanted].filter(t => !filled.has(t)), [], "a row was made in every table that can hold something about a student");
    assert.ok(rows > 230);
    await client.query("INSERT INTO deletion_request (institution_id,id,account_id,what,details,state,answer,answered_by,closed_at) VALUES ($1,$2,$3,'everything',$4,'agreed',$4,$5,now())", [i, request, person, secret, one("admin").account]);
    // A made row whose other half was not made (a course, a trip) has a key that points nowhere: only those keys are let go. The others
    // stay, so a row that would be left behind by its parent still stops the deletion, and so do the tables' triggers.
    await client.query(`DO $$ DECLARE r record; v boolean; BEGIN
      FOR r IN SELECT c.conname,c.conrelid::regclass AS child,c.confrelid::regclass AS parent,
          (SELECT string_agg(format('c.%I=p.%I',a.attname,b.attname),' AND ') FROM unnest(c.conkey,c.confkey) k(x,y) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.x JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=k.y) AS same,
          (SELECT string_agg(format('c.%I IS NOT NULL',a.attname),' AND ') FROM unnest(c.conkey) k(x) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.x) AS filled
        FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE c.contype='f' AND t.relnamespace='public'::regnamespace AND c.confrelid<>'"user"'::regclass LOOP
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s c WHERE %s AND NOT EXISTS (SELECT 1 FROM %s p WHERE %s))',r.child,r.filled,r.parent,r.same) INTO v;
        IF v THEN EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',r.child,r.conname); END IF;
      END LOOP; END $$`);
    await client.query("SET LOCAL session_replication_role=origin");
    // Another student's row in the same tables is not touched.
    const untouched = await tablesWith(client, one("outsider").account);

    const seen = await tablesWith(client, secret);
    assert.ok(seen.length > 130, `the secret word stood in ${seen.length} tables before`);
    await joinTransaction(client, async () => {
      // Read on this connection: the tables are held by it.
      const list = (await client.query<{ part: string; how: string; n: string }>("SELECT part,how,n FROM public.erasure_preview($1,$2,$3)", [i, request, one("admin").account])).rows;
      assert.deepEqual([...new Set(list.map(l => l.part))].sort(), Object.keys(partWords).sort(), "the preview speaks of every part");
      await prepareErasure(one("admin"), { request, name });
      const done = await carryOutErasure(admin2, { request, name: ` ${name.toUpperCase()} ` });
      // A row that two rules find, or that goes with its parent, counts once when it is done and may count twice in the preview.
      for (const line of list.filter(l => l.how === "delete")) assert.ok(done[`${line.part}|delete`] > 0 && done[`${line.part}|delete`] <= Number(line.n) && done[`${line.part}|delete`] >= Number(line.n) * .85, `${line.part}: ${done[`${line.part}|delete`]} of ${line.n}`);
    });
    for (const word of [secret, name, email, phone]) assert.deepEqual(await tablesWith(client, word), [], `${word === secret ? "their words" : word === name ? "their name" : word === email ? "their email" : "their phone"} is in no table`);
    assert.deepEqual((await leftOf(client, person)).sort(), (await stays(client)).sort(), "their account is named only where a row stays");
    assert.deepEqual(await tablesWith(client, one("outsider").account), untouched);
    const { rows: [account] } = await client.query('SELECT name,image,email LIKE \'deleted-%@deleted.invalid\' AS gone FROM "user" WHERE id=$1', [person]);
    assert.deepEqual(account, { name: "Deleted person", image: null, gone: true });
    // Every replaced text keeps the rule of its column (the checks were lifted only to make the rows).
    for (const check of checks) if (c.rules.some(r => r.table === check.table && r.how === "blank" && changed(r.change).includes(check.column)) && !["ended_at", "revoked_at"].includes(check.column))
      assert.equal((await client.query(`SELECT 1 FROM "${check.table}" WHERE ("${check.column}"::text='Removed') AND NOT (${check.rule})`)).rowCount, 0, `${check.table}.${check.column} may not say Removed`);
  } finally { await client.query("ROLLBACK").catch(() => undefined); client.release(); }
});
const stays = async (client: Pick<PoolClient, "query">) => (await client.query<{ name: string }>(`SELECT DISTINCT table_name||'.'||key AS name FROM erasure_rule WHERE how IN ('blank','keep') AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=format('%I',table_name)::regclass AND a.attname=key
    AND a.atttypid='text'::regtype AND NOT a.attisdropped) AND key NOT IN ('email','contact_email','named_reporter_id','decision_reason','reason') ORDER BY 1`)).rows.map(r => r.name);

async function student(n: number, words = "Please delete it all.") {
  const account = `erase-${n}-${tag}`, who: Scope = { institution: i, account, role: "student" }, name = `Erik  Zxe${n}${tag}`;
  made.push(account);
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,$2,$3,true)`, [account, name, `${account}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, account]);
  await owner.query("INSERT INTO person_detail (institution_id,account_id,phone,usn,semester) VALUES ($1,$2,'+919812345678',$3,3)", [i, account, `4ER${tag}${n}`.toUpperCase()]);
  await owner.query("INSERT INTO learning_goal (institution_id,student_id,title) VALUES ($1,$2,$3)", [i, account, `Goal ${name}`]);
  const request = await askDeletion(who, { what: "everything", details: words });
  return { who, request, name, agree: () => answerDeletion(one("admin"), { request, decision: "agreed", answer: "Agreed." }) };
}
const kept = async (account: string) => (await owner.query<{ name: string; goals: number; phone: string | null; usn: string | null; current: boolean }>(`SELECT u.name,(SELECT count(*)::int FROM learning_goal WHERE student_id=u.id) AS goals,p.phone,p.usn,
  EXISTS (SELECT 1 FROM membership m WHERE m.account_id=u.id AND m.ended_at IS NULL) AS current FROM "user" u LEFT JOIN person_detail p ON p.account_id=u.id WHERE u.id=$1`, [account])).rows[0];

test("nothing goes without an agreed request, two different people and the typed name", async () => {
  const a = await student(1), before = await kept(a.who.account), first = one("admin"), name = a.name.replace("  ", " ");
  const refused = async (run: () => Promise<unknown>, words: RegExp) => { await assert.rejects(run, words); assert.deepEqual(await kept(a.who.account), before); };
  await refused(() => prepareErasure(first, { request: a.request, name }), /agreed request/);
  await a.agree();
  assert.deepEqual((await erasures(first))!.map(x => [x.request, x.prepared_by, x.mine]).filter(x => x[0] === a.request), [[a.request, null, false]]);
  assert.ok(!(await erasures(one("principal")))!.some(x => x.request === a.request), "the principal sees it once the office checked it");
  for (const who of ["student", "faculty", "hod"]) { assert.equal(await erasures(one(who)), null); await refused(() => prepareErasure(one(who), { request: a.request, name }), /Only the college office/); await refused(() => carryOutErasure(one(who), { request: a.request, name }), /Only the college office/); }
  await refused(() => prepareErasure({ ...first, institution: f.otherInstitution }, { request: a.request, name }), /Only the college office/);
  await refused(() => prepareErasure({ ...one("faculty"), role: "admin" }, { request: a.request, name }), /Only the college office/);
  await refused(() => carryOutErasure(admin2, { request: a.request, name }), /Somebody else has to check/);
  await refused(() => prepareErasure(first, { request: a.request, name: "Erik" }), /name does not match/);
  await refused(() => prepareErasure(first, { request: a.request, name: " " }), /Type the person/);
  await prepareErasure(first, { request: a.request, name });
  assert.deepEqual(await kept(a.who.account), before, "the first check deletes nothing");
  assert.equal((await toDelete(first)).length, 0, "it is not the first person's to decide");
  assert.equal((await toDelete(admin2)).length, 1);
  assert.equal((await toDelete(one("principal"))).length, 1);
  await refused(() => carryOutErasure(first, { request: a.request, name }), /a second person/);
  await refused(() => carryOutErasure(admin2, { request: a.request, name: "Someone Else" }), /name does not match/);
  await owner.query("UPDATE erasure SET prepared_at=now()-interval '15 days' WHERE request_id=$1", [a.request]);
  await refused(() => carryOutErasure(admin2, { request: a.request, name }), /too old/);
  await stopErasure(admin2, a.request);
  await refused(() => carryOutErasure(admin2, { request: a.request, name }), /Somebody else has to check/);
  // The app's own login has no way round the two functions.
  for (const text of ["INSERT INTO erasure (institution_id,request_id,prepared_by) VALUES ($1,$2,$3)", "DELETE FROM person_detail WHERE institution_id=$1 AND $2::text<>$3", "UPDATE erasure_rule SET how='none' WHERE $1::text||$2||$3<>''"])
    await assert.rejects(db.query(text, [i, a.request, first.account]), /permission denied/);
  // Two second people at once: one carries it out, the other is told.
  await prepareErasure(first, { request: a.request, name });
  const both = await Promise.allSettled([carryOutErasure(admin2, { request: a.request, name }), carryOutErasure(one("principal"), { request: a.request, name })]);
  assert.deepEqual(both.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((both.find(r => r.status === "rejected") as PromiseRejectedResult).reason), /already carried out/);
  assert.deepEqual(await kept(a.who.account), { name: "Deleted person", goals: 0, phone: null, usn: `4ER${tag}1`.toUpperCase(), current: false });
  for (const word of [name, a.name, `${a.who.account}@nexus.example.invalid`, "Please delete it all."]) assert.deepEqual(await tablesWith(owner, word), [], word);
  assert.ok((await erasuresDone(admin2)).some(d => d.request === a.request && d.first === "Mira Bose"));
  assert.deepEqual((await owner.query("SELECT action FROM audit_event WHERE entity_id=$1 ORDER BY id", [a.request])).rows.map(r => r.action),
    ["privacy.deletion_asked", "privacy.deletion_agreed", "privacy.erasure_prepared", "privacy.erasure_stopped", "privacy.erasure_prepared", "privacy.erasure_done"]);
  assert.deepEqual(await myDeletionRequests({ ...a.who }).then(r => r.length), 1);
});

test("the person can take an agreed deletion back until the second press, and not after it", async () => {
  const a = await student(7), before = await kept(a.who.account), first = one("admin");
  await a.agree();
  assert.equal((await myDeletionRequests(a.who))[0].open, true);
  const waited = (await toDelete(admin2)).length;
  await prepareErasure(first, { request: a.request, name: a.name });
  assert.equal((await toDelete(admin2)).length, waited + 1);
  await assert.rejects(withdrawDeletion(one("faculty"), a.request), /already/);
  await withdrawDeletion(a.who, a.request);
  assert.equal((await toDelete(admin2)).length, waited, "nobody is asked for it any more");
  await assert.rejects(carryOutErasure(admin2, { request: a.request, name: a.name }), /./);
  await assert.rejects(prepareErasure(first, { request: a.request, name: a.name }), /took the request back/);
  assert.deepEqual(await kept(a.who.account), before, "nothing was deleted");
  // Both press at the same moment: either it is taken back and nothing goes, or it is done and taking back is refused.
  const b = await student(8);
  await b.agree();
  await prepareErasure(first, { request: b.request, name: b.name });
  const [back, done] = await Promise.allSettled([withdrawDeletion(b.who, b.request), carryOutErasure(admin2, { request: b.request, name: b.name })]);
  assert.notEqual(back.status, done.status);
  assert.equal((await kept(b.who.account)).goals, done.status === "fulfilled" ? 0 : 1);
  if (done.status === "rejected") await carryOutErasure(admin2, { request: b.request, name: b.name }).then(() => assert.fail("deleted after it was taken back"), () => undefined);
  else await assert.rejects(withdrawDeletion(b.who, b.request), /already/);
});

test("two office presses and the person taking it back at the same moment: one side wins and every other press is told", async () => {
  const first = one("admin"), told = /took the request back|already|has to check this first|You checked this first|agreed request/;
  for (let n = 0; n < 12; n++) {
    const a = await student(20 + n); await a.agree();
    if (n % 2) await prepareErasure(first, { request: a.request, name: a.name });
    const presses = n % 2 ? [() => carryOutErasure(admin2, { request: a.request, name: a.name }), () => prepareErasure(admin2, { request: a.request, name: a.name }), () => withdrawDeletion(a.who, a.request)]
      : [() => prepareErasure(first, { request: a.request, name: a.name }), () => prepareErasure(admin2, { request: a.request, name: a.name }), () => withdrawDeletion(a.who, a.request)];
    const results = await Promise.allSettled((n % 4 < 2 ? presses : presses.reverse()).map(press => press())), back = results[n % 4 < 2 ? 2 : 0].status === "fulfilled";
    for (const r of results) if (r.status === "rejected") { assert.ok(r.reason instanceof WorkflowError, `round ${n}: ${r.reason}`); assert.match(r.reason.message, told); }
    const { rows: [now] } = await owner.query("SELECT r.state,(SELECT count(*)::int FROM erasure e WHERE e.request_id=r.id AND e.done_at IS NOT NULL) AS done,(SELECT count(*)::int FROM erasure e WHERE e.request_id=r.id) AS steps FROM deletion_request r WHERE r.id=$1", [a.request]);
    assert.deepEqual(now, back ? { state: "withdrawn", done: 0, steps: 0 } : { state: "agreed", done: 1, steps: 1 }, `round ${n}`);
    if (back) await assert.rejects(carryOutErasure(admin2, { request: a.request, name: a.name }), /took the request back/);
  }
});

test("what has to be finished first is said, staff work is never taken away, and another college keeps its part", async () => {
  const a = await student(2, "Second one."), name = a.name, first = one("admin");
  await a.agree();
  await owner.query("INSERT INTO membership (institution_id,account_id,role,ended_at) VALUES ($1,$2,'driver',now())", [i, a.who.account]);
  assert.match((await erasures(first))!.find(x => x.request === a.request)!.waits[0], /staff post/);
  await assert.rejects(prepareErasure(first, { request: a.request, name }), /staff post/);
  await owner.query("DELETE FROM membership WHERE account_id=$1 AND role='driver'", [a.who.account]);
  await prepareErasure(first, { request: a.request, name });
  // A step that only staff make, without a post: nobody explained it, so nothing is deleted.
  const notice = randomUUID();
  await owner.query("INSERT INTO notice (institution_id,id,author_id,author_role,title,body) VALUES ($1,$2,$3,'admin','Old notice','Text')", [i, notice, a.who.account]);
  await assert.rejects(carryOutErasure(admin2, { request: a.request, name }), /staff work here \(notice\)/);
  assert.equal((await kept(a.who.account)).goals, 1, "nothing was deleted");
  await owner.query("DELETE FROM notice WHERE id=$1", [notice]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.otherInstitution, a.who.account]);
  assert.equal((await erasures(first))!.find(x => x.request === a.request)!.elsewhere, true);
  await carryOutErasure(admin2, { request: a.request, name });
  const left = await kept(a.who.account);
  assert.deepEqual([left.name, left.goals, left.phone, left.current], [a.name, 0, null, true], "the shared sign-in account and the other college stay");
});

test("only this person's lines go: another person's alerts, the rest of an uploaded list and the notes about other riders stay", async () => {
  // A short name whose letters also stand inside ordinary words.
  const a = await student(3, "Third one."), name = `Arti`, email = `${a.who.account}@nexus.example.invalid`, i2 = randomUUID(), bus = randomUUID();
  await owner.query('UPDATE "user" SET name=$2 WHERE id=$1', [a.who.account, name]);
  await a.agree();
  const { rows: [event] } = await owner.query<{ id: string }>("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$1,'erase.test') RETURNING id", [i, admin2.account]);
  const alert = async (kind: string, title: string) => { await owner.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,$4,$1,$5)", [i, one("outsider").account, event.id, kind, title]);
    await owner.query("INSERT INTO push_message (institution_id,account_id,title,body,url) VALUES ($1,$2,$3,'Class cancelled today','/x')", [i, one("outsider").account, title]); };
  await alert("class", "Class moved: Artificial Intelligence"); await alert("notice", "New notice: Arti, please come to the office");
  const line = (n: number, who: string, mail: string) => ({ line: n, name: who, email: mail, usn: `4ER26EE00${n}`, errors: [] });
  await owner.query("INSERT INTO roster_import (institution_id,id,kind,mode,rows,created_by) VALUES ($1,$2,'students','pending',$3,$4)", [i, i2, JSON.stringify([line(2, "Uma", "uma@nexus.example.invalid"), line(3, name, email), line(4, "Ravi", `x${email}`)]), admin2.account]);
  await owner.query("INSERT INTO transport_bus (institution_id,id,code,area,import_notes) VALUES ($1,$2,$3,'Fictional area',$4)", [i, bus, `E${tag.slice(0, 3)}`, ["Row 4: Arti moved to stop 2", "Row 5: Bharti has no stop"]]);
  try {
    await prepareErasure(one("admin"), { request: a.request, name });
    await carryOutErasure(admin2, { request: a.request, name });
    const titles = async (table: string) => (await owner.query<{ title: string }>(`SELECT title FROM ${table} WHERE institution_id=$1 AND title LIKE '%Arti%'`, [i])).rows.map(r => r.title);
    for (const table of ["notification", "push_message"]) assert.deepEqual(await titles(table), ["Class moved: Artificial Intelligence"], table);
    assert.deepEqual((await owner.query("SELECT rows FROM roster_import WHERE id=$1", [i2])).rows[0].rows.map((r: { name: string }) => r.name), ["Uma", "Ravi"]);
    assert.deepEqual((await owner.query("SELECT import_notes FROM transport_bus WHERE id=$1", [bus])).rows[0].import_notes, ["Row 5: Bharti has no stop"]);
  } finally {
    await owner.query("DELETE FROM push_message WHERE title LIKE '%Artificial Intelligence'"); await owner.query("DELETE FROM notification WHERE event_id=$1", [event.id]);
    await owner.query("DELETE FROM audit_event WHERE id=$1", [event.id]);
    await owner.query("DELETE FROM roster_import WHERE id=$1", [i2]); await owner.query("DELETE FROM transport_bus WHERE id=$1", [bus]);
  }
});

test("a person of two colleges who is deleted in both keeps no sign-in account; codes that wait for them go too", async () => {
  const a = await student(4, "Fourth one."), other = f.otherInstitution, account = a.who.account, email = `${account}@nexus.example.invalid`, admins = [1, 2].map((n): Scope => ({ institution: other, account: `erase-other-${n}-${tag}`, role: "admin" }));
  made.push(...admins.map(x => x.account));
  for (const x of admins) { await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,'Other Office',$2,true)`, [x.account, `${x.account}@nexus.example.invalid`]); await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin')", [other, x.account]); }
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [other, account]);
  const there = await askDeletion({ ...a.who, institution: other }, { what: "everything", details: "There too." });
  await answerDeletion(admins[0], { request: there, decision: "agreed", answer: "Agreed." });
  await a.agree();
  await prepareErasure(one("admin"), { request: a.request, name: a.name });
  await carryOutErasure(admin2, { request: a.request, name: a.name });
  assert.equal((await kept(account)).name, a.name, "the other college still uses the account");
  await owner.query(`INSERT INTO verification (id,identifier,value,"expiresAt") VALUES ($1,$2,'x',now()+interval '10 minutes')`, [randomUUID(), `sign-in-otp-${email}`]);
  await owner.query("INSERT INTO sign_in_lock (email,tries) VALUES ($1,1),($2,1)", [email, `${email} password code`]);
  assert.equal((await erasures(admins[0]))!.find(x => x.request === there)!.elsewhere, false);
  await prepareErasure(admins[0], { request: there, name: a.name });
  await carryOutErasure(admins[1], { request: there, name: a.name });
  assert.equal((await kept(account)).name, "Deleted person");
  for (const word of [a.name, email]) assert.deepEqual(await tablesWith(owner, word), [], word);
});

test("a student who took back a request or ran a club's volunteering can be deleted; somebody else's request that they handled still stops it", async () => {
  const a = await student(5, "Fifth one."), who = a.who.account, activity = randomUUID(), foreign = randomUUID();
  await a.agree();
  await owner.query(`INSERT INTO service_request (institution_id,student_id,description,status,handled_by,outcome,closed_at,withdrawn_at) VALUES ($1,$2,'My words','declined',$2,'Taken back by the student.',now(),now())`, [i, who]);
  await owner.query(`INSERT INTO service_activity (institution_id,id,title,description,location,starts_on,ends_on,coordinator_id,coordinator_role,published_by) VALUES ($1,$2,'Clean lake day','My words','Lake',current_date,current_date,$3,'faculty',$3)`, [i, activity, who]);
  await owner.query(`INSERT INTO service_request (institution_id,id,student_id,description,status,handled_by) VALUES ($1,$2,$3,'Not theirs','in_progress',$4)`, [i, foreign, one("outsider").account, who]);
  try {
    await assert.rejects(prepareErasure(one("admin"), { request: a.request, name: a.name }), /staff post/);
    await owner.query("DELETE FROM service_request WHERE id=$1", [foreign]);
    await prepareErasure(one("admin"), { request: a.request, name: a.name });
    await carryOutErasure(admin2, { request: a.request, name: a.name });
    assert.equal((await kept(who)).name, "Deleted person");
    assert.deepEqual(await tablesWith(owner, "My words"), []);
  } finally {
    await owner.query("DELETE FROM service_request WHERE student_id=$1 OR id=$2", [who, foreign]); await owner.query("DELETE FROM service_activity WHERE id=$1", [activity]);
  }
});
