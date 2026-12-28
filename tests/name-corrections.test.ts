// covers: AD-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { decideNameCorrection, findStudents, pendingNameCorrections, requestNameCorrection, studentRecord, studentRecords } from "../lib/student-records";
import { certificates, draftCertificate, issueCertificate, printableCertificate, verifyCertificate } from "../lib/certificates";
import { checkCredential } from "../lib/credential-verification";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const learner = randomUUID(), clerk = randomUUID();
const word = tag.replace(/[0-9]/g, c => "abcdefghij"[Number(c)]);
const signInName = `Kavya Rao ${word}`;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const audited = async (entity: string, action: string) =>
  Number((await owner.query("SELECT count(*) FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action=$3", [i, entity, action])).rows[0].count);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  for (const [id, name] of [[learner, signInName], [clerk, `Second office clerk ${tag}`]])
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, name, `${id}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student'),($1,$3,'admin')", [i, learner, clerk]);
  // The same sign-in account also belongs to another college, which must keep seeing the sign-in name.
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [fixtures.otherInstitution, learner]);
});
after(async () => {
  await owner.query("DELETE FROM certificate WHERE student_id=$1", [learner]);
  await owner.query("DELETE FROM roster WHERE account_id=$1", [learner]);
  await owner.query("DELETE FROM record_name WHERE account_id=$1", [learner]);
  await owner.query("DELETE FROM name_correction WHERE account_id=$1", [learner]);
  await owner.query("DELETE FROM audit_event WHERE subject_id=$1 OR actor_id=$2", [learner, clerk]);
  await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [[learner, clerk]]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [[learner, clerk]]);
  await Promise.all([db.end(), owner.end()]);
});

test("one office member asks to correct a name with a reason; a second office member or the principal decides; the record shows the corrected name", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, second: Scope = { institution: i, account: clerk, role: "admin" };
  const student: Scope = { institution: i, account: learner, role: "student" };
  const corrected = `Kavya Raghavendra Rao ${word}`;

  // Who may ask, and what is accepted.
  for (const denied of [as.get("faculty")!, as.get("hod")!, principal, student])
    await rejects(() => requestNameCorrection(denied, { account: learner, name: corrected, reason: "Admission letter" }), /unavailable|out of date|can do this/);
  await rejects(() => requestNameCorrection({ ...admin, institution: fixtures.otherInstitution }, { account: learner, name: corrected, reason: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => requestNameCorrection(admin, { account: as.get("faculty")!.account, name: corrected, reason: "x" }), /student is unavailable/);
  for (const bad of ["K", "12345", "Kavya <b>", "x".repeat(121)]) await rejects(() => requestNameCorrection(admin, { account: learner, name: bad, reason: "x" }));
  await rejects(() => requestNameCorrection(admin, { account: learner, name: corrected, reason: "  " }));
  await rejects(() => requestNameCorrection(admin, { account: learner, name: signInName, reason: "Same" }), /already the name/);

  // A first request is rejected by the second office member.
  const first = await requestNameCorrection(admin, { account: learner, name: "Kavya  Rao", reason: "Typed at sign-up" });
  assert.equal(await audited(first, "student_record.name_requested"), 1);
  await rejects(() => requestNameCorrection(admin, { account: learner, name: corrected, reason: "Another" }), /already waiting/);
  const waiting = await pendingNameCorrections(second);
  const pending = waiting.find(n => n.id === first)!;
  assert.equal(pending.new_name, "Kavya Rao", "spaces are tidied");
  assert.equal(pending.old_name, signInName);
  assert.equal(pending.mine, false);
  assert.equal((await pendingNameCorrections(admin)).find(n => n.id === first)!.mine, true);
  assert.deepEqual(await pendingNameCorrections(as.get("faculty")!), []);
  assert.deepEqual(await pendingNameCorrections(student), []);
  await rejects(() => decideNameCorrection(admin, { correction: first, decision: "approve", reason: "Mine" }), /Another office member or the principal/);
  for (const denied of [as.get("faculty")!, as.get("hod")!, student])
    await rejects(() => decideNameCorrection(denied, { correction: first, decision: "approve", reason: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => decideNameCorrection({ ...principal, institution: fixtures.otherInstitution }, { correction: first, decision: "approve", reason: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => decideNameCorrection(second, { correction: first, decision: "approve", reason: "" }));
  await decideNameCorrection(second, { correction: first, decision: "reject", reason: "No document attached" });
  assert.equal(await audited(first, "student_record.name_rejected"), 1);
  await rejects(() => decideNameCorrection(principal, { correction: first, decision: "approve", reason: "Late" }), /already been decided/);
  assert.equal((await studentRecord(admin, learner))!.name, signInName, "a rejected correction changes nothing");

  // A second request is approved by the principal.
  const second2 = await requestNameCorrection(second, { account: learner, name: corrected, reason: "Spelling on the admission letter" });
  await decideNameCorrection(principal, { correction: second2, decision: "approve", reason: "Admission letter checked" });
  assert.equal(await audited(second2, "student_record.name_approved"), 1);
  const record = (await studentRecord(admin, learner))!;
  assert.equal(record.name, corrected);
  assert.equal(record.account_name, signInName, "the shared sign-in account keeps its own name");
  assert.deepEqual(record.names.map(n => [n.state, n.new_name, n.decided_by]),
    [["approved", corrected, personas.principal[0]], ["rejected", "Kavya Rao", `Second office clerk ${tag}`]]);
  assert.equal((await owner.query('SELECT name FROM "user" WHERE id=$1', [learner])).rows[0].name, signInName);
  assert.ok((await findStudents(admin, corrected.split(" ")[1])).some(s => s.account_id === learner && s.name === corrected), "search finds the corrected name");
  assert.ok((await findStudents(admin, signInName)).some(s => s.account_id === learner), "search still finds the sign-in name");
  assert.equal((await studentRecords(admin, [learner]))[0].name, corrected);
  assert.equal((await studentRecord(student, learner))!.name, corrected, "the student sees the corrected name on their own record");
  assert.equal(await studentRecord(as.get("outsider")!, learner), null, "another student cannot read it");
  const elsewhere = (await owner.query("SELECT count(*) FROM record_name WHERE institution_id=$1 AND account_id=$2", [fixtures.otherInstitution, learner])).rows[0].count;
  assert.equal(Number(elsewhere), 0, "the other college's record is untouched");
  assert.equal((await pendingNameCorrections(principal)).some(n => n.account_id === learner), false);

  // An office member who has left can no longer decide.
  const third = await requestNameCorrection(admin, { account: learner, name: "Kavya R Rao", reason: "Initial added" });
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [i, clerk]);
  await rejects(() => decideNameCorrection(second, { correction: third, decision: "approve", reason: "Gone" }), /unavailable|out of date|can do this/);
  await decideNameCorrection(principal, { correction: third, decision: "reject", reason: "Keep the admission letter name" });
  assert.equal((await studentRecord(admin, learner))!.name, corrected);
});

test("a certificate says one name everywhere, the one on the paper, whatever is corrected before or after it is issued", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!;
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, fixtures.offering, learner]);
  const correct = async (name: string) => decideNameCorrection(principal, { correction: await requestNameCorrection(admin, { account: learner, name, reason: "Fictional" }), decision: "approve", reason: "Checked" });
  const initials = (name: string) => name.split(" ").map(w => `${w[0]}.`).join(" ");
  const same = async (certificate: string, code: string, name: string, not: string) => {
    const paper = (await printableCertificate(admin, certificate))!;
    assert.ok(paper.body.includes(`This is to certify that ${name} is a current student`));
    assert.equal(paper.student, name, "Issued to is the name in the text");
    assert.equal((await certificates(admin)).find(c => c.id === certificate)!.student, name);
    assert.equal((await verifyCertificate(code))!.holder, initials(name), "public verification matches the paper");
    const holder = async (typed: string) => (await checkCredential(admin, { code, holder: typed, issuer: paper.institution })).checks.find(c => c.label === "Holder")!.result;
    assert.deepEqual([await holder(name), await holder(not)], ["pass", "fail"], "the office's check accepts the printed name and no other");
  };
  const [one, two] = [`Kavya Meera Rao ${word}`, `Kavitha Rao ${word}`];
  await correct(one);
  // The correction to `two` is approved while the certificate waits as a draft, and its date is moved to before the draft was saved, as
  // when the approval lands while the text is being prepared.
  const certificate = await draftCertificate(admin, { student: learner, kind: "bonafide" });
  await correct(two);
  await owner.query("UPDATE certificate SET drafted_at=now() WHERE id=$1", [certificate]);
  await same(certificate, await issueCertificate(admin, certificate), one, two);
  const next = await draftCertificate(admin, { student: learner, kind: "bonafide" }), code = await issueCertificate(admin, next);
  await same(next, code, two, one);
  // The account's own name and a later correction leave issued papers as they are.
  await owner.query('UPDATE "user" SET name=$2 WHERE id=$1', [learner, "Somebody Else"]);
  await correct(one);
  await same(next, code, two, one);
});
