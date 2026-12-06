// covers: LE-018
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { feeAssumptions, feeChange, feeScenario, feeScenarioOptions, feeScenarioSource } from "../lib/fee-scenario";
import { feeRupees } from "../lib/fee-office";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, "X");
const code = `LE18-${tag}`, second = `LE18B-${tag}`;
const batch = randomUUID();
const as = new Map<string, Scope>();
let today = "";
const shift = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
  today = (await owner.query("SELECT to_char((now() AT TIME ZONE timezone)::date,'YYYY-MM-DD') AS d FROM institution WHERE id=$1", [f.institution])).rows[0].d;
  const [office, principal] = [as.get("admin")!.account, as.get("principal")!.account];
  const add = (student: string, fee: string, amount: number, due: string, state = "approved", institution = f.institution) => owner.query(`INSERT INTO fee_record
      (institution_id,student_id,code,label,amount_paise,due_on,state,recorded_by,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$3,'Fictional exam fee',$4,$5,$6,$7,$8,CASE WHEN $6='proposed' THEN NULL ELSE now() END,CASE WHEN $6='proposed' THEN NULL ELSE 'Fictional approval' END) RETURNING id`,
  [institution, student, fee, amount, due, state, office, state === "proposed" ? null : principal]).then(r => r.rows[0].id as string);
  // Asha owes ₹10,000, was due 10 days ago and has ₹4,000 matched; Neel owes ₹10,000 due in 20 days.
  const asha = await add(as.get("student")!.account, code, 1_000_000, shift(-10));
  await add(as.get("outsider")!.account, code, 1_000_000, shift(20));
  // Not counted: Ira has no current membership in this college; a declined fee; a fee in the other college with the same code.
  await add(as.get("tenant")!.account, code, 1_000_000, shift(-10));
  await add(as.get("tenant")!.account, code, 5_000_000, shift(-10), "approved", f.otherInstitution);
  await add(as.get("student")!.account, code, 9_000_000, shift(-10), "declined");
  // A second fee: Asha's is approved, Neel's still waits for the principal.
  await add(as.get("student")!.account, second, 200_000, shift(-1));
  await add(as.get("outsider")!.account, second, 200_000, shift(-1), "proposed");
  await owner.query("INSERT INTO fee_import (institution_id,id,file_name,line_count,imported_by) VALUES ($1,$2,'fictional.csv',2,$3)", [f.institution, batch, office]);
  await owner.query(`INSERT INTO fee_import_line (institution_id,import_id,line,transaction_ref,usn,fee_code,amount_paise,paid_on,student_id,fee_record_id,result)
    VALUES ($1,$2,2,$3,'4FE0000001A',$4,400000,$5,$6,$7,'matched'),($1,$2,3,$8,'4FE0000001A',$4,99900,$5,$6,NULL,'unknown_record')`,
  [f.institution, batch, `T-${tag}-1`, code, today, as.get("student")!.account, asha, `T-${tag}-2`]);
});
after(async () => {
  await owner.query("DELETE FROM fee_import_line WHERE institution_id=$1 AND import_id=$2", [f.institution, batch]);
  await owner.query("DELETE FROM fee_import WHERE institution_id=$1 AND id=$2", [f.institution, batch]);
  await owner.query("DELETE FROM fee_record WHERE code=ANY($1)", [[code, second]]);
  await Promise.all([owner.end(), db.end()]);
});

const snapshot = async () => (await owner.query(`SELECT (SELECT json_agg(f ORDER BY f.id) FROM fee_record f WHERE f.code=ANY($1)) AS fees,
  (SELECT count(*)::int FROM audit_event) AS audits, (SELECT count(*)::int FROM fee_import_line) AS lines`, [[code, second]])).rows[0];

