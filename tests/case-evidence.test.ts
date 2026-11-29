// covers: OP-007, OP-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { assignCase, caseEvidenceFile, cases, closeCase, confirmCase, openCase, reopenCase } from "../lib/cases";
import { parseEvidence, sniffEvidence, type Upload } from "../lib/files";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

// A real 1×1 PNG, a minimal JPEG frame and a minimal PDF, all fictional.
function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let crc = ~0;
  for (const byte of body) { crc ^= byte; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((~crc) >>> 0, body.length + 4);
  return out;
}
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])), chunk("IDAT", deflateSync(Buffer.from([0, 200, 80, 40]))), chunk("IEND", Buffer.alloc(0))]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0", "latin1"), Buffer.alloc(40, 7), Buffer.from([0xff, 0xd9])]);
const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1");
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const file = (bytes: Buffer, name: string, type: string) => new File([new Uint8Array(bytes)], name, { type });
const upload = (bytes: Buffer, filename: string, mime: string): Upload => ({ bytes, filename, mime });

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
});
after(async () => {
  const caseIds = (await owner.query("SELECT id FROM case_record WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, caseIds]);
  await owner.query("DELETE FROM case_evidence WHERE institution_id=$1 AND case_id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [i, caseIds]);
  await Promise.all([db.end(), owner.end()]);
});

test("evidence is recognised by its bytes; the name and stated type must agree, and nothing else is accepted", async () => {
  assert.equal(sniffEvidence(png), "image/png");
  assert.equal(sniffEvidence(jpeg), "image/jpeg");
  assert.equal(sniffEvidence(pdf), "application/pdf");
  assert.equal(sniffEvidence(svg), null);
  assert.equal((await parseEvidence(file(png, "leak.png", "image/png"), false))?.mime, "image/png");
  assert.equal((await parseEvidence(file(jpeg, "leak.JPG", "image/jpeg"), false))?.mime, "image/jpeg");
  assert.equal((await parseEvidence(file(jpeg, "leak.jpeg", ""), false))?.mime, "image/jpeg", "a missing stated type is decided by the bytes");
  assert.equal(await parseEvidence(file(Buffer.alloc(0), "", "application/octet-stream"), false), null, "an empty file field is no file");
  for (const [bytes, name, type] of [[svg, "leak.png", "image/png"], [svg, "leak.svg", "image/svg+xml"], [png, "leak.jpg", "image/jpeg"],
    [png, "leak.png", "image/svg+xml"], [Buffer.from("not an image"), "leak.png", "image/png"], [pdf, "report.pdf", "application/pdf"],
    [png.subarray(0, png.length - 4), "leak.png", "image/png"], [Buffer.concat([jpeg, Buffer.alloc(4 * 1024 * 1024)]), "big.jpg", "image/jpeg"]] as const) {
    await assert.rejects(parseEvidence(file(bytes, name, type), false), /JPEG or PNG photo/, `${name} as ${type}`);
  }
  assert.equal((await parseEvidence(file(pdf, "report.pdf", "application/pdf"), true))?.mime, "application/pdf", "PDF is allowed where the step allows it");
  await assert.rejects(parseEvidence(file(pdf, "report.png", "image/png"), true), /or a PDF/);
});

test("a reporter attaches photos to a repair; only people who can read the report can open them", async () => {
  const admin = as.get("admin")!, student = as.get("student")!;
  const id = await openCase(student, { kind: "facility", title: `Leaking tap ${tag}`, body: "Tap in the Block B washroom drips" },
    [upload(png, "tap.png", "image/png"), upload(jpeg, "floor.jpg", "image/jpeg")]);
  const own = (await cases(student, "facility")).find(c => c.id === id)!;
  assert.deepEqual(own.evidence.map(e => [e.stage, e.filename, e.mime]), [["report", "tap.png", "image/png"], ["report", "floor.jpg", "image/jpeg"]]);
  assert.deepEqual(own.history.map(h => h.action), ["case.opened", "case.evidence_report", "case.evidence_report"]);
  const photo = own.evidence[0].id;
  assert.ok((await caseEvidenceFile(student, photo))?.bytes.equals(png), "the reporter opens their own photo");
  assert.equal((await caseEvidenceFile(admin, photo))?.mime, "image/png", "the office opens it");
  for (const scope of [as.get("outsider")!, as.get("faculty")!, as.get("hod")!, as.get("principal")!, { ...as.get("tenant")!, role: "admin" as const }, { ...student, role: "faculty" as const }])
    assert.equal(await caseEvidenceFile(scope, photo), null, `${scope.role} cannot open it`);
  assert.equal(await caseEvidenceFile(student, "not-an-id"), null);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, student.account]);
  try {
    assert.equal(await caseEvidenceFile(student, photo), null, "a reporter who has left can no longer open it");
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, student.account]);
  }
  const audited = await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='case.evidence_report'", [i, id]);
  assert.equal(audited.rows[0].n, 2, "each photo is audited by its metadata only");

  await rejects(() => openCase(student, { kind: "grievance", title: `With photo ${tag}`, body: "x" }, [upload(png, "a.png", "image/png")]), /repair and safety/);
  await rejects(() => openCase(student, { kind: "facility", title: `Too many ${tag}`, body: "x" }, Array(4).fill(upload(png, "a.png", "image/png"))), /up to 3/);
  await rejects(() => openCase(student, { kind: "facility", title: `PDF photo ${tag}`, body: "x" }, [upload(pdf, "a.pdf", "application/pdf")]), /JPEG or PNG/);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM case_record WHERE institution_id=$1 AND title IN ($2,$3,$4)",
    [i, `With photo ${tag}`, `Too many ${tag}`, `PDF photo ${tag}`])).rows[0].n, 0, "a refused report saves nothing");
  await assert.rejects(owner.query("INSERT INTO case_evidence (institution_id,case_id,stage,filename,mime,bytes,uploaded_by) VALUES ($1,$2,'report','a.pdf','application/pdf','x',$3)",
    [i, id, student.account]), /case_evidence_check/);
  await assert.rejects(owner.query("INSERT INTO case_evidence (institution_id,case_id,stage,filename,mime,bytes,uploaded_by) VALUES ($1,$2,'report','a.svg','image/svg+xml','x',$3)",
    [i, id, student.account]), /case_evidence_mime_check/);
});

