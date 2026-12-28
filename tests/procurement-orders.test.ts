// covers: AD-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { advanceRequest, purchaseRequests, recordOrder, recordProposal, recordReceipt, requestPurchase } from "../lib/procurement";
import { changeInvoice } from "../lib/finance-invoices";
import { demoEmail, fixtures, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8).toUpperCase();
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
});

after(async () => {
  const ids = (await owner.query("SELECT id FROM procurement_request WHERE institution_id=$1 AND item LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM finance_invoice_step WHERE institution_id=$1 AND invoice_id IN (SELECT id FROM finance_invoice WHERE institution_id=$1 AND purchase_request_id=ANY($2))", [i, ids]);
  const invoices = (await owner.query("SELECT id FROM finance_invoice WHERE institution_id=$1 AND purchase_request_id=ANY($2)", [i, ids])).rows.map(r => r.id);
  const entities = [...ids, ...invoices];
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, entities]);
  await owner.query("DELETE FROM finance_invoice WHERE institution_id=$1 AND id=ANY($2)", [i, invoices]);
  await owner.query("DELETE FROM budget_commitment WHERE institution_id=$1 AND request_id=ANY($2)", [i, ids]).catch(() => undefined);
  await owner.query("UPDATE procurement_request SET chosen_proposal=NULL,state='declined',order_reference=NULL,ordered_on=NULL,ordered_by=NULL,ordered_at=NULL,received_on=NULL,received_note=NULL,received_by=NULL,received_at=NULL WHERE institution_id=$1 AND id=ANY($2) AND chosen_proposal IS NOT NULL", [i, ids]);
  await owner.query("DELETE FROM procurement_proposal WHERE institution_id=$1 AND request_id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM procurement_request WHERE institution_id=$1 AND id=ANY($2)", [i, ids]);
  await Promise.all([db.end(), owner.end()]);
});

async function authorized(item: string) {
  const faculty = as.get("faculty")!, admin = as.get("admin")!, principal = as.get("principal")!;
  const request = await requestPurchase(faculty, { department: fixtures.department, item: `${item} ${tag}`, quantity: 2, purpose: "Teaching lab.", needed_by: date(20) });
  const cheap = await recordProposal(admin, { request, vendor: `Lab Supplies ${tag}`, amount: "120.00", delivery_days: 5 });
  await recordProposal(admin, { request, vendor: `Other Vendor ${tag}`, amount: "180.00", delivery_days: 3 });
  await advanceRequest(admin, { operation: "submit", request, recommendation: "Lowest price." });
  await advanceRequest(principal, { operation: "authorize", request, proposal: cheap, reason: "Within the lab's needs." });
  return request;
}

test("the office records the order it issued, the requester records the receipt, and the invoice shows beside them", async () => {
  const faculty = as.get("faculty")!, hod = as.get("hod")!, admin = as.get("admin")!, principal = as.get("principal")!;
  // Before authorization nothing can be ordered.
  const open = await requestPurchase(faculty, { department: fixtures.department, item: `Breadboards ${tag}`, quantity: 5, purpose: "Lab.", needed_by: date(10) });
  await rejects(() => recordOrder(admin, { request: open, reference: `PO-${tag}-0`, ordered_on: date(0) }), /authorized request/);

  const request = await authorized("Multimeters");
  const order = { request, reference: `po-${tag}-1`, ordered_on: date(0) };
  for (const alias of ["faculty", "hod", "principal", "student", "tenant", "outsider"]) await rejects(() => recordOrder(as.get(alias)!, order), /unavailable|out of date|can do this/);
  await rejects(() => recordOrder(admin, { ...order, ordered_on: date(2) }), /future/);
  await rejects(() => recordOrder(admin, { ...order, ordered_on: date(-3) }), /before the authorization/);
  await rejects(() => recordOrder(admin, { ...order, reference: "bad ref!" }));
  await rejects(() => recordReceipt(faculty, { request, received_on: date(0), note: "Two meters." }), /order before the receipt/);
  await recordOrder(admin, order);
  await rejects(() => recordOrder(admin, order), /already recorded/);
  const second = await authorized("Soldering stations");
  await rejects(() => recordOrder(admin, { ...order, request: second }), /already used/);

  // Only the requester or the office records the receipt; another teacher's or the HOD's attempt is refused.
  await rejects(() => recordReceipt(as.get("replacement")!, { request, received_on: date(0), note: "Two meters." }), /unavailable|out of date|can do this/);
  await rejects(() => recordReceipt(hod, { request, received_on: date(0), note: "Two meters." }), /unavailable|out of date|can do this/);
  await rejects(() => recordReceipt(principal, { request, received_on: date(0), note: "Two meters." }), /unavailable|out of date|can do this/);
  await rejects(() => recordReceipt(faculty, { request, received_on: date(1), note: "Two meters." }), /future/);
  await recordReceipt(faculty, { request, received_on: date(0), note: "Two meters, both working." });
  await rejects(() => recordReceipt(admin, { request, received_on: date(0), note: "Again." }), /already recorded/);

  // Payment is recorded on the finance invoice that bills the request; the request shows its state to the office and principal.
  await changeInvoice(admin, { operation: "record", vendor: `Lab Supplies ${tag}`, number: `INV-${tag}`, description: "Two multimeters.", amount: "120.00",
    invoiceDate: date(0), due: date(15), purchase: request });
  const seen = (await purchaseRequests(admin)).find(r => r.id === request)!;
  assert.equal(seen.order_reference, `PO-${tag}-1`);
  assert.equal(seen.ordered_on, date(0));
  assert.equal(seen.ordered_by, personas.admin[0]);
  assert.equal(seen.received_by, personas.faculty[0]);
  assert.equal(seen.received_note, "Two meters, both working.");
  assert.deepEqual(seen.invoice, { state: "awaiting_approval", invoice_number: `INV-${tag}` });
  assert.deepEqual((await purchaseRequests(principal)).find(r => r.id === request)?.invoice?.state, "awaiting_approval");
  const mine = (await purchaseRequests(faculty)).find(r => r.id === request)!;
  assert.equal(mine.order_reference, `PO-${tag}-1`, "the requester sees the order and receipt");
  assert.equal(mine.invoice, null, "invoices stay with the office and the principal");

  const { rows } = await owner.query("SELECT action,actor_id,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action IN ('procurement_request.ordered','procurement_request.received') ORDER BY id", [i, request]);
  assert.deepEqual(rows, [
    { action: "procurement_request.ordered", actor_id: admin.account, subject_id: faculty.account },
    { action: "procurement_request.received", actor_id: faculty.account, subject_id: faculty.account },
  ]);
  // The database keeps the order with an authorized request and the receipt after the order.
  await assert.rejects(owner.query("UPDATE procurement_request SET received_on=ordered_on-1 WHERE institution_id=$1 AND id=$2", [i, request]), /procurement_receipt_after_order/);
  await assert.rejects(owner.query("UPDATE procurement_request SET order_reference='X1',ordered_on=current_date,ordered_by=requested_by,ordered_at=now() WHERE institution_id=$1 AND id=$2", [i, open]), /procurement_order_authorized/);
});
