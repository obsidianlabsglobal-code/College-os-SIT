// covers: OP-003, OP-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { WorkflowError } from "../lib/assignments";
import { notifications, roleKinds } from "../lib/automation";
import { db } from "../lib/db";
import { grantDelegation } from "../lib/delegation";
import { copiesOutOfUse, libraryDeskHolds, overdueLoans } from "../lib/lab-desk";
import { applyImport, reviewImportRow, stageCatalogue } from "../lib/library-import";
import { addHolding, cancelHold, holdings, holds, issueLoan, placeHold, releasedHolds, releaseHold, renewLoan, restoreCopy, returnLoan } from "../lib/operations";
import { inAppOnlyKinds, rolePhoneKinds, saveSubscriptions } from "../lib/preferences";
import { deliverPush, forgetStoredPushKeys, newPushKeyPair, reminderKinds } from "../lib/push";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// The next person in a title's queue is told in the transaction that frees a copy, exactly one person per free copy, and
// borrowers are reminded once per stage. Everything runs on real PostgreSQL with separate connections for each request.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const as = new Map<string, Scope>();
const i = f.institution, tag = randomUUID().slice(0, 8);
const equipment = randomUUID();
const people = ["student", "outsider", "faculty", "replacement", "hod", "principal"] as const;
const endpoint = `https://fcm.googleapis.com/fcm/send/nexus-library-${tag}`;
const realFetch = globalThis.fetch;
const pushEnv = ["NEXUS_PUSH_PUBLIC_KEY", "NEXUS_PUSH_PRIVATE_KEY", "NEXUS_PUSH_SUBJECT"] as const;
let today = "", timezone = "";
const me = (alias: string) => as.get(alias)!;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const scan = async () => (await worker.query<{ sent: number }>("SELECT public.library_reminder_scan() AS sent")).rows[0].sent;
/** Every "ready" alert ever written for these holds, as aliases in the order they were told. */
const told = async (book: string) => (await owner.query<{ recipient_id: string }>(`SELECT n.recipient_id FROM notification n JOIN library_hold h
    ON (h.institution_id,h.id)=(n.institution_id,n.entity_id) WHERE n.kind='library_hold' AND h.book_id=$1 ORDER BY n.event_id`, [book])).rows
  .map(r => people.find(p => me(p).account === r.recipient_id));
const ready = async (book: string) => (await owner.query<{ member_id: string }>(
  "SELECT member_id FROM library_hold WHERE book_id=$1 AND ended_at IS NULL AND ready_at IS NOT NULL ORDER BY created_at", [book])).rows.map(r => people.find(p => me(p).account === r.member_id));