test("the owner records resolution evidence; the reporter sees it and confirms or reopens", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!;
  const id = await openCase(faculty, { kind: "facility", title: `Flickering tube light ${tag}`, body: "Room 204 tube light flickers" });
  await assignCase(admin, { case: id, assignee: admin.account });
  await rejects(() => closeCase(admin, { case: id, outcome: "declined", reason: "Not ours" }, upload(png, "x.png", "image/png")), /only when/);
  await closeCase(admin, { case: id, outcome: "resolved", reason: "Replaced the starter" }, upload(pdf, "work-order.pdf", "application/pdf"));
  const seen = (await cases(faculty, "facility")).find(c => c.id === id)!;
  assert.deepEqual(seen.evidence.map(e => [e.stage, e.filename]), [["resolution", "work-order.pdf"]]);
  assert.equal((await caseEvidenceFile(faculty, seen.evidence[0].id))?.mime, "application/pdf", "the reporter opens the evidence of the fix");
  assert.ok(seen.history.some(h => h.action === "case.evidence_resolution" && h.actor === "Mira Bose"));
  await reopenCase(faculty, { case: id, reason: "Still flickers in the evening" });
  await closeCase(admin, { case: id, outcome: "resolved", reason: "Replaced the tube" }, upload(jpeg, "new-tube.jpg", "image/jpeg"));
  const again = (await cases(faculty, "facility")).find(c => c.id === id)!;
  assert.deepEqual(again.evidence.map(e => e.filename), ["work-order.pdf", "new-tube.jpg"], "earlier evidence is kept");
  await confirmCase(faculty, id);
  assert.ok((await cases(faculty, "facility")).find(c => c.id === id)!.confirmed_at);
  // Grievances take no evidence from the owner.
  const grievance = await openCase(as.get("student")!, { kind: "grievance", title: `Canteen hours ${tag}`, body: "Closes too early" });
  await assignCase(admin, { case: grievance, assignee: admin.account });
  await rejects(() => closeCase(admin, { case: grievance, outcome: "resolved", reason: "Extended" }, upload(png, "x.png", "image/png")), /only when/);
  assert.equal((await cases(admin, "grievance")).find(c => c.id === grievance)?.state, "open", "a refused close changes nothing");
});
