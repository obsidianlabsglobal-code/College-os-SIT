// covers: AD-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomInt, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { decideFee, feeImports, feeRecords, feeRupees, feeStateLabels, feeTemplate, importFeeTransactions, myFeePayments, paiseFrom,
  parseFeeTransactions, paymentStatus, recordFee, resolutionLabels, resolveFeeLine, resultLabels } from "../lib/fee-office";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, "X");
const imports: string[] = [];
const restore: { account: string; created: boolean; usn: string | null }[] = [];
const usns: Record<string, string> = {};

const idOf = async (alias: string) => (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({ role, institution, account: await idOf(alias) });
const plain = (value: string) => assert.doesNotMatch(value, /\b[a-z]+_[a-z_]+\b|undefined|null|NaN/);

before(async () => {
  for (const alias of ["student", "outsider"]) {
    const account = await idOf(alias);
    const { rows: [row] } = await owner.query<{ usn: string | null }>("SELECT usn FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, account]);
    if (row?.usn) { usns[alias] = row.usn; continue; }
    const usn = `4FE${String(randomInt(10_000_000)).padStart(7, "0")}${alias === "student" ? "A" : "B"}`;
    if (row) await owner.query("UPDATE person_detail SET usn=$3 WHERE institution_id=$1 AND account_id=$2", [f.institution, account, usn]);
    else await owner.query("INSERT INTO person_detail (institution_id,account_id,usn) VALUES ($1,$2,$3)", [f.institution, account, usn]);
    restore.push({ account, created: !row, usn: null });
    usns[alias] = usn;
  }
});
after(async () => {
  await owner.query("DELETE FROM fee_import_line WHERE institution_id=$1 AND import_id=ANY($2)", [f.institution, imports]);
  await owner.query("DELETE FROM fee_import WHERE institution_id=$1 AND id=ANY($2)", [f.institution, imports]);
  await owner.query("DELETE FROM fee_record WHERE institution_id=$1 AND code LIKE $2", [f.institution, `%-${tag}`]);
  for (const r of restore) {
    if (r.created) await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, r.account]);
    else await owner.query("UPDATE person_detail SET usn=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, r.account]);
  }
  await Promise.all([owner.end(), db.end()]);
});

test("AD-013: the fee-system file is parsed strictly and amounts are exact paise", () => {
  assert.equal(paiseFrom("12000.5"), 1200050);
  assert.equal(paiseFrom("50000"), 5000000);
  for (const bad of ["12.345", "-4", "1e3", "", "ten"]) assert.equal(paiseFrom(bad), null);
  assert.equal(feeRupees(1200050), "₹12,000.50");
  assert.equal(feeRupees(5000000), "₹50,000");
  assert.deepEqual(["Paid", "Part paid", "Not paid yet"], [paymentStatus(100, 100), paymentStatus(100, 40), paymentStatus(100, 0)]);
  assert.match(parseFeeTransactions("ref,usn\nA,B").errors[0], /first line must be exactly/);
  assert.match(parseFeeTransactions(feeTemplate).errors[0], /1 to 200/);
  const bad = parseFeeTransactions(`${feeTemplate}\nREF-1,4FE0000001A,TUITION,100,2026-11-01\nREF-2,4FE0000001A,TUITION,12.345,2026-11-01\nREF-3,bad-usn!,X,1,2026-11-01\nREF-4,4FE0000001A,TUITION,5,2026-13-40`);
  assert.deepEqual(bad.rows, [], "one bad line rejects the whole file");
  assert.deepEqual(bad.errors, ["Line 3: enter a positive amount in rupees.", "Line 4: check the USN.", "Line 5: write the payment date as year-month-day."]);
  const good = parseFeeTransactions(`${feeTemplate}\nref-1, 4fe0000001a ,tuition,100.5,2026-11-01`);
  assert.deepEqual(good.rows, [{ line: 2, reference: "REF-1", usn: "4FE0000001A", code: "TUITION", amount: 10050, paidOn: "2026-11-01" }]);
  for (const label of [...Object.values(resultLabels), ...Object.values(feeStateLabels), ...Object.values(resolutionLabels)]) plain(label);
});

test("AD-013: approved fees are reconciled from an imported file, exceptions are resolved with reasons, and each student sees only their own", async () => {
  const [office, principal, student, outsider, faculty, hod] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"), actor("student", "student"),
    actor("outsider", "student"), actor("faculty", "faculty"), actor("hod", "hod")]);
  const tenant = await actor("tenant", "student", f.otherInstitution);
  const elsewhere = { ...office, institution: f.otherInstitution };
  const fee = (usn: string, code: string, amount: string) => ({ usn, code: `${code}-${tag}`, label: `Fictional ${code.toLowerCase()} fee`, amount, due: "2026-12-20" });

  // Recording: only the office, only for a current student found by USN, with validated input.
  await assert.rejects(() => recordFee(principal, fee(usns.student, "TUITION", "50000")), /unavailable/);
  await assert.rejects(() => recordFee(student, fee(usns.student, "TUITION", "50000")), /unavailable/);
  await assert.rejects(() => recordFee(office, fee("NOSUCH999", "TUITION", "50000")), /No current student has this USN/);
  await assert.rejects(() => recordFee(elsewhere, fee(usns.student, "TUITION", "50000")), /No current student/);
  for (const bad of [fee("x", "TUITION", "1"), fee(usns.student, "bad code!", "1"), fee(usns.student, "TUITION", "0.5"), fee(usns.student, "TUITION", "12.345")])
    await assert.rejects(() => recordFee(office, bad), { name: "ZodError" });
  const tuition = await recordFee(office, fee(usns.student, "TUITION", "50000"));
  const hostel = await recordFee(office, fee(usns.student, "HOSTEL", "12000.50"));
  const bus = await recordFee(office, fee(usns.student, "BUS", "8000"));
  const theirs = await recordFee(office, fee(usns.outsider, "TUITION", "50000"));
  await assert.rejects(() => recordFee(office, fee(usns.student, "TUITION", "1")), /already has a fee with this code/);

  // Nothing is visible to the student until the principal approves it.
  assert.equal((await feeRecords(student)).filter(r => r.code.endsWith(tag)).length, 0);
  const pending = (await feeRecords(principal)).find(r => r.id === tuition)!;
  assert.deepEqual([pending.state, pending.amount_paise, pending.usn, pending.student], ["proposed", 5000000, usns.student, "Asha Sen"]);
  for (const reader of [faculty, hod, tenant, elsewhere]) assert.equal((await feeRecords(reader)).find(r => r.id === tuition), undefined);

  // Decisions: the principal, with a reason, once.
  const decision = (record: string, choice = "approve") => ({ record, decision: choice, reason: "Matches the fictional fee schedule for this term." });
  await assert.rejects(() => decideFee(principal, { ...decision(tuition), reason: "ok" }), { name: "ZodError" });
  await assert.rejects(() => decideFee(office, decision(tuition)), /unavailable/);
  await assert.rejects(() => decideFee(student, decision(tuition)), /unavailable/);
  await assert.rejects(() => decideFee({ ...principal, institution: f.otherInstitution }, decision(tuition)), /unavailable/);
  for (const id of [tuition, hostel, theirs]) await decideFee(principal, decision(id));
  await assert.rejects(() => decideFee(principal, decision(tuition, "decline")), /already decided/);
  const approved = (await feeRecords(principal)).find(r => r.id === tuition)!;
  assert.deepEqual([approved.state, approved.decided_by], ["approved", "Leela Varma"]);

  // Import: only the office in its own institution; one transaction classifies every line.
  const file = [feeTemplate,
    `PAY-A-${tag},${usns.student},TUITION-${tag},50000.00,2026-11-02`,
    `PAY-B-${tag},${usns.student},HOSTEL-${tag},6000,2026-11-03`,
    `PAY-A-${tag},${usns.student},TUITION-${tag},50000,2026-11-02`,
    `PAY-C-${tag},NOSUCH999,TUITION-${tag},1,2026-11-04`,
    `PAY-D-${tag},${usns.student},BUS-${tag},8000,2026-11-05`,
    `PAY-E-${tag},${usns.outsider},TUITION-${tag},50000,2026-11-06`].join("\n");
  await assert.rejects(() => importFeeTransactions(principal, { fileName: "fictional.csv", text: file }), /unavailable/);
  await assert.rejects(() => importFeeTransactions(elsewhere, { fileName: "fictional.csv", text: file }), /unavailable/);
  await assert.rejects(() => importFeeTransactions(office, { fileName: "fictional.csv", text: "wrong,header\nA" }), /first line must be exactly/);
  await assert.rejects(() => importFeeTransactions(office, { fileName: "", text: file }), { name: "ZodError" });
  const summary = await importFeeTransactions(office, { fileName: "fictional-fee-system.csv", text: file });
  imports.push(summary.id);
  assert.deepEqual([summary.lines, summary.matched, summary.exceptions], [6, 2, 4]);
  const batch = () => feeImports(office).then(rows => rows.find(row => row.id === summary.id)!);
  const lines = (await batch()).lines;
  assert.deepEqual(lines.map(l => [l.line, l.result]), [[2, "matched"], [3, "amount_mismatch"], [4, "duplicate"], [5, "unknown_student"], [6, "unknown_record"], [7, "matched"]]);
  assert.deepEqual([lines[0].student, lines[0].record, lines[3].student], ["Asha Sen", "Fictional tuition fee", null]);
  for (const reader of [principal, student, faculty, elsewhere]) assert.equal((await feeImports(reader)).find(row => row.id === summary.id), undefined);

  // A transaction already imported in an earlier file is flagged again.
  const again = await importFeeTransactions(office, { fileName: "fictional-resend.csv", text: `${feeTemplate}\nPAY-A-${tag},${usns.student},TUITION-${tag},50000,2026-11-02` });
  imports.push(again.id);
  assert.deepEqual([again.matched, again.exceptions], [0, 1]);
  assert.equal((await feeImports(office)).find(row => row.id === again.id)!.lines[0].result, "duplicate");

  // Each student sees only their own approved fees and reconciled payments.
  const mine = async (who: Scope) => (await feeRecords(who)).filter(r => r.code.endsWith(tag));
  assert.deepEqual((await mine(student)).map(r => [r.code, r.reconciled_paise, paymentStatus(r.amount_paise, r.reconciled_paise)]).sort(),
    [[`HOSTEL-${tag}`, 0, "Not paid yet"], [`TUITION-${tag}`, 5000000, "Paid"]]);
  assert.deepEqual((await mine(outsider)).map(r => r.id), [theirs]);
  assert.deepEqual((await mine(tenant)), []);
  assert.deepEqual((await myFeePayments(student)).filter(p => p.transaction_ref.endsWith(tag)).map(p => [p.transaction_ref, p.amount_paise]), [[`PAY-A-${tag}`, 5000000]]);
  assert.deepEqual((await myFeePayments(office)), []);

  // Resolving exceptions: the office, with a reason, once; applied amounts never exceed what is due.
  const resolve = (line: number, resolution: "apply" | "exclude", record?: string) =>
    ({ import: summary.id, line, resolution, record, reason: "Checked against the fictional bank statement." });
  await assert.rejects(() => resolveFeeLine(principal, resolve(3, "apply", hostel)), /unavailable/);
  await assert.rejects(() => resolveFeeLine(student, resolve(3, "apply", hostel)), /unavailable/);
  await assert.rejects(() => resolveFeeLine(elsewhere, resolve(3, "apply", hostel)), /unavailable/);
  await assert.rejects(() => resolveFeeLine(office, { ...resolve(3, "apply", hostel), reason: "short" }), { name: "ZodError" });
  await assert.rejects(() => resolveFeeLine(office, resolve(3, "apply")), { name: "ZodError" });
  await assert.rejects(() => resolveFeeLine(office, resolve(2, "exclude")), /already settled/);
  await resolveFeeLine(office, resolve(3, "apply", hostel));
  await assert.rejects(() => resolveFeeLine(office, resolve(3, "exclude")), /already settled/);
  await assert.rejects(() => resolveFeeLine(office, resolve(4, "apply", tuition)), /can only be excluded/);
  await resolveFeeLine(office, resolve(4, "exclude"));
  await assert.rejects(() => resolveFeeLine(office, resolve(6, "apply", theirs)), /student this transaction names/);
  await assert.rejects(() => resolveFeeLine(office, resolve(6, "apply", bus)), /approved fee of a current student/);
  await assert.rejects(() => resolveFeeLine(office, resolve(6, "apply", tuition)), /more than the ₹0 still due/);
  await resolveFeeLine(office, resolve(6, "exclude"));
  await resolveFeeLine(office, resolve(5, "apply", hostel));
  const settled = (await batch()).lines;
  assert.deepEqual(settled.map(l => [l.line, l.resolution]), [[2, null], [3, "applied"], [4, "excluded"], [5, "applied"], [6, "excluded"], [7, null]]);
  assert.deepEqual([settled[2].resolved_by, settled[2].resolution_reason, settled[1].applied_to], ["Mira Bose", "Checked against the fictional bank statement.", "Fictional hostel fee"]);
  const hostelNow = (await mine(student)).find(r => r.id === hostel)!;
  assert.deepEqual([hostelNow.reconciled_paise, paymentStatus(hostelNow.amount_paise, hostelNow.reconciled_paise)], [600100, "Part paid"]);
  assert.deepEqual((await myFeePayments(student)).filter(p => p.transaction_ref.endsWith(tag)).map(p => p.transaction_ref).sort(),
    [`PAY-A-${tag}`, `PAY-B-${tag}`, `PAY-C-${tag}`]);

  // Every write left a metadata-only audit event.
  const { rows: events } = await owner.query<{ action: string; n: number }>(`SELECT action,count(*)::int AS n FROM audit_event
    WHERE institution_id=$1 AND entity_id=ANY($2) GROUP BY action ORDER BY action`, [f.institution, [tuition, hostel, bus, theirs, ...imports]]);
  assert.deepEqual(events.map(e => [e.action, e.n]), [["fee.approved", 3], ["fee.import_recorded", 2], ["fee.line_applied", 2], ["fee.line_excluded", 2], ["fee.recorded", 4]]);
});
