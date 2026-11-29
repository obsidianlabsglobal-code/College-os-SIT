// covers: AD-030
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { billablePurchases, changeInvoice, invoices, invoiceStateLabels, invoiceStepLabels, invoiceSummary } from "../lib/finance-invoices";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 6);
const requests: { institution: string; id: string }[] = [];
after(async () => {
  for (const r of requests) {
    await owner.query("DELETE FROM finance_invoice_step WHERE institution_id=$1 AND invoice_id IN (SELECT id FROM finance_invoice WHERE institution_id=$1 AND purchase_request_id=$2)", [r.institution, r.id]);
    await owner.query("DELETE FROM finance_invoice WHERE institution_id=$1 AND purchase_request_id=$2", [r.institution, r.id]);
    await owner.query(`UPDATE procurement_request SET state='withdrawn',chosen_proposal=NULL,decided_by=NULL,decided_at=NULL,decision_reason=NULL WHERE institution_id=$1 AND id=$2`, [r.institution, r.id]);
    await owner.query("DELETE FROM procurement_proposal WHERE institution_id=$1 AND request_id=$2", [r.institution, r.id]);
    await owner.query("DELETE FROM procurement_request WHERE institution_id=$1 AND id=$2", [r.institution, r.id]);
  }
  await owner.query("DELETE FROM finance_invoice_step WHERE institution_id=$1 AND invoice_id IN (SELECT id FROM finance_invoice WHERE institution_id=$1 AND vendor LIKE $2)", [f.institution, `%${tag}`]);
  await owner.query("DELETE FROM finance_invoice WHERE institution_id=$1 AND vendor LIKE $2", [f.institution, `%${tag}`]);
  await Promise.all([owner.end(), db.end()]);
});
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});
const plain = (value: string) => assert.doesNotMatch(value, /\b[a-z]+_[a-z_]+\b|undefined|null|NaN/);

