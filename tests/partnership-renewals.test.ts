// covers: LE-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { notifications, runJobs } from "../lib/automation";
import { parseUpload } from "../lib/files";
import { agreementDocument, agreements, assignResponsibility, decideAgreement, recordAgreement, setRenewalReminder, uploadAgreementDocument } from "../lib/partnerships";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% Fictional agreement: ${text}\n%%EOF\n`);
const mine = "SELECT id FROM partnership_agreement WHERE institution_id=$1 AND partner LIKE 'Test renewal partner %'";
const cleanup = async () => {
  await owner.query(`DELETE FROM notification WHERE institution_id=$1 AND entity_id IN (${mine})`, [i]);
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${mine}) OR entity_id IN (SELECT id FROM partnership_responsibility WHERE agreement_id IN (${mine})))`, [i]);
  await owner.query(`DELETE FROM partnership_document WHERE institution_id=$1 AND agreement_id IN (${mine})`, [i]);
  await owner.query(`DELETE FROM partnership_responsibility WHERE institution_id=$1 AND agreement_id IN (${mine})`, [i]);
  await owner.query("DELETE FROM partnership_agreement WHERE institution_id=$1 AND partner LIKE 'Test renewal partner %'", [i]);
};
const job = async (agreement: string) => (await owner.query<{ status: string; run_after: Date; outcome: { reason?: string; notified?: number } | null }>(
  `SELECT j.status,j.run_after,j.outcome FROM job j JOIN audit_event e ON (e.institution_id,e.id)=(j.institution_id,j.event_id)
   WHERE j.institution_id=$1 AND e.entity_id=$2 AND j.rule_key='partnership-renewal-remind'`, [i, agreement])).rows;
/** Run the worker until the agreement's reminder job has left the queue for now (finished, or deferred to a later time). */
const work = async (agreement: string) => {
  for (let n = 0; n < 60; n++) {
    const [row] = await job(agreement);
    if (!row || (row.status !== "running" && !(row.status === "queued" && row.run_after <= new Date()))) return row;
    await runJobs({ worker: "renewal-test" });
  }
  return (await job(agreement))[0];
};
const alerts = async (agreement: string) => (await owner.query<{ recipient_id: string; title: string }>(
  "SELECT recipient_id,title FROM notification WHERE institution_id=$1 AND entity_id=$2 AND kind='partnership' ORDER BY recipient_id", [i, agreement])).rows;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await cleanup();
});
after(async () => { await cleanup(); await owner.end(); await db.end(); });

test("the office uploads the agreement as a private PDF that only readers of the agreement can download", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!, faculty = as.get("faculty")!, student = as.get("student")!;
  const id = await recordAgreement(admin, { partner: "Test renewal partner docs", purpose: "Joint lab", department: fixtures.otherDepartment, starts: day(0), ends: day(300) });
  const upload = (text: string) => ({ filename: "agreement.pdf", mime: "application/pdf", bytes: pdf(text) });

  // Only real PDFs are accepted, only from the office, only into this college's agreements.
  const file = await parseUpload(new File([pdf("signed")], "signed agreement.pdf", { type: "application/pdf" }));
  assert.equal(file?.mime, "application/pdf");
  await assert.rejects(parseUpload(new File(["%PDF-1.4 not really"], "fake.pdf", { type: "application/pdf" })), /valid PDF/);
  await rejects(() => uploadAgreementDocument(admin, { agreement: id }, { filename: "notes.txt", mime: "text/plain", bytes: Buffer.from("notes") }), /PDF/);
  await rejects(() => uploadAgreementDocument(admin, { agreement: id }, null), /PDF/);
  for (const alias of ["principal", "hod", "faculty", "student"]) await rejects(() => uploadAgreementDocument(as.get(alias)!, { agreement: id }, upload("x")), /unavailable|out of date|can do this/);
  await rejects(() => uploadAgreementDocument({ ...admin, institution: fixtures.otherInstitution }, { agreement: id }, upload("x")), /unavailable|out of date|can do this/);

  assert.equal(await uploadAgreementDocument(admin, { agreement: id, note: "Draft for signature" }, file), 1);
  assert.equal(await uploadAgreementDocument(admin, { agreement: id }, upload("countersigned")), 2);
  assert.match((await agreementDocument(principal, id))!.bytes.toString(), /countersigned/);
  assert.match((await agreementDocument(admin, id, 1))!.bytes.toString(), /signed/);
  assert.equal((await agreementDocument(principal, id, 1))!.filename, "signed agreement.pdf");
  // While it waits for the principal, nobody else reads it; the HOD of another department never does.
  for (const scope of [hod, faculty, student, { ...principal, institution: fixtures.otherInstitution }]) assert.equal(await agreementDocument(scope, id), null);
  await decideAgreement(principal, { agreement: id, decision: "approve", reason: "Signed copy checked" });
  assert.equal(await agreementDocument(hod, id), null, "another department's agreement");
  assert.equal(await agreementDocument(faculty, id), null);
  await assignResponsibility(admin, { agreement: id, task: "Host the joint lab visit", owner: faculty.account, due: day(10) });
  assert.match((await agreementDocument(faculty, id))!.bytes.toString(), /countersigned/, "a responsible person reads the agreement");
  assert.equal(await agreementDocument(student, id), null);
  assert.equal(await agreementDocument(admin, id, 7), null);
  const listed = (await agreements(admin)).find(a => a.id === id)!;
  assert.deepEqual(listed.documents.map(d => [d.version, d.filename, d.note, d.uploaded_by]),
    [[2, "agreement.pdf", null, "Mira Bose"], [1, "signed agreement.pdf", "Draft for signature", "Mira Bose"]]);
  // A returned agreement takes no new document.
  const returned = await recordAgreement(admin, { partner: "Test renewal partner returned", purpose: "Guest lectures", starts: day(0), ends: day(100) });
  await decideAgreement(principal, { agreement: returned, decision: "return", reason: "Terms missing" });
  await rejects(() => uploadAgreementDocument(admin, { agreement: returned }, upload("x")), /returned agreement/);
  const { rows } = await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='partnership.document_uploaded' ORDER BY id", [i, id]);
  assert.deepEqual(rows.map(r => r.revision), [1, 2]);
});

