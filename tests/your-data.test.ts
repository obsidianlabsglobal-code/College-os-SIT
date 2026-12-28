// "Your data" in Settings: the copy holds only the person's own records, a given choice can be taken back, and asking for deletion
// is a record the office answers and never a deletion by itself. Real PostgreSQL, fictional people.
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { copyPage, dataCopy, parts } from "../lib/data-copy";
import { preferences } from "../lib/preferences";
import { answerDeletion, askDeletion, deletionRequests, keptRecords, myDeletionRequests, openChoices, privacyContact, setPrivacyContact, takeBack, withdrawDeletion } from "../lib/your-data";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const who = {} as Record<"student" | "outsider" | "faculty" | "hod" | "admin" | "principal", Scope>;
let names: { id: string; name: string; email: string }[] = [];
before(async () => {
  names = (await owner.query<{ id: string; name: string; email: string }>('SELECT id,name,email FROM "user"')).rows;
  for (const key of ["student", "outsider", "faculty", "hod", "admin", "principal"] as const)
    who[key] = { institution: f.institution, account: names.find(person => person.email === demoEmail(key))!.id, role: key === "outsider" ? "student" : key };
});
after(async () => { await owner.end(); await db.end(); });
const refused = (run: Promise<unknown>, words = /unavailable/) => assert.rejects(() => run, words);

test("every part of the copy reads by the person and the college, and runs for every role", async () => {
  for (const part of parts) { assert.match(part.sql, /\$1/, part.title); assert.match(part.sql, /\$2/, part.title); }
  for (const scope of Object.values(who)) {
    const copy = await dataCopy(scope);
    assert.equal(copy.parts.find(part => part.title === "Your account")!.rows.length, 1, scope.role);
    const roles = parts.filter(part => !part.roles || part.roles.includes(scope.role)).length;
    assert.equal(copy.parts.length, roles + 1, scope.role);
  }
  await refused(dataCopy({ ...who.student, institution: f.otherInstitution }), /No workspace/);
  await refused(dataCopy({ ...who.student, role: "admin" }), /No workspace/);
});

test("the copy holds my rows, not a classmate's, no unpublished mark and no other person's name or email", async () => {
  const mine = who.student, theirs = who.outsider;
  for (const [scope, title] of [[mine, "MY-GOAL <b>one</b>"], [theirs, "CLASSMATE-GOAL"]] as const) await owner.query("INSERT INTO learning_goal (institution_id,student_id,title) VALUES ($1,$2,$3)", [f.institution, scope.account, title]);
  const { rows: [assignment] } = await owner.query<{ id: string }>(`INSERT INTO assignment (institution_id,offering_id,author_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,'Copy check','Work',now()+interval '3 days',20,now()) RETURNING id`, [f.institution, f.offering, who.faculty.account]);
  const { rows: [submission] } = await owner.query<{ id: string }>("INSERT INTO submission (institution_id,assignment_id,student_id,body,request_id,submitted_at) VALUES ($1,$2,$3,'MY-ANSWER',gen_random_uuid(),now()) RETURNING id", [f.institution, assignment.id, mine.account]);
  await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback) VALUES ($1,$2,1,7,'HIDDEN-FEEDBACK')", [f.institution, submission.id]);

  const page = copyPage(await dataCopy(mine), "Asha Sen");
  assert.ok(page.includes("MY-ANSWER"));
  assert.ok(page.includes("MY-GOAL &lt;b&gt;one&lt;/b&gt;"), "what I wrote is shown as text, never as page code");
  assert.ok(!page.includes("CLASSMATE-GOAL"));
  assert.ok(!page.includes("HIDDEN-FEEDBACK"));
  assert.doesNotMatch(page, /<script/i);
  for (const person of names.filter(person => person.id !== mine.account)) for (const word of [person.name, person.email]) if (word) assert.ok(!page.includes(word), `${word} is not in the copy`);
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE action='privacy.data_copied' AND actor_id=$1", [mine.account])).rowCount, 2, "each copy is recorded");
});