/** A title with `copies` copies, all lent to people outside the queue, and these people waiting in this order. */
async function lentOut(name: string, copies: number, queue: readonly (typeof people)[number][]) {
  const admin = me("admin"), book = await addHolding(admin, { title: `${name} ${tag}`, author: "Fictional Author", copies });
  const loans: string[] = [];
  // Several copies may go to one borrower; the domain only counts copies.
  for (let n = 0; n < copies; n++) loans.push(await issueLoan(admin, { item: book, kind: "book", borrower: me("principal").account, due: day(20) }));
  const held: Record<string, string> = {};
  for (const alias of queue) held[alias] = await placeHold(me(alias), book);
  return { book, loans, held };
}
const back = (loan: string, condition = "good") => returnLoan(me("admin"), { loan, condition });

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL])
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
  ({ rows: [{ today, timezone }] } = await owner.query(`SELECT to_char(clock_timestamp() AT TIME ZONE timezone,'YYYY-MM-DD') AS today,timezone FROM institution WHERE id=$1`, [i]));
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','Fictional store')", [i, equipment, `Function generator ${tag}`]);
});
after(async () => {
  try {
    globalThis.fetch = realFetch;
    await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, timezone]);
    const books = "SELECT id FROM library_item WHERE title LIKE $1", like = [`% ${tag}`];
    await owner.query(`DELETE FROM notification WHERE kind='library_hold' AND entity_id IN (SELECT id FROM library_hold WHERE book_id IN (${books}))`, like);
    await owner.query(`DELETE FROM notification WHERE kind='loan_due' AND entity_id IN (SELECT id FROM custody_loan WHERE resource_id='${equipment}' OR book_id IN (${books}))`, like);
    await owner.query("DELETE FROM push_subscription WHERE endpoint LIKE $1", [`${endpoint}%`]);
    await owner.query("DELETE FROM push_message WHERE kind IN ('library_hold','loan_due') AND body LIKE $1", [`%${tag}%`]);
    await owner.query(`DELETE FROM library_hold WHERE book_id IN (${books})`, like);
    await owner.query(`DELETE FROM custody_loan WHERE resource_id='${equipment}' OR book_id IN (${books})`, like);
    await owner.query("DELETE FROM delegation WHERE reason=$1", [`Fictional desk ${tag}`]);
    await owner.query("DELETE FROM library_import_row WHERE import_id IN (SELECT id FROM library_import WHERE source LIKE $1)", like);
    await owner.query("DELETE FROM library_import WHERE source LIKE $1", like);
    await owner.query("DELETE FROM library_item WHERE title LIKE $1", like);
    await owner.query("DELETE FROM campus_resource WHERE id=$1", [equipment]);
    await owner.query("DELETE FROM account_suspension WHERE reason=$1", [`Fictional ${tag}`]);
    await owner.query("DELETE FROM account_preference WHERE institution_id=$1 AND account_id=ANY($2)", [i, [me("hod").account, me("student").account]]);
  } finally {
    await Promise.all([owner.end(), worker.end(), db.end()]);
  }
});

test("a good return tells the first person waiting at once; a second return tells the second; nobody is told twice", async () => {
  const { book, loans, held } = await lentOut("Machine Drawing", 2, ["student", "outsider", "faculty"]);
  assert.deepEqual(await told(book), [], "waiting alone tells nobody");
  await rejects(() => returnLoan(me("student"), { loan: loans[0], condition: "good" }));
  await rejects(() => returnLoan({ ...me("admin"), institution: f.otherInstitution }, { loan: loans[0], condition: "good" }));
  assert.deepEqual(await told(book), [], "a refused return tells nobody");

  await back(loans[0]);
  assert.deepEqual(await told(book), ["student"]);
  const [alert] = (await notifications(me("student"))).filter(n => n.kind === "library_hold");
  assert.deepEqual([alert.title, alert.entity_id], [`Ready to collect at the library desk: Machine Drawing ${tag}`, held.student]);
  assert.ok(!(await notifications(me("outsider"))).some(n => n.kind === "library_hold"));
  assert.equal((await holds(me("student"))).find(h => h.id === held.student)?.ready_at instanceof Date, true, "the member's own hold says so");
  assert.equal((await holds(me("outsider"))).find(h => h.id === held.outsider)?.ready_at, null);
  assert.deepEqual([(await holdings(me("student"), tag))[0].my_hold_ready, (await holdings(me("outsider"), tag))[0].my_hold_ready], [true, false]);
  assert.deepEqual((await libraryDeskHolds(me("admin"))).filter(h => h.title.endsWith(tag)).map(h => [h.member, h.position, h.ready_on !== null]),
    [["Asha Sen", 1, true], ["Neel Das", 2, false], ["Riya Rao", 3, false]]);
  assert.deepEqual(await libraryDeskHolds(me("student")), []);
  assert.deepEqual(await libraryDeskHolds({ ...me("admin"), institution: f.otherInstitution }), []);

  await rejects(() => back(loans[0]), /already returned/);
  await scan();
  assert.deepEqual(await told(book), ["student"], "a repeated return and a nightly run tell nobody again");
  await back(loans[1]);
  assert.deepEqual(await told(book), ["student", "outsider"], "two free copies, exactly two people");
  // The kept copies cannot go to someone further back.
  await rejects(() => issueLoan(me("admin"), { item: book, kind: "book", borrower: me("faculty").account, due: day(5) }), /asked earlier/);
  // Collecting ends the hold and its alert; the other promise stands and the third person still waits.
  await issueLoan(me("admin"), { item: book, kind: "book", borrower: me("student").account, due: day(5) });
  assert.ok(!(await notifications(me("student"))).some(n => n.entity_id === held.student), "a collected book is not still shown as ready");
  assert.deepEqual([await ready(book), await told(book)], [["outsider"], ["student", "outsider"]]);
  await cancelHold(me("outsider"), held.outsider);
  assert.deepEqual([await ready(book), await told(book)], [["faculty"], ["student", "outsider", "faculty"]], "leaving the queue passes the copy on");
  assert.equal(Number((await owner.query("SELECT count(*) FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='library.copy_ready' AND ref='system'", [i, book])).rows[0].count), 3);
});