test("LE-018: a fee change is compared with the fee as it stands, with exact figures from NEXUS's own fee records", async () => {
  const principal = as.get("principal")!;
  const before_ = await snapshot();
  const options = await feeScenarioOptions(principal);
  assert.deepEqual(options.filter(o => o.code === code || o.code === second), [
    { code, label: "Fictional exam fee", students: 2 }, { code: second, label: "Fictional exam fee", students: 1 }]);

  // Lower the amount to ₹8,000, move the due date to 5 days from now, and waive a ₹500 late fee.
  const s = (await feeScenario(principal, { code: code.toLowerCase(), amount: "8000", due: shift(5), late: "500", waive: "on", on: shift(30) }))!;
  assert.equal(s.code, code);
  assert.deepEqual([s.label, s.students, s.waiting, s.paid, s.today, s.on, s.new_amount, s.new_due, s.late_fee, s.waived, s.affected],
    ["Fictional exam fee", 2, 0, 400_000, today, shift(30), 800_000, shift(5), 50_000, true, 2]);
  assert.deepEqual(s.current, { billed: 2_000_000, owed: 1_600_000, owing: 2, overpaid: 0, overpaid_students: 0, expected: 1_400_000, late: 1,
    late_fees: 50_000, amounts_due_by: [{ due: shift(20), amount: 1_000_000 }] });
  assert.deepEqual(s.proposed, { billed: 1_600_000, owed: 1_200_000, owing: 2, overpaid: 0, overpaid_students: 0, expected: 1_600_000, late: 0,
    late_fees: 0, amounts_due_by: [{ due: shift(5), amount: 1_200_000 }] });

  // Cut the amount below what Asha has paid: she shows as overpaid, nobody is refunded, and nobody is late.
  const cut = (await feeScenario(principal, { code, amount: "3000", late: "500" }))!;
  assert.equal(cut.on, shift(30), "the collection date defaults to 30 days from today");
  assert.deepEqual(cut.proposed, { billed: 600_000, owed: 300_000, owing: 1, overpaid: 100_000, overpaid_students: 1, expected: 700_000, late: 0,
    late_fees: 0, amounts_due_by: [{ due: shift(20), amount: 300_000 }] });
  assert.equal(cut.affected, 2);

  // Extend the due date past the collection date: the late fee goes, and so does the money expected by then.
  const later = (await feeScenario(principal, { code, due: shift(40), late: "500" }))!;
  assert.deepEqual([later.proposed.expected, later.proposed.late, later.proposed.late_fees, later.proposed.owed, later.affected], [400_000, 0, 0, 1_600_000, 2]);
  const sooner = (await feeScenario(principal, { code, due: shift(40), late: "500", on: shift(45) }))!;
  assert.equal(sooner.proposed.expected, 2_000_000);

  // Waive only: one student would pay the late fee, so one is affected; balances are unchanged.
  const waive = (await feeScenario(principal, { code, late: "500", waive: true }))!;
  assert.deepEqual([waive.affected, waive.proposed.late, waive.proposed.late_fees, waive.current.late_fees, waive.proposed.owed], [1, 1, 0, 50_000, 1_600_000]);

  // A fee with a fee still waiting for the principal counts only the approved one and says how many wait.
  const pending = (await feeScenario(principal, { code: second, amount: "1500" }))!;
  assert.deepEqual([pending.students, pending.waiting, pending.current.late, pending.proposed.owed], [1, 1, 1, 150_000]);

  // Totals and counts only: no student's name, USN or account comes back.
  const text = JSON.stringify([s, cut, later, waive, pending, options]);
  for (const alias of ["student", "outsider", "tenant"]) {
    assert.ok(!text.includes(personas[alias as keyof typeof personas][0]));
    assert.ok(!text.includes(as.get(alias)!.account));
  }
  assert.ok(!text.includes("4FE0000001A"));
  assert.deepEqual(await snapshot(), before_, "running the comparison changes no record and writes no audit event");
});

test("LE-018: the fee scenario refuses other roles, other colleges, unknown fees and invalid proposals", async () => {
  const principal = as.get("principal")!;
  const proposal = { code, amount: "8000" };
  for (const alias of ["admin", "hod", "faculty", "student"]) {
    assert.equal(await feeScenario(as.get(alias)!, proposal), null, alias);
    assert.deepEqual(await feeScenarioOptions(as.get(alias)!), [], alias);
  }
  for (const role of ["admin", "hod", "faculty", "student"] as const) assert.equal(await feeScenario({ ...principal, role }, proposal), null, `principal acting as ${role}`);
  const elsewhere = { ...principal, institution: f.otherInstitution };
  assert.equal(await feeScenario(elsewhere, proposal), null, "the principal of one college cannot read another college's fees");
  assert.deepEqual(await feeScenarioOptions(elsewhere), []);
  assert.equal(await feeScenario(as.get("tenant")!, proposal), null);
  assert.equal(await feeScenario({ ...principal, account: as.get("hod")!.account }, proposal), null, "a principal scope without a principal membership is refused");
  assert.equal(await feeScenario(principal, { code: `NONE-${tag}`, amount: "8000" }), null);

  const message = async (raw: unknown) => {
    try { await feeScenario(principal, raw); } catch (e) {
      if (e instanceof ZodError) return e.issues[0].message;
      if (e instanceof WorkflowError) return e.message;
      throw e;
    }
    return "accepted";
  };
  assert.equal(await message({ code }), "Choose a new amount, a new due date or waive the late fee.");
  assert.equal(await message({ code, amount: "12.345" }), "Enter an amount in rupees, with at most two decimals.");
  assert.equal(await message({ code, amount: "0.5" }), "Enter an amount in rupees, with at most two decimals.");
  assert.equal(await message({ code, due: "2026-13-40" }), "Write the date as year-month-day.");
  assert.equal(await message({ code, late: "-5", waive: "on" }), "Enter an amount in rupees, with at most two decimals.");
  assert.equal(await message({ code: "bad code!", amount: "100" }), "Choose a fee from the list.");
  assert.equal(await message({ code, amount: "100", on: shift(-1) }), "Choose a collection date from today onwards.");
});

test("LE-018: the fee scenario states its assumptions and its source plainly", () => {
  assert.match(feeScenarioSource, /not reconciled with the college's own accounts/);
  assert.doesNotMatch(feeScenarioSource, /fictional/i, "a real college's own fee records are not called fictional");
  assert.ok(feeAssumptions.some(a => /no late-fee rule/.test(a)));
  assert.ok(feeAssumptions.some(a => /Nothing is changed/.test(a)));
  for (const line of [feeScenarioSource, ...feeAssumptions]) assert.doesNotMatch(line, /\b[a-z]+_[a-z_]+\b|undefined|null|NaN/);
  assert.equal(feeChange(0, feeRupees), "No change");
  assert.equal(feeChange(150_000, feeRupees), "+₹1,500");
  assert.equal(feeChange(-40_000_00, feeRupees), "−₹40,000");
});