test("choices: only what is on is listed, each is listed once given, and one press takes it back", async () => {
  const scope = who.student, key = [f.institution, scope.account];
  // Other files save this student's settings on the same database: start as a student who never opened Settings.
  await owner.query("DELETE FROM account_preference WHERE institution_id=$1 AND account_id=$2", key);
  const listed = async () => (await openChoices(scope)).map(choice => choice.key).filter(name => ["discoverable", "profile", "invites", "alerts"].includes(name));
  assert.deepEqual(await listed(), ["discoverable"], "study groups show the name until the student says no, so the page says so");
  await takeBack(scope, "discoverable");
  assert.deepEqual(await listed(), [], "nothing else is listed until given");
  assert.equal((await preferences(scope)).discoverable, false, "study groups and Settings read the same answer");
  await owner.query("INSERT INTO account_preference (institution_id,account_id,discoverable) VALUES ($1,$2,true) ON CONFLICT (institution_id,account_id) DO UPDATE SET discoverable=true", key);
  await owner.query("INSERT INTO student_profile (institution_id,student_id,visibility) VALUES ($1,$2,'teachers') ON CONFLICT (institution_id,student_id) DO UPDATE SET visibility='teachers'", key);
  await owner.query("INSERT INTO research_team_opt_in (institution_id,student_id) VALUES ($1,$2)", key);
  const open = (await openChoices(scope)).map(choice => choice.key);
  for (const choice of ["discoverable", "profile", "invites"]) {
    assert.ok(open.includes(choice), choice);
    await takeBack(scope, choice);
    assert.ok(!(await openChoices(scope)).some(item => item.key === choice), `${choice} is gone`);
  }
  await refused(takeBack(scope, "discoverable"), /already took this back/);
  await refused(takeBack(scope, "everything"));
  assert.equal((await owner.query("SELECT 1 FROM student_profile WHERE institution_id=$1 AND student_id=$2 AND visibility='private'", key)).rowCount, 1);
});

test("asking for deletion makes one record, deletes nothing, and only the office answers it, never their own", async () => {
  const before = await owner.query("SELECT count(*)::int AS n FROM roster");
  await refused(askDeletion(who.student, { what: "part" }), /Say which records/);
  const id = await askDeletion(who.student, { what: "everything" });
  await refused(askDeletion(who.student, { what: "everything" }), /already have a request/);
  assert.deepEqual((await myDeletionRequests(who.outsider)).length, 0);
  await refused(withdrawDeletion(who.outsider, id), /already closed/);
  await withdrawDeletion(who.student, id);
  const next = await askDeletion(who.student, { what: "part", details: "My study notes" });
  for (const other of [who.student, who.faculty, who.hod, who.principal]) {
    await refused(answerDeletion(other, { request: next, decision: "agreed", answer: "Yes" }));
    assert.equal(await deletionRequests(other), null);
  }
  await refused(answerDeletion({ ...who.student, role: "admin" }, { request: next, decision: "agreed", answer: "Yes" }));
  assert.deepEqual(await deletionRequests({ ...who.student, role: "admin" }), []);
  const waiting = (await deletionRequests(who.admin))!;
  assert.equal(waiting[0].id, next);
  await answerDeletion(who.admin, { request: next, decision: "partly", answer: "Notes yes, marks stay." });
  await refused(answerDeletion(who.admin, { request: next, decision: "agreed", answer: "Yes" }), /closed/);
  const [answered] = await myDeletionRequests(who.student);
  assert.equal(answered.state, "partly"); assert.equal(answered.answer, "Notes yes, marks stay.");
  const own = await askDeletion(who.admin, { what: "everything" });
  await refused(answerDeletion(who.admin, { request: own, decision: "agreed", answer: "Yes" }), /your own/);
  assert.deepEqual((await owner.query("SELECT count(*)::int AS n FROM roster")).rows, before.rows, "nothing was deleted");
  const { rows: trail } = await owner.query<Record<string, unknown>>("SELECT * FROM audit_event WHERE action LIKE 'privacy.deletion%' ORDER BY id");
  assert.deepEqual(trail.map(event => event.action), ["privacy.deletion_asked", "privacy.deletion_withdrawn", "privacy.deletion_asked", "privacy.deletion_partly", "privacy.deletion_asked"]);
  assert.doesNotMatch(JSON.stringify(trail), /study notes|marks stay/, "the record holds no text anyone wrote");
});

test("who to contact: empty until the office sets it, and per college", async () => {
  assert.equal(await privacyContact(who.student), null);
  await refused(setPrivacyContact(who.principal, { name: "Someone", reach: "Room 9" }));
  await setPrivacyContact(who.admin, { name: "College office", reach: "Room 2" });
  assert.deepEqual(await privacyContact(who.student), { name: "College office", reach: "Room 2" });
  assert.equal(await privacyContact({ institution: f.otherInstitution }), null);
});

test("what is kept is said in plain words: no dashes, no exclamation marks, every line has a reason and a time", () => {
  for (const line of keptRecords) for (const words of [line.what, line.why, line.long]) { assert.ok(words.length > 5); assert.doesNotMatch(words, /[–—!]/); }
});