test("an approved agreement reminds the office and the principal once, the configured number of days before it ends", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!;
  // Ends in 20 days with a 30-day notice period: due now.
  const soon = await recordAgreement(admin, { partner: "Test renewal partner soon", purpose: "Internships", starts: day(-300), ends: day(20), remind_days: 30 });
  assert.deepEqual(await job(soon), [], "nothing is queued before approval");
  await decideAgreement(principal, { agreement: soon, decision: "approve", reason: "Signed" });
  const done = await work(soon);
  assert.deepEqual([done.status, done.outcome?.notified], ["succeeded", 2]);
  const sent = await alerts(soon);
  assert.deepEqual(sent.map(a => a.recipient_id).sort(), [admin.account, principal.account].sort());
  assert.ok(sent.every(a => /^Agreement with Test renewal partner soon ends on \d{2} [A-Z][a-z]{2} \d{4}: decide on renewal$/.test(a.title)));
  assert.ok((await notifications(admin)).some(n => n.entity_id === soon && n.kind === "partnership"));
  assert.ok((await notifications(principal)).some(n => n.entity_id === soon));
  assert.ok(!(await notifications(hod)).some(n => n.entity_id === soon));
  assert.equal((await agreements(admin)).find(a => a.id === soon)?.renewal_due, true);
  // Running it again (a retry or a second worker) sends nothing more.
  await owner.query(`UPDATE job SET status='queued',run_after=clock_timestamp(),finished_at=NULL WHERE institution_id=$1 AND rule_key='partnership-renewal-remind'
    AND event_id IN (SELECT id FROM audit_event WHERE entity_id=$2)`, [i, soon]);
  assert.equal((await work(soon)).outcome?.notified, 0);
  assert.equal((await alerts(soon)).length, 2);

  // Ends in 200 days: the job waits until 30 days before, at 09:00 college time, and alerts nobody yet.
  const later = await recordAgreement(admin, { partner: "Test renewal partner later", purpose: "Research visits", starts: day(0), ends: day(200) });
  await decideAgreement(principal, { agreement: later, decision: "approve", reason: "Signed" });
  const waiting = await work(later);
  assert.equal(waiting.status, "queued");
  assert.equal(new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(waiting.run_after), `${day(170)} 09:00`);
  assert.deepEqual(await alerts(later), []);
  // The office lengthens the notice period: the waiting job is re-read at once and the reminder goes out now.
  for (const alias of ["principal", "hod", "faculty"]) await rejects(() => setRenewalReminder(as.get(alias)!, { agreement: later, days: 365 }), /unavailable|out of date|can do this/);
  await rejects(() => setRenewalReminder(admin, { agreement: later, days: 0 }), /between 1 and 365/);
  await setRenewalReminder(admin, { agreement: later, days: 365 });
  assert.equal((await work(later)).status, "succeeded");
  assert.equal((await alerts(later)).length, 2);

  // An agreement already past its end, approved late, is skipped rather than reminded.
  const ended = await recordAgreement(admin, { partner: "Test renewal partner ended", purpose: "Old exchange", starts: day(-400), ends: day(-2) });
  await decideAgreement(principal, { agreement: ended, decision: "approve", reason: "Recorded for history" });
  const skipped = await work(ended);
  assert.deepEqual([skipped.status, skipped.outcome?.reason], ["skipped", "ended"]);
  assert.deepEqual(await alerts(ended), []);
});

test("the worker reads agreement terms but never agreement documents", async () => {
  assert.ok(process.env.WORKER_DATABASE_URL, "Set WORKER_DATABASE_URL for the nexus_worker role.");
  const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
  try {
    await worker.query("SELECT ends_on,remind_days FROM partnership_agreement LIMIT 1");
    await assert.rejects(worker.query("SELECT bytes FROM partnership_document LIMIT 1"), (error: { code?: string }) => error.code === "42501");
    await assert.rejects(worker.query("UPDATE partnership_agreement SET remind_days=remind_days"), (error: { code?: string }) => error.code === "42501");
  } finally {
    await worker.end();
  }
});
