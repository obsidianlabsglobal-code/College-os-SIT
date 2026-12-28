// covers: CR-025
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { certificates, draftCertificate, issueCertificate, revokeCertificate } from "../lib/certificates";
import { checkCredential, credentialChecks, myCredentialStatus, recordCredentialCheck, type ProvenanceCheck } from "../lib/credential-verification";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution;
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = i): Scope => ({ institution, account: id.get(alias)!, role });
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) => assert.rejects(async () => run(),
  (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const code = () => randomBytes(6).toString("hex").toUpperCase();
const result = (checks: ProvenanceCheck[], label: string) => checks.find(c => c.label === label)?.result;
const made: string[] = [];
const codes: string[] = [];
let institutionName = "", otherName = "";

before(async () => {
  for (const alias of ["student", "outsider", "faculty", "admin", "principal", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  institutionName = (await owner.query<{ name: string }>("SELECT name FROM institution WHERE id=$1", [i])).rows[0].name;
  otherName = (await owner.query<{ name: string }>("SELECT name FROM institution WHERE id=$1", [fixtures.otherInstitution])).rows[0].name;
});
after(async () => {
  await owner.query("DELETE FROM credential_check WHERE code=ANY($1::text[])", [codes]);
  await owner.query("DELETE FROM certificate_fingerprint WHERE certificate_id=ANY($1::uuid[])", [made]);
  await owner.query("DELETE FROM audit_event WHERE entity_id=ANY($1::uuid[])", [made]);
  await owner.query("DELETE FROM certificate WHERE id=ANY($1::uuid[])", [made]);
  await Promise.all([db.end(), owner.end()]);
});

async function issued() {
  const admin = as("admin", "admin");
  const certificate = await draftCertificate(admin, { student: id.get("student")!, kind: "bonafide" });
  made.push(certificate);
  const verification = await issueCertificate(admin, certificate);
  codes.push(verification);
  const [row] = (await certificates(admin)).filter(c => c.id === certificate);
  const { rows: [today] } = await owner.query<{ day: string }>("SELECT to_char(issued_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS day FROM certificate k JOIN institution i ON i.id=k.institution_id WHERE k.id=$1", [certificate]);
  return { certificate, code: verification, body: row.body, day: today.day };
}

test("the office checks a genuine certificate: every provenance check matches and the outcome is recorded with them", async () => {
  const admin = as("admin", "admin"), asha = as("student", "student");
  const { certificate, code: c, body, day } = await issued();
  const { rows: [print] } = await owner.query<{ recorded: string }>("SELECT recorded FROM certificate_fingerprint WHERE certificate_id=$1", [certificate]);
  assert.equal(print.recorded, "at_issue", "the fingerprint is taken by the database when the office issues it");

  const presented = { code: c.toLowerCase(), holder: "asha  sen", issuer: institutionName.toUpperCase(), kind: "bonafide", issuedOn: day,
    text: body.replace(/\n/g, "\r\n  "), requestedBy: "Fictional employer screening desk" };
  const check = await checkCredential(admin, presented);
  assert.equal(check.found, "here");
  assert.equal(check.failed, 0);
  assert.deepEqual(check.checks.map(x => [x.label, x.result]), [["Code on record", "pass"], ["Status", "pass"], ["Issuing college", "pass"], ["Certificate type", "pass"],
    ["Issue date", "pass"], ["Holder", "pass"], ["Issued by an office holder", "pass"], ["Record of issue", "pass"], ["Evidence", "pass"],
    ["Text unchanged since issue", "pass"], ["Presented text", "pass"]]);
  assert.ok(check.checks.every(x => !/[a-z]+_[a-z]+|[0-9a-f]{8}-[0-9a-f]{4}/.test(x.detail)), "details are plain words without record identifiers");

  await rejects(() => recordCredentialCheck(admin, { ...presented, outcome: "authentic", note: "" }));
  const recorded = await recordCredentialCheck(admin, { ...presented, outcome: "authentic", note: "Matched the issue record." });
  const [row] = (await credentialChecks(admin)).filter(x => x.id === recorded);
  assert.deepEqual([row.outcome, row.failed, row.here, row.requested_by, row.checked_by, row.checks.length], ["authentic", 0, true, "Fictional employer screening desk", "Mira Bose", 11]);
  const { rows: [stored] } = await owner.query<{ presented_text_sha256: string; certificate_id: string }>("SELECT presented_text_sha256,certificate_id FROM credential_check WHERE id=$1", [recorded]);
  assert.match(stored.presented_text_sha256, /^[0-9a-f]{64}$/, "only a fingerprint of the presented text is kept");
  assert.equal(stored.certificate_id, certificate);

  // The student sees the check on their own certificate; another student does not.
  const mine = (await myCredentialStatus(asha)).get(certificate)!;
  assert.deepEqual([mine.integrity, mine.checks, mine.latest?.outcome], ["unchanged", 1, "authentic"]);
  assert.equal((await myCredentialStatus(as("outsider", "student"))).has(certificate), false);
  assert.equal((await myCredentialStatus(as("tenant", "student", fixtures.otherInstitution))).has(certificate), false);
  assert.equal((await myCredentialStatus(admin)).size, 0);

  const { rows: events } = await owner.query<{ action: string; subject_id: string }>("SELECT action,subject_id FROM audit_event WHERE entity_id=$1", [recorded]);
  assert.deepEqual(events.map(e => [e.action, e.subject_id]), [["credential.checked", id.get("student")]]);
});

test("mismatches, tampering, revocation and unknown codes are flagged and cannot be recorded as authentic", async () => {
  const admin = as("admin", "admin");
  const { certificate, code: c, body } = await issued();
  const base = { code: c, holder: "Asha Sen", issuer: institutionName };

  const wrongIssuer = await checkCredential(admin, { ...base, issuer: "Fictional Unaccredited Institute" });
  assert.equal(result(wrongIssuer.checks, "Issuing college"), "fail");
  assert.match(wrongIssuer.checks.find(x => x.label === "Issuing college")!.detail, /Fictional Unaccredited Institute/);
  await rejects(() => recordCredentialCheck(admin, { ...base, issuer: "Fictional Unaccredited Institute", outcome: "authentic", note: "x" }), /cannot be recorded as authentic/);
  assert.ok(await recordCredentialCheck(admin, { ...base, issuer: "Fictional Unaccredited Institute", outcome: "not_authentic", note: "Issuer name altered on the copy." }));

  const edited = await checkCredential(admin, { ...base, holder: "Asha Senapati", kind: "results", text: body.replace("current student", "distinguished student") });
  assert.deepEqual(["Holder", "Certificate type", "Presented text"].map(label => result(edited.checks, label)), ["fail", "fail", "fail"]);
  assert.equal(edited.failed, 3);
  await rejects(() => checkCredential(admin, { ...base, issuedOn: "2026-02-30" }));

  // The stored text is changed outside the application: the fingerprint no longer matches.
  await owner.query("UPDATE certificate SET body=body||' (amended)' WHERE id=$1", [certificate]);
  const tampered = await checkCredential(admin, base);
  assert.equal(result(tampered.checks, "Text unchanged since issue"), "fail");
  assert.equal((await myCredentialStatus(as("student", "student"))).get(certificate)?.integrity, "changed");

  await revokeCertificate(admin, { certificate, reason: "Issued in error" });
  const revoked = await checkCredential(admin, base);
  assert.equal(result(revoked.checks, "Status"), "fail");
  assert.match(revoked.checks.find(x => x.label === "Status")!.detail, /^Revoked on /);

  const unknown = code();
  codes.push(unknown);
  const none = await checkCredential(admin, { ...base, code: unknown });
  assert.deepEqual([none.found, none.failed, none.checks[0].result], ["none", 1, "fail"]);
  await rejects(() => recordCredentialCheck(admin, { ...base, code: unknown, outcome: "authentic", note: "x" }), /flagged/);
  const followUp = await recordCredentialCheck(admin, { ...base, code: unknown, outcome: "needs_follow_up", note: "Asked the holder for the original." });
  assert.equal((await credentialChecks(admin))[0].failed > 0, true, "flagged checks are listed first");
  assert.ok((await credentialChecks(admin)).some(x => x.id === followUp && !x.here));
});

test("a certificate recorded without an office issuer or an issue record is flagged", async () => {
  const forged = code();
  codes.push(forged);
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO certificate (institution_id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
    VALUES ($1,$2,'bonafide','Fictional text','[]','issued',$3,$3,now(),$4) RETURNING id`, [i, id.get("student"), id.get("faculty"), forged]);
  made.push(row.id);
  const check = await checkCredential(as("admin", "admin"), { code: forged, holder: "Asha Sen", issuer: institutionName });
  assert.deepEqual(["Issued by an office holder", "Record of issue", "Evidence", "Text unchanged since issue"].map(label => result(check.checks, label)), ["fail", "fail", "warn", "pass"]);
});

test("another college's certificate is compared only on its public details", async () => {
  const theirs = code();
  codes.push(theirs);
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO certificate (institution_id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
    VALUES ($1,$2,'attendance','Fictional attendance','["x"]','issued',$2,$2,now(),$3) RETURNING id`, [fixtures.otherInstitution, id.get("tenant"), theirs]);
  made.push(row.id);
  const holder = (await owner.query<{ name: string }>('SELECT name FROM "user" WHERE id=$1', [id.get("tenant")])).rows[0].name;
  const admin = as("admin", "admin");
  const check = await checkCredential(admin, { code: theirs, holder, issuer: otherName, kind: "attendance" });
  assert.equal(check.found, "other");
  assert.deepEqual(check.checks.map(x => [x.label, x.result]), [["Code on record", "pass"], ["Status", "pass"], ["Issuing college", "pass"], ["Certificate type", "pass"],
    ["Holder", "pass"], ["Issue record and evidence", "not_checked"]]);
  assert.ok(check.checks.every(x => !x.detail.includes("Fictional attendance")), "another college's certificate text is never read out");
  const recorded = await recordCredentialCheck(admin, { code: theirs, holder, issuer: otherName, outcome: "authentic", note: "Public details match; asked their office." });
  const { rows: [stored] } = await owner.query<{ certificate_id: string | null; issuer_institution_id: string; institution_id: string }>(
    "SELECT certificate_id,issuer_institution_id,institution_id FROM credential_check WHERE id=$1", [recorded]);
  assert.deepEqual([stored.certificate_id, stored.issuer_institution_id, stored.institution_id], [null, fixtures.otherInstitution, i], "the record stays in the checking college");
  assert.equal((await myCredentialStatus(as("tenant", "student", fixtures.otherInstitution))).get(row.id)?.checks, 0, "a check by another college is not attached to their record");
});

test("only a current office post can check or record, and input is validated", async () => {
  const { code: c } = await issued();
  const base = { code: c, holder: "Asha Sen", issuer: institutionName };
  for (const who of [as("student", "student"), as("faculty", "faculty"), as("principal", "principal"), as("admin", "admin", fixtures.otherInstitution), as("faculty", "admin")]) {
    await rejects(() => checkCredential(who, base), /unavailable|out of date|can do this/);
    await rejects(() => recordCredentialCheck(who, { ...base, outcome: "needs_follow_up", note: "x" }), /unavailable|out of date|can do this/);
    assert.deepEqual(await credentialChecks(who.role === "admin" ? who : as("student", "student")), []);
  }
  await rejects(() => checkCredential(as("admin", "admin"), { ...base, code: "NOT-A-CODE" }), /twelve-character/);
  await rejects(() => checkCredential(as("admin", "admin"), { ...base, holder: "" }));
  await rejects(() => recordCredentialCheck(as("admin", "admin"), { ...base, outcome: "approved", note: "x" }));
  await rejects(() => checkCredential(as("admin", "admin"), { ...base, extra: "field" }));
});