test("AD-030: an office invoice is approved by the principal with a reason, marked paid against a reference and reconciled; no money moves", async () => {
  const [office, principal, student, faculty, hod] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"), actor("student", "student"),
    actor("faculty", "faculty"), actor("hod", "hod")]);
  const elsewhere = { ...office, institution: f.otherInstitution };
  const vendor = `Fictional Lab Supplies ${tag}`;
  const record = { operation: "record", vendor, number: "INV-1001", description: "Fictional oscilloscope probes (10)", amount: "45000", invoiceDate: "2026-11-01", due: "2026-12-01" };

  // Recording: only the office, with validated input.
  for (const who of [principal, student, faculty, hod]) await assert.rejects(() => changeInvoice(who, record), /unavailable/);
  await assert.rejects(() => changeInvoice(elsewhere, record), /unavailable/);
  for (const bad of [{ amount: "0.5" }, { amount: "12.345" }, { number: "bad number!" }, { vendor: "" }, { due: "2026-02-30" }])
    await assert.rejects(() => changeInvoice(office, { ...record, ...bad }), { name: "ZodError" });
  await assert.rejects(() => changeInvoice(office, { ...record, due: "2026-10-01" }), /due date cannot be before/);
  const id = await changeInvoice(office, record);
  await assert.rejects(() => changeInvoice(office, { ...record, vendor: vendor.toUpperCase(), number: "inv-1001" }), /already recorded/);
  const second = await changeInvoice(office, { ...record, number: "INV-1002", description: "Fictional soldering stations (2)", amount: "18000.75" });
  const read = async (who: Scope, invoice = id) => (await invoices(who)).find(row => row.id === invoice);
  const first = (await read(office))!;
  assert.deepEqual([first.state, first.amount_paise, first.revision, first.steps.map(s => s.action)], ["awaiting_approval", 4500000, 1, ["recorded"]]);
  for (const who of [student, faculty, hod, elsewhere]) assert.equal(await read(who), undefined, "only the office and the principal read invoices");
  assert.equal((await read(principal))!.state, "awaiting_approval");

  // Approval: the principal with a reason; stale or repeated moves refused; the office cannot approve.
  const step = (operation: string, expected: number, extra: Record<string, string> = {}) => ({ operation, invoice: id, expected, ...extra });
  const why = { note: "Within the approved fictional lab budget." };
  await assert.rejects(() => changeInvoice(office, step("approve", 1, why)), /unavailable/);
  await assert.rejects(() => changeInvoice(principal, step("approve", 1, { note: "ok" })), { name: "ZodError" });
  await assert.rejects(() => changeInvoice(principal, step("approve", 2, why)), /changed\. Refresh/);
  await assert.rejects(() => changeInvoice(office, step("pay", 1, { payment: "PAY-9", paidOn: "2026-11-10" })), /not at that step/);
  await changeInvoice(principal, step("return", 1, { note: "Attach the delivery challan number in the description." }));
  await assert.rejects(() => changeInvoice(principal, step("approve", 2, why)), /not at that step/);
  assert.equal((await read(office))!.state, "returned");
  await changeInvoice(office, step("resend", 2, { description: "Fictional oscilloscope probes (10), challan DC-77", amount: "44000", due: "2026-12-05", note: "Added the challan and the agreed discount." }));
  await changeInvoice(principal, step("approve", 3, why));
  await assert.rejects(() => changeInvoice(principal, step("approve", 4, why)), /not at that step/);

  // Payment and reconciliation by the office against fictional references.
  await assert.rejects(() => changeInvoice(principal, step("pay", 4, { payment: `PAY-${tag}`.toUpperCase(), paidOn: "2026-11-10" })), /unavailable/);
  await assert.rejects(() => changeInvoice(office, step("pay", 4, { payment: "PAY-1", paidOn: "2026-10-01" })), /payment date cannot be before/);
  const payment = `NEFT-${tag}`.toUpperCase();
  await changeInvoice(office, step("pay", 4, { payment, paidOn: "2026-11-10" }));
  await changeInvoice(principal, { operation: "approve", invoice: second, expected: 1, ...why });
  await assert.rejects(() => changeInvoice(office, { operation: "pay", invoice: second, expected: 2, payment, paidOn: "2026-11-10" }), /payment reference is already used/);
  await assert.rejects(() => changeInvoice(office, step("reconcile", 5, { payment: "NEFT-OTHER", statement: "STMT-1", amount: "44000" })), /does not match the invoice: the payment reference is different/);
  await assert.rejects(() => changeInvoice(office, step("reconcile", 5, { payment, statement: "STMT-1", amount: "45000" })), /the amount is ₹45,000, not ₹44,000/);
  await changeInvoice(office, step("reconcile", 5, { payment, statement: "STMT-NOV-14", amount: "44000" }));
  const done = (await read(principal))!;
  assert.deepEqual([done.state, done.amount_paise, done.payment_reference, done.statement_line, done.revision], ["reconciled", 4400000, payment, "STMT-NOV-14", 6]);
  assert.deepEqual(done.steps.map(s => [s.action, s.actor]), [["recorded", "Mira Bose"], ["returned", "Leela Varma"], ["resent", "Mira Bose"], ["approved", "Leela Varma"],
    ["paid", "Mira Bose"], ["reconciled", "Mira Bose"]]);
  assert.equal(done.steps[1].note, "Attach the delivery challan number in the description.");
  await assert.rejects(() => changeInvoice(office, step("cancel", 6, { note: "Raised in error by the vendor." })), /not at that step/);

  // Cancelling an approved but unpaid invoice hides it from the principal; the office keeps the record.
  await changeInvoice(office, { operation: "cancel", invoice: second, expected: 2, note: "The vendor withdrew this invoice." });
  assert.equal(await read(principal, second), undefined);
  assert.equal((await read(office, second))!.state, "cancelled");
  const mine = (await invoices(office)).filter(row => row.vendor === vendor);
  assert.deepEqual(invoiceSummary(mine), { waiting: 0, toPay: 0, unreconciled: 0, reconciled: 4400000 });

  const { rows: events } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [f.institution, id]);
  assert.deepEqual(events.map(e => e.action), ["invoice.recorded", "invoice.returned", "invoice.resent", "invoice.approved", "invoice.paid", "invoice.reconciled"]);
  for (const label of [...Object.values(invoiceStateLabels), ...Object.values(invoiceStepLabels)]) plain(label);
});

/** A fictional purchase request with two proposals; authorized (choosing the first) unless left submitted. */
async function purchase(institution: string, requester: string, principal: string, item: string, authorize: boolean) {
  const id = randomUUID(), first = randomUUID(), second = randomUUID();
  requests.push({ institution, id });
  await owner.query(`INSERT INTO procurement_request (institution_id,id,department_id,requested_by,item,quantity,purpose,needed_by,state,submitted_by,submitted_at,recommendation)
    VALUES ($1,$2,$3,$4,$5,4,'Fictional lab need.',current_date+30,'submitted',$6,now(),'Lowest complete quote.')`, [institution, id, f.department, requester, item, principal]);
  await owner.query(`INSERT INTO procurement_proposal (institution_id,id,request_id,vendor,amount,delivery_days,recorded_by) VALUES
    ($1,$2,$4,$5,25000.50,7,$6),($1,$3,$4,'Fictional Other Traders',27000,5,$6)`, [institution, first, second, id, `Fictional Optics ${tag}`, principal]);
  if (authorize) await owner.query(`UPDATE procurement_request SET state='authorized',chosen_proposal=$3,decided_by=$4,decided_at=now(),decision_reason='Lowest quote that meets the specification.'
    WHERE institution_id=$1 AND id=$2`, [institution, id, first, principal]);
  return id;
}