test("a lost or damaged copy is not promised or counted as available until the desk puts it back", async () => {
  const { book, loans } = await lentOut("Thermal Physics", 2, ["student", "outsider"]);
  await back(loans[0], "lost");
  await back(loans[1], "damaged");
  assert.deepEqual(await told(book), []);
  const [seen] = (await holdings(me("faculty"), tag)).filter(h => h.id === book);
  assert.deepEqual([seen.copies, seen.available, seen.out_of_use, seen.waiting], [2, 0, 2, 2]);
  await rejects(() => issueLoan(me("admin"), { item: book, kind: "book", borrower: me("student").account, due: day(5) }), /No copy/);
  assert.deepEqual((await copiesOutOfUse(me("admin"))).filter(c => c.title.endsWith(tag)).map(c => c.reason).sort(), ["damaged", "lost"]);
  assert.deepEqual(await copiesOutOfUse(me("student")), []);
  for (const other of [me("student"), me("faculty"), { ...me("admin"), institution: f.otherInstitution }]) await rejects(() => restoreCopy(other, loans[1]), /unavailable|out of date|can do this/);
  // Two clicks at once: one puts it back, one is told it is done, one person hears.
  const twice = await Promise.allSettled([restoreCopy(me("admin"), loans[1]), restoreCopy(me("admin"), loans[1])]);
  assert.deepEqual(twice.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.deepEqual(await told(book), ["student"]);
  await restoreCopy(me("admin"), loans[0]);
  assert.deepEqual(await told(book), ["student", "outsider"]);
  assert.deepEqual((await copiesOutOfUse(me("admin"))).filter(c => c.title.endsWith(tag)), []);
});

test("returns, cancelled holds and lending at the same moment: always exactly one person per free copy", async () => {
  for (let round = 0; round < 6; round++) {
    const { book, loans, held } = await lentOut(`Race ${round}`, 2, ["student", "outsider", "faculty", "replacement"]);
    // Hold the title so every request is truly waiting on the same row, then let them go together.
    const gate = await owner.connect();
    await gate.query("BEGIN");
    await gate.query("SELECT 1 FROM library_item WHERE id=$1 FOR UPDATE", [book]);
    const work = Promise.all([back(loans[0]), back(loans[1]), cancelHold(me("student"), held.student)]);
    await new Promise(resolve => setTimeout(resolve, 60));
    const early = await told(book);
    await gate.query("COMMIT");
    gate.release();
    await work;
    assert.deepEqual(early, [], "nobody is told before the change commits");
    assert.deepEqual(await ready(book), ["outsider", "faculty"], `round ${round}: two copies, the first two still waiting`);
    const heard = await told(book);
    assert.equal(new Set(heard).size, heard.length, "nobody hears twice");
    assert.ok(heard.includes("outsider") && heard.includes("faculty") && !heard.includes("replacement"), `round ${round}: ${heard}`);
  }
});

test("the same return sent twice at once is recorded once and tells one person", async () => {
  const { book, loans } = await lentOut("Double click", 1, ["student", "outsider"]);
  const results = await Promise.allSettled([back(loans[0]), back(loans[0])]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.deepEqual(await told(book), ["student"]);
});

test("a hold placed while the copy is being returned sees that copy: nobody waits for a book on the shelf", async () => {
  const { book, loans } = await lentOut("Return race", 1, []);
  const c = await owner.connect();
  try {
    // The return is written but not committed, holding the title as returnLoan does; the hold request arrives meanwhile.
    await c.query("BEGIN");
    await c.query("SELECT 1 FROM library_item WHERE id=$1 FOR UPDATE", [book]);
    await c.query("UPDATE custody_loan SET returned_at=clock_timestamp(),received_by=$2,condition='good' WHERE id=$1", [loans[0], me("admin").account]);
    const asked = rejects(() => placeHold(me("student"), book), /on the shelf/);
    for (let n = 0; !(await owner.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='nexus_app' AND wait_event_type='Lock'")).rowCount; n++) {
      assert.ok(n < 200, "the hold waits for the title");
      await new Promise(r => setTimeout(r, 20));
    }
    await c.query("COMMIT");
    await asked;
  } finally { await c.query("ROLLBACK"); c.release(); }
  assert.deepEqual([await ready(book), await told(book)], [[], []]);
});

test("the library desk releases an uncollected hold with a reason: that member and the next one are told, once", async () => {
  const { book, loans, held } = await lentOut("Compiler Design", 1, ["student", "outsider"]);
  const reason = "Not collected for a week", desk = me("hod");
  await rejects(() => releaseHold(me("admin"), { hold: held.student, reason }), /No copy is waiting/);
  await back(loans[0]);
  assert.deepEqual(await ready(book), ["student"]);
  for (const who of [me("student"), me("outsider"), me("faculty"), desk, { ...me("admin"), institution: f.otherInstitution }, me("tenant")])
    await rejects(() => releaseHold(who, { hold: held.student, reason }), /unavailable|out of date|can do this/);
  await rejects(() => releaseHold(me("admin"), { hold: held.student, reason: "  " }));
  // Lent the library-desk duty, a head of department may; two clicks at once release it once.
  await grantDelegation(me("admin"), { duty: "library", delegate: desk.account, days: 5, reason: `Fictional desk ${tag}` });
  await owner.query("INSERT INTO push_subscription (institution_id,account_id,endpoint) VALUES ($1,$2,$3)", [i, me("student").account, `${endpoint}-released`]);
  const both = await Promise.allSettled([1, 2].map(() => releaseHold(desk, { hold: held.student, reason })));
  assert.deepEqual(both.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((both.find(r => r.status === "rejected") as PromiseRejectedResult).reason), /No copy is waiting/);
  assert.deepEqual([await ready(book), await told(book)], [["outsider"], ["student", "student", "outsider"]], "the next person is told at once");
  const { rows } = await owner.query("SELECT title FROM notification WHERE entity_id=$1 ORDER BY event_id", [held.student]);
  assert.deepEqual(rows.map(r => r.title), [`Ready to collect at the library desk: Compiler Design ${tag}`, `Your hold was released: Compiler Design ${tag}. The copy is no longer kept for you.`]);
  assert.deepEqual((await notifications(me("student"))).filter(x => x.entity_id === held.student).map(x => x.title),
    [`Your hold was released: Compiler Design ${tag}. The copy is no longer kept for you.`], "the inbox shows the release and no longer the old ready alert");
  assert.equal((await owner.query("SELECT 1 FROM push_message WHERE account_id=$1 AND title='Your library hold was released' AND body LIKE $2", [me("student").account, `Compiler Design ${tag}%`])).rowCount, 1);
  const { rows: log } = await owner.query("SELECT actor_id,subject_id,to_jsonb(e)::text AS whole FROM audit_event e WHERE entity_id=$1 AND action='library.hold_released'", [held.student]);
  assert.deepEqual(log.map(r => [r.actor_id, r.subject_id, r.whole.includes(reason)]), [[desk.account, me("student").account, false]]);
  // They see why, until they ask again; the copy can be lent to the next person.
  assert.deepEqual((await releasedHolds(me("student"))).filter(h => h.title.includes(tag)).map(h => [h.id, h.reason]), [[held.student, reason]]);
  assert.deepEqual((await releasedHolds(me("outsider"))).filter(h => h.title.includes(tag)), []);
  await issueLoan(me("admin"), { item: book, kind: "book", borrower: me("outsider").account, due: day(5) });
  await placeHold(me("student"), book);
  await owner.query("DELETE FROM push_subscription WHERE endpoint=$1", [`${endpoint}-released`]);
  await owner.query("DELETE FROM push_message WHERE title='Your library hold was released' AND body LIKE $1", [`%${tag}%`]);
  await owner.query("DELETE FROM delegation WHERE reason=$1", [`Fictional desk ${tag}`]);
  assert.deepEqual((await releasedHolds(me("student"))).filter(h => h.title.includes(tag)), []);
});

test("reminders prepared at night are offered in the app only; the ready-to-collect phone alert stays", () => {
  assert.deepEqual([...inAppOnlyKinds].sort(), reminderKinds.filter(k => k !== "library_hold").sort(), "every kind the night pass writes and holds back");
  for (const kinds of Object.values(rolePhoneKinds)) assert.ok(kinds.includes("library_hold"));
});

test("a suspended or departed member is passed over, and the nightly run passes on a copy nobody at the desk touched", async () => {
  const { book, loans, held } = await lentOut("Soil Mechanics", 1, ["replacement", "outsider", "faculty"]);
  await owner.query("INSERT INTO account_suspension (institution_id,account_id,reason,suspended_by) VALUES ($1,$2,$3,$4)", [i, me("replacement").account, `Fictional ${tag}`, me("admin").account]);
  await back(loans[0]);
  assert.deepEqual(await told(book), ["outsider"], "someone suspended is not promised a copy");
  assert.equal((await holdings(me("faculty"), tag)).find(h => h.id === book)?.waiting, 2);
  // Back from suspension, they are first in line again but never take a copy already promised.
  await owner.query("UPDATE account_suspension SET lifted_at=now() WHERE reason=$1", [`Fictional ${tag}`]);
  await scan();
  assert.deepEqual([await told(book), await ready(book)], [["outsider"], ["outsider"]]);
  await rejects(() => issueLoan(me("admin"), { item: book, kind: "book", borrower: me("replacement").account, due: day(5) }), /asked earlier/);
  // The person it is kept for leaves the college: nobody clicks anything, so the nightly run passes it on, once.
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, me("outsider").account]);
  try {
    await scan(); await scan();
    assert.deepEqual([await told(book), await ready(book)], [["outsider", "replacement"], ["replacement"]]);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [i, me("outsider").account]);
  }
  await scan();
  assert.deepEqual(await ready(book), ["replacement"], "coming back does not take the copy from the person told since");
  await cancelHold(me("replacement"), held.replacement);
  assert.deepEqual(await told(book), ["outsider", "replacement", "outsider"], "told again only because a copy is free for them again");
});

