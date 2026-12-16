// covers: AD-011, AD-012, OP-012 — a student's enrollment-letter request becomes an issued, printable certificate
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { advanceRequest, createRequest, requests } from "../lib/connected";
import { certificates, draftCertificateFromRequest, issueCertificate, printableCertificate, revokeCertificate, verifyCertificate } from "../lib/certificates";
import { notifications, runJobs } from "../lib/automation";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const made: string[] = [];
const rules = ["request-resolved-notify", "request-declined-notify"];
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const ask = async (category: "enrollment_letter" | "library" = "enrollment_letter") => {
  const id = await createRequest(as.get("student")!, `Fictional bonafide letter for a bus pass ${tag}`, category);
  made.push(id);
  return id;
};
const request = async (id: string) => (await owner.query<{ status: string; outcome: string | null }>("SELECT status,outcome FROM service_request WHERE id=$1", [id])).rows[0];
// Run every due job: the shared database can hold more due jobs than one worker pass claims.
const drain = async () => { for (let n = 0; n < 50 && Object.values(await runJobs({ worker: "test" })).some(Boolean); n++); };
const inbox = async (alias: string, entity: string) => (await notifications(as.get(alias)!)).filter(n => n.entity_id === entity);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query("DELETE FROM automation_setting WHERE rule_key=ANY($1)", [rules]);
});
after(async () => {
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [i, made]);
  await owner.query("DELETE FROM certificate WHERE institution_id=$1 AND request_id=ANY($2)", [i, made]);
  await owner.query("DELETE FROM service_request WHERE institution_id=$1 AND id=ANY($2)", [i, made]);
  await Promise.all([db.end(), owner.end()]);
});

test("a student's letter request becomes an issued certificate that resolves the request and tells the student", async () => {
  const admin = as.get("admin")!, student = as.get("student")!;
  const id = await ask();

  // Only the office staff who handle the request, in its own college, may prepare it; only letter requests become certificates.
  await rejects(() => draftCertificateFromRequest(student, id));
  await rejects(() => draftCertificateFromRequest(as.get("principal")!, id));
  await rejects(() => draftCertificateFromRequest({ ...admin, institution: fixtures.otherInstitution }, id));
  const library = await ask("library");
  await rejects(() => draftCertificateFromRequest(admin, library), /enrollment-letter request/);
  const elsewhere = await ask();
  await owner.query("UPDATE service_request SET assigned_to=$2,assigned_at=now() WHERE id=$1", [elsewhere, as.get("principal")!.account]);
  await rejects(() => draftCertificateFromRequest(admin, elsewhere), /that you handle/);

  // Prepared for the student who asked, from current records, carrying the request; preparing starts the review.
  const certificate = await draftCertificateFromRequest(admin, id);
  const draft = (await certificates(admin)).find(c => c.id === certificate)!;
  assert.equal(draft.request_id, id);
  assert.equal(draft.kind, "bonafide");
  assert.match(draft.body, /This is to certify that Asha Sen is a current student enrolled in:/);
  assert.equal((await request(id)).status, "in_progress");
  await rejects(() => draftCertificateFromRequest(admin, id), /already been prepared/);
  assert.equal(await printableCertificate(student, certificate), null, "a draft is not shown to the student");
  assert.equal((await requests(student)).find(r => r.id === id)?.certificate_id, null);

  // Issuing resolves the request in the same transaction, through the request's own steps; a second issue is refused.
  const code = await issueCertificate(admin, certificate);
  const closed = await request(id);
  assert.equal(closed.status, "resolved");
  assert.match(closed.outcome!, new RegExp(`certificate is ready.*${code}`));
  await rejects(() => issueCertificate(admin, certificate), /not a draft/);
  await rejects(() => draftCertificateFromRequest(admin, id), /open enrollment-letter request/);
  const steps = (await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, id])).rows.map(r => r.action);
  assert.deepEqual(steps, ["service_request.submitted", "service_request.in_progress", "service_request.resolved"]);
  assert.equal((await verifyCertificate(code))?.state, "issued");

  // The student is told in the app, once, even when the job runs again.
  await drain();
  assert.deepEqual((await inbox("student", id)).map(n => [n.kind, n.title]), [["request", "Your enrollment letter request has been resolved"]]);
  await owner.query("UPDATE job SET status='queued',run_after=now() WHERE rule_key='request-resolved-notify' AND event_id IN (SELECT id FROM audit_event WHERE entity_id=$1)", [id]);
  await drain();
  assert.equal((await inbox("student", id)).length, 1, "a retried job does not tell the student twice");
  assert.equal((await inbox("outsider", id)).length, 0);

  // The student (and the office) can open the full printable copy; nobody else can.
  assert.equal((await requests(student)).find(r => r.id === id)?.certificate_id, certificate);
  const copy = await printableCertificate(student, certificate);
  assert.deepEqual([copy?.state, copy?.verification_code, copy?.student, copy?.body], ["issued", code, "Asha Sen", draft.body]);
  assert.ok(copy?.institution && copy.issued_on);
  assert.equal((await printableCertificate(admin, certificate))?.verification_code, code);
  assert.equal(await printableCertificate(as.get("outsider")!, certificate), null, "another student cannot open it");
  assert.equal(await printableCertificate(as.get("faculty")!, certificate), null);
  assert.equal(await printableCertificate(as.get("tenant")!, certificate), null, "another college cannot open it");
  assert.equal(await printableCertificate({ ...as.get("tenant")!, institution: i }, certificate), null);
  assert.equal(await printableCertificate({ ...admin, institution: fixtures.otherInstitution }, certificate), null);
  assert.equal(await printableCertificate(student, "not-a-uuid"), null);

  // The database itself refuses a second certificate for the request, and a certificate for another student's request.
  const insert = (who: string, to: string) => owner.query(`INSERT INTO certificate (institution_id,student_id,kind,body,sources,drafted_by,request_id)
    VALUES ($1,$2,'bonafide','x','[]',$3,$4)`, [i, who, admin.account, to]);
  await assert.rejects(insert(student.account, id), { code: "23505" });
  await assert.rejects(insert(as.get("outsider")!.account, elsewhere), { code: "23503" });

  // Revoking withdraws the certificate but does not reopen the request.
  await revokeCertificate(admin, { certificate, reason: "Fictional correction" });
  assert.equal((await request(id)).status, "resolved");
  assert.equal((await printableCertificate(student, certificate))?.state, "revoked");
});

test("a request closed another way cannot be issued, and a declined request also tells the student", async () => {
  const admin = as.get("admin")!;
  const id = await ask();
  const certificate = await draftCertificateFromRequest(admin, id);
  await advanceRequest(admin, id, "declined", "Fictional: please collect it in person");
  await rejects(() => issueCertificate(admin, certificate), /already changed/);
  assert.equal((await certificates(admin)).find(c => c.id === certificate)?.state, "draft", "the certificate stays a draft when the request cannot be resolved");
  assert.equal((await request(id)).status, "declined");
  await drain();
  assert.deepEqual((await inbox("student", id)).map(n => n.title), ["Your enrollment letter request has been declined"]);

  const plain = await ask("library");
  await advanceRequest(admin, plain, "in_progress");
  await advanceRequest(admin, plain, "resolved", "Fictional: renewed at the counter");
  await drain();
  assert.deepEqual((await inbox("student", plain)).map(n => n.title), ["Your library request has been resolved"]);
});