test("AD-030: an invoice can bill an authorized purchase request only when its vendor and amount match the authorized proposal", async () => {
  const [office, principal, faculty] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"), actor("faculty", "faculty")]);
  const vendor = `Fictional Optics ${tag}`;
  const authorized = await purchase(f.institution, faculty.account, principal.account, `Fictional lenses ${tag}`, true);
  const pending = await purchase(f.institution, faculty.account, principal.account, `Fictional mirrors ${tag}`, false);
  const tenantOwner = (await owner.query("SELECT account_id FROM membership WHERE institution_id=$1 LIMIT 1", [f.otherInstitution])).rows[0].account_id;
  const foreign = await purchase(f.otherInstitution, tenantOwner, tenantOwner, `Fictional prisms ${tag}`, true);
  const record = (extra: Record<string, string>) => ({ operation: "record", vendor, number: `PO-${tag}`.toUpperCase(), description: "Fictional lenses (4)",
    amount: "25000.50", invoiceDate: "2026-11-05", due: "2026-12-05", purchase: authorized, ...extra });

  // Only authorized requests without a live invoice are offered, and only to the office.
  const offered = (await billablePurchases(office)).filter(p => p.item.endsWith(tag));
  assert.deepEqual(offered.map(p => [p.id, p.vendor, p.amount_paise, p.reason]), [[authorized, vendor, 2500050, "Lowest quote that meets the specification."]]);
  assert.deepEqual(await billablePurchases(principal), []);
  assert.deepEqual(await billablePurchases({ ...office, institution: f.otherInstitution }), []);

  // Refusals: not authorized, another institution, vendor or amount different, a bad link.
  await assert.rejects(() => changeInvoice(office, record({ purchase: pending })), /Only a purchase request the principal authorized/);
  await assert.rejects(() => changeInvoice(office, record({ purchase: foreign })), /purchase request from this college/);
  await assert.rejects(() => changeInvoice(office, record({ vendor: "Fictional Other Traders" })), /does not match the authorized purchase: the authorized vendor is Fictional Optics/);
  await assert.rejects(() => changeInvoice(office, record({ amount: "26000" })), /the authorized amount is ₹25,000.50, not ₹26,000\./);
  await assert.rejects(() => changeInvoice(office, record({ vendor: "Elsewhere", amount: "1" })), /authorized vendor is .* and the authorized amount is/);
  await assert.rejects(() => changeInvoice(office, record({ purchase: "not-a-uuid" })), { name: "ZodError" });
  await assert.rejects(() => changeInvoice(principal, record({})), /unavailable/);

  // The link: vendor compared without case, the principal sees the request and its authorization reason.
  const id = await changeInvoice(office, record({ vendor: vendor.toUpperCase() }));
  const seen = (await invoices(principal)).find(v => v.id === id)!;
  assert.deepEqual(seen.purchase, { id: authorized, item: `Fictional lenses ${tag}`, quantity: 4, department: seen.purchase!.department, vendor,
    amount_paise: 2500050, authorized_by: "Leela Varma", reason: "Lowest quote that meets the specification." });
  assert.equal((await billablePurchases(office)).find(p => p.id === authorized), undefined, "a billed request is no longer offered");

  // One live invoice per request; a cancelled one frees the request again.
  await assert.rejects(() => changeInvoice(office, record({ number: `PO2-${tag}`.toUpperCase() })), /already has an invoice/);
  await changeInvoice(principal, { operation: "return", invoice: id, expected: 1, note: "Add the delivery note number please." });
  await assert.rejects(() => changeInvoice(office, { operation: "resend", invoice: id, expected: 2, description: "Fictional lenses (4), note DN-3", amount: "25500", due: "2026-12-05",
    note: "Raised the amount for delivery." }), /authorized amount is ₹25,000.50, not ₹25,500/);
  await changeInvoice(office, { operation: "cancel", invoice: id, expected: 2, note: "Vendor will send a fresh invoice." });
  const again = await changeInvoice(office, record({ number: `PO3-${tag}`.toUpperCase() }));
  assert.equal((await invoices(office)).find(v => v.id === again)!.purchase!.id, authorized);

  // Invoices without a purchase stay allowed.
  const plainInvoice = await changeInvoice(office, record({ purchase: "", vendor: `Fictional Canteen ${tag}`, amount: "999" }));
  assert.equal((await invoices(office)).find(v => v.id === plainInvoice)!.purchase, null);

  const { rows: events } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [f.institution, authorized]);
  assert.deepEqual(events.map(e => e.action), ["invoice.purchase_linked", "invoice.purchase_linked"]);
});