test("copies added from a catalogue file go to the people waiting", async () => {
  const { book } = await lentOut("Digital Circuits", 1, ["student", "outsider", "faculty"]);
  const file = `title,author,copies\nDigital Circuits ${tag},Fictional Author,2`;
  const staged = await stageCatalogue(me("admin"), { source: `Reading room ${tag}`, filename: "more.csv", text: file });
  await reviewImportRow(me("admin"), { import: staged.id, line: 2, action: "add_copies" });
  assert.deepEqual(await told(book), []);
  assert.equal((await applyImport(me("admin"), staged.id)).merged, 1);
  assert.deepEqual(await told(book), ["student", "outsider"]);
  await rejects(() => applyImport(me("admin"), staged.id), /already been applied/);
  assert.deepEqual(await told(book), ["student", "outsider"]);
});

test("the phone is woken after the return commits, unless the member turned it off; a member who turned the alert off keeps their copy", async () => {
  const pair = newPushKeyPair(), saved = pushEnv.map(k => process.env[k]);
  [process.env.NEXUS_PUSH_PUBLIC_KEY, process.env.NEXUS_PUSH_PRIVATE_KEY, process.env.NEXUS_PUSH_SUBJECT] = [pair.publicKey, pair.privateKey, "mailto:library@nexus.example.invalid"];
  forgetStoredPushKeys();
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => { calls.push(String(url)); return new Response(null, { status: 201 }); }) as typeof fetch;
  try {
    for (const alias of ["student", "hod"]) await owner.query("INSERT INTO push_subscription (institution_id,account_id,endpoint) VALUES ($1,$2,$3)", [i, me(alias).account, `${endpoint}/${alias}`]);
    const first = await lentOut("Phone One", 1, ["student"]);
    await back(first.loans[0]);
    assert.deepEqual(calls, [`${endpoint}/student`], "woken at once, whatever the hour: someone at the desk just did this");
    const messages = async (alias: string) => (await owner.query("SELECT title,body,url,phone_state FROM push_message WHERE account_id=$1 AND kind='library_hold' AND body LIKE $2 ORDER BY created_at", [me(alias).account, `%${tag}%`])).rows;
    assert.deepEqual(await messages("student"), [{ title: "Your library book is ready", body: `Phone One ${tag}. Collect it at the library desk.`,
      url: `/facilities?institution=${i}&role=student#my-holds`, phone_state: "sent" }]);
    // Phone off, app on.
    await saveSubscriptions(me("student"), roleKinds.student, { in_app: roleKinds.student as never[], phone: ["bus", "fee"] });
    const second = await lentOut("Phone Two", 1, ["student"]);
    await back(second.loans[0]);
    assert.deepEqual([calls.length, (await messages("student"))[1].phone_state, await told(second.book)], [1, "muted", ["student"]]);
    // The whole kind off: no alert and no phone message, but the copy is still kept for them.
    await saveSubscriptions(me("hod"), roleKinds.hod, { in_app: roleKinds.hod.filter(k => k !== "library_hold") as never[], phone: ["library_hold", "loan_due"] });
    const third = await lentOut("Phone Three", 1, ["hod"]);
    await back(third.loans[0]);
    assert.deepEqual([await told(third.book), await ready(third.book), (await messages("hod")).length, calls.length], [[], ["hod"], 0, 1]);

    // A reminder written at night waits for the morning; the same message goes out by day.
    const { rows: [{ id }] } = await owner.query<{ id: string }>(`INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
      VALUES ($1,$2,'Due back today',$3,$4,'loan_due') RETURNING id::text`, [i, me("hod").account, `Night ${tag}`, `/facilities?institution=${i}&role=hod`]);
    const clockTo = (hour: number) => { const o = ((hour - new Date().getUTCHours()) % 24 + 24) % 24, e = o > 12 ? o - 24 : o;
      return owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, e === 0 ? "UTC" : `Etc/GMT${e > 0 ? "-" : "+"}${Math.abs(e)}`]); };
    const state = async () => (await owner.query("SELECT phone_state FROM push_message WHERE id=$1", [id])).rows[0].phone_state;
    const before = calls.length;
    await clockTo(3);
    await deliverPush({ ids: [id], holdAtNight: reminderKinds });
    assert.deepEqual([await state(), calls.length], ["waiting", before]);
    await owner.query("UPDATE push_message SET created_at=created_at-interval '5 hours' WHERE id=$1", [id]);
    await clockTo(8);
    await deliverPush({ ids: [id], holdAtNight: reminderKinds });
    assert.deepEqual([await state(), calls.length], ["sent", before + 1]);
  } finally {
    globalThis.fetch = realFetch;
    pushEnv.forEach((k, n) => { if (saved[n] === undefined) delete process.env[k]; else process.env[k] = saved[n]; });
    await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, timezone]);
    await owner.query("DELETE FROM push_subscription WHERE endpoint LIKE $1", [`${endpoint}%`]);
    await owner.query("DELETE FROM account_preference WHERE institution_id=$1 AND account_id=ANY($2)", [i, [me("hod").account, me("student").account]]);
  }
});

