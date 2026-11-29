// covers: OP-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { addHolding, cancelHold, holdings, holds, issueLoan, loans, placeHold, renewLoan, returnLoan } from "../lib/operations";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
});
after(async () => {
  const books = "SELECT id FROM library_item WHERE institution_id=$1 AND title LIKE $2";
  await owner.query(`DELETE FROM library_hold WHERE institution_id=$1 AND book_id IN (${books})`, [i, `% ${tag}`]);
  await owner.query(`DELETE FROM custody_loan WHERE institution_id=$1 AND book_id IN (${books})`, [i, `% ${tag}`]);
  await owner.query("DELETE FROM library_item WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`]);
  await Promise.all([db.end(), owner.end()]);
});

test("members wait in order for a title with no free copy, and the office gives the copy to the earliest holder", async () => {
  const admin = as.get("admin")!, student = as.get("student")!, faculty = as.get("faculty")!, outsider = as.get("outsider")!;
  const book = await addHolding(admin, { title: `Power Electronics ${tag}`, author: "Fictional Author", copies: 1 });
  await rejects(() => placeHold(student, book), /on the shelf/);
  const loan = await issueLoan(admin, { item: book, kind: "book", borrower: student.account, due: day(7) });
  await rejects(() => placeHold(student, book), /already have/);
  await rejects(() => placeHold(admin, book));
  await rejects(() => placeHold({ ...as.get("tenant")!, role: "student" }, book));
  const first = await placeHold(faculty, book);
  await rejects(() => placeHold(faculty, book), /already waiting/);
  const second = await placeHold(outsider, book);
  assert.deepEqual((await holds(admin)).filter(h => h.title.includes(tag)).map(h => [h.member, h.position]), [["Riya Rao", 1], ["Neel Das", 2]]);
  assert.deepEqual((await holds(outsider)).filter(h => h.title.includes(tag)).map(h => h.id), [second], "a member sees only their own holds");
  assert.deepEqual(await holds({ ...as.get("tenant")!, role: "admin" }), []);
  const seen = (await holdings(outsider, tag))[0];
  assert.deepEqual([seen.waiting, seen.my_hold], [2, second]);
  // With someone waiting, the borrower cannot renew.
  assert.equal((await loans(student)).find(l => l.id === loan)?.renewable, false);
  await rejects(() => renewLoan(student, loan), /waiting/);
  await returnLoan(admin, { loan, condition: "good" });
  await rejects(() => issueLoan(admin, { item: book, kind: "book", borrower: outsider.account, due: day(7) }), /asked earlier/);
  await rejects(() => issueLoan(admin, { item: book, kind: "book", borrower: student.account, due: day(7) }), /asked earlier/);
  await rejects(() => cancelHold(faculty, second));
  const given = await issueLoan(admin, { item: book, kind: "book", borrower: faculty.account, due: day(7) });
  assert.deepEqual((await holds(admin)).filter(h => h.title.includes(tag)).map(h => [h.id, h.position]), [[second, 1]], "issuing fulfils the hold and moves the queue");
  await cancelHold(outsider, second);
  await rejects(() => cancelHold(outsider, second), /already closed/);
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3,$4) ORDER BY id", [i, first, second, given]);
  assert.deepEqual(rows.map(r => r.action), ["library.hold_placed", "library.hold_placed", "loan.issued_book", "library.hold_fulfilled", "library.hold_cancelled"]);
});

test("a borrower renews a book loan once by 14 days; others and overdue loans cannot", async () => {
  const admin = as.get("admin")!, student = as.get("student")!, faculty = as.get("faculty")!;
  const book = await addHolding(admin, { title: `Control Systems ${tag}`, author: "Fictional Author", copies: 2 });
  const loan = await issueLoan(admin, { item: book, kind: "book", borrower: student.account, due: day(5) });
  assert.equal((await loans(student)).find(l => l.id === loan)?.renewable, true);
  await rejects(() => renewLoan(faculty, loan));
  await rejects(() => renewLoan(admin, loan));
  await rejects(() => renewLoan({ ...as.get("tenant")!, role: "student" }, loan));
  await renewLoan(student, loan);
  assert.equal((await loans(student)).find(l => l.id === loan)?.due_on, day(19));
  await rejects(() => renewLoan(student, loan), /renewed once/);
  const late = await issueLoan(admin, { item: book, kind: "book", borrower: faculty.account, due: day(1) });
  await owner.query("UPDATE custody_loan SET due_on=current_date-3 WHERE institution_id=$1 AND id=$2", [i, late]);
  await rejects(() => renewLoan(faculty, late), /overdue/);
  assert.equal((await loans(faculty)).find(l => l.id === late)?.renewable, false);
  await returnLoan(admin, { loan, condition: "good" });
  await rejects(() => renewLoan(student, loan));
});