test("each due stage is sent once, renewal starts again, return stops it, and missed nights send only today's stage", async () => {
  const admin = me("admin"), student = me("student");
  const book = await addHolding(admin, { title: `Signals ${tag}`, author: "Fictional Author", copies: 5 });
  const loan = await issueLoan(admin, { item: book, kind: "book", borrower: student.account, due: day(3) });
  const kit = await issueLoan(admin, { item: equipment, kind: "equipment", borrower: me("faculty").account, due: day(3) });
  const titles = async (of: string) => (await owner.query<{ title: string }>("SELECT title FROM notification WHERE kind='loan_due' AND entity_id=$1 ORDER BY event_id", [of])).rows.map(r => r.title);
  /** Moves this test's loans and what was already sent `n` days into the past: the same as `n` nights passing. */
  const nights = async (n: number) => {
    await owner.query("UPDATE custody_loan SET due_on=due_on-$2::int WHERE id=ANY($1)", [[loan, kit], n]);
    await owner.query("UPDATE loan_reminder SET due_on=due_on-$2::int,sent_at=sent_at-make_interval(days=>$2::int) WHERE loan_id=ANY($1)", [[loan, kit], n]);
  };
  const due = async (of: string) => (await owner.query("SELECT to_char(due_on,'DD Mon YYYY') AS d FROM custody_loan WHERE id=$1", [of])).rows[0].d;
  await scan();
  assert.deepEqual([await titles(loan), await titles(kit)], [[], []], "three days before: nothing yet");
  await nights(1); await scan(); await scan();
  assert.deepEqual(await titles(loan), [`Due back in 2 days: Signals ${tag} (${await due(loan)}).`]);
  assert.deepEqual(await titles(kit), [`Due back in 2 days: Function generator ${tag} (${await due(kit)}).`], "equipment is reminded the same way");
  await nights(1); await scan();
  assert.equal((await titles(loan)).length, 1, "the day after is the same stage");
  await nights(1); await scan(); await scan();
  assert.deepEqual((await titles(loan)).slice(1), [`Due back today: Signals ${tag}.`]);
  assert.ok((await notifications(student)).some(n => n.kind === "loan_due" && n.entity_id === loan));

  // Renewed on the day: earlier reminders disappear from the inbox, and the stages start again for the new date.
  await renewLoan(student, loan);
  assert.ok(!(await notifications(student)).some(n => n.entity_id === loan), "a renewed loan no longer says it is due");
  await scan();
  assert.equal((await titles(loan)).length, 2);
  // Nine nights without a run: only the stage that applies now, not the ones that passed.
  await nights(9); await scan(); await scan();
  assert.deepEqual((await titles(kit)).slice(2), [`Overdue by 9 days: Function generator ${tag} was due back on ${await due(kit)}. Please return it.`], "the kit was due nine days ago: one message");
  assert.equal((await titles(loan)).length, 2, "the renewed book is due in five days");
  await nights(3); await scan();
  assert.equal((await titles(loan)).length, 3, "two days before the new date");
  assert.equal((await titles(kit)).length, 3, "day 12 is the same overdue week as day 9");
  await nights(3); await scan(); await scan();
  assert.match((await titles(loan))[3], /^Overdue by 1 day: Signals /);
  assert.equal((await titles(kit)).length, 4, "day 15 starts the next week");

  // The desk's list, in the college only and never one's own loans.
  const late = (await overdueLoans(admin)).filter(l => l.id === loan || l.id === kit);
  assert.deepEqual(late.map(l => [l.kind, l.borrower, l.days, l.reminded_on, l.member]), [["equipment", "Riya Rao", 15, today, true], ["book", "Asha Sen", 1, today, true]]);
  for (const other of [student, me("faculty"), { ...admin, institution: f.otherInstitution }, me("tenant")]) assert.deepEqual((await overdueLoans(other)).filter(l => l.id === loan || l.id === kit), []);

  await back(loan);
  assert.ok(!(await notifications(student)).some(n => n.entity_id === loan), "a returned book is not still shown as overdue");
  await returnLoan(admin, { loan: kit, condition: "good" });
  await nights(30); await scan();
  assert.deepEqual([(await titles(loan)).length, (await titles(kit)).length], [4, 4], "nothing after the return");
});

test("reminders respect mutes, suspension and the college's own date, and concurrent runs send once", async () => {
  const admin = me("admin");
  const book = await addHolding(admin, { title: `Networks ${tag}`, author: "Fictional Author", copies: 5 });
  const lend = async (alias: string) => issueLoan(admin, { item: book, kind: "book", borrower: me(alias).account, due: day(1) });
  const [quiet, away, normal] = [await lend("hod"), await lend("replacement"), await lend("outsider")];
  const count = async (loan: string) => Number((await owner.query("SELECT count(*) FROM notification WHERE kind='loan_due' AND entity_id=$1", [loan])).rows[0].count);
  await saveSubscriptions(me("hod"), roleKinds.hod, { in_app: roleKinds.hod.filter(k => k !== "loan_due") as never[], phone: [] });
  await owner.query("DELETE FROM account_suspension WHERE reason=$1", [`Fictional ${tag}`]);
  await owner.query("INSERT INTO account_suspension (institution_id,account_id,reason,suspended_by) VALUES ($1,$2,$3,$4)", [i, me("replacement").account, `Fictional ${tag}`, admin.account]);
  await Promise.all([scan(), scan(), scan()]);
  assert.deepEqual([await count(quiet), await count(away), await count(normal)], [0, 0, 1]);
  assert.match((await owner.query("SELECT title FROM notification WHERE kind='loan_due' AND entity_id=$1", [normal])).rows[0].title, /^Due back tomorrow: Networks /);
  // Turned on again, they get the stage that applies now.
  await owner.query("DELETE FROM account_preference WHERE institution_id=$1 AND account_id=$2", [i, me("hod").account]);
  await owner.query("UPDATE account_suspension SET lifted_at=now() WHERE reason=$1", [`Fictional ${tag}`]);
  await scan();
  assert.deepEqual([await count(quiet), await count(away), await count(normal)], [1, 1, 1]);
  // Where it is already tomorrow, the same loan is due today.
  const { rows: [{ zone }] } = await owner.query<{ zone: string }>(`SELECT z AS zone FROM unnest(ARRAY['Etc/GMT-14','Pacific/Kiritimati','Etc/GMT+12']) z
    WHERE (clock_timestamp() AT TIME ZONE z)::date<>$1::date LIMIT 1`, [today]);
  await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, zone]);
  try {
    const { rows: [{ local }] } = await owner.query("SELECT (clock_timestamp() AT TIME ZONE $1)::date::text AS local", [zone]);
    await scan();
    assert.equal(await count(normal), local === day(1) ? 2 : 1, `college date ${local}`);
  } finally { await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, timezone]); }
  assert.equal(await worker.query("SELECT 1 FROM loan_reminder").catch((e: { code?: string }) => e.code), "42501", "the worker works only through the function");
  assert.equal(await db.query("SELECT public.library_reminder_scan()").catch((e: { code?: string }) => e.code), "42501", "the web app cannot start a scan");
});
