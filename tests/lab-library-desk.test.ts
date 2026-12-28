// covers: AD-019, AD-025, AD-026
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { delegations, grantDelegation, hasDuty, myLabs, revokeDelegation } from "../lib/delegation";
import { addLabItem, closeMaintenance, deskBorrowers, equipmentPlacement, labDesk, libraryDeskLoans, placeEquipment, recordMaintenance } from "../lib/lab-desk";
import { applyImport, catalogueImports, discardImport, parseCatalogue, reviewImportRow, stageCatalogue } from "../lib/library-import";
import { addHolding, decideBooking, endorseBooking, holdings, issueLoan, requestBooking, returnLoan } from "../lib/operations";
import { changeLabInduction } from "../lib/lab-induction";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const labA = randomUUID(), labB = randomUUID(), scope1 = randomUUID(), scope2 = randomUUID();
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const audited = async (entity: string, action: string) =>
  Number((await owner.query("SELECT count(*) FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action=$3", [i, entity, action])).rows[0].count);
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const offset = 40 + Math.floor(Math.random() * 200);
const isbn = (n: number) => `97${String(offset).padStart(3, "0")}${tag.replace(/[^0-9]/g, "").padEnd(4, "7").slice(0, 4)}${String(n).padStart(4, "0")}`;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',30),($1,$4,$5,'room','Fictional block',30),
    ($1,$6,$7,'equipment','Fictional store',NULL),($1,$8,$9,'equipment','Fictional store',NULL)`,
  [i, labA, `Electronics lab ${tag}`, labB, `Physics lab ${tag}`, scope1, `Oscilloscope ${tag}`, scope2, `Spectrometer ${tag}`]);
});
after(async () => {
  const resources = [labA, labB, scope1, scope2, ...(await owner.query("SELECT equipment_id FROM lab_equipment WHERE institution_id=$1 AND lab_id=ANY($2)", [i, [labA, labB]])).rows.map(r => r.equipment_id)];
  const books = (await owner.query("SELECT id FROM library_item WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM custody_loan WHERE institution_id=$1 AND (resource_id=ANY($2) OR book_id=ANY($3))", [i, resources, books]);
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=ANY($2)", [i, resources]);
  await owner.query("DELETE FROM lab_induction WHERE institution_id=$1 AND room_id=ANY($2)", [i, [labA, labB]]);
  await owner.query("DELETE FROM lab_induction_policy WHERE institution_id=$1 AND room_id=ANY($2)", [i, [labA, labB]]);
  await owner.query("DELETE FROM lab_maintenance WHERE institution_id=$1 AND lab_id=ANY($2)", [i, [labA, labB]]);
  await owner.query("DELETE FROM lab_equipment WHERE institution_id=$1 AND (lab_id=ANY($2) OR equipment_id=ANY($2))", [i, resources]);
  await owner.query("DELETE FROM delegation WHERE institution_id=$1 AND reason LIKE $2", [i, `% ${tag}`]);
  const imports = (await owner.query("SELECT id FROM library_import WHERE institution_id=$1 AND source LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM library_import_row WHERE institution_id=$1 AND import_id=ANY($2)", [i, imports]);
  await owner.query("DELETE FROM library_import WHERE institution_id=$1 AND id=ANY($2)", [i, imports]);
  await owner.query("DELETE FROM library_item WHERE institution_id=$1 AND id=ANY($2)", [i, books]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, resources]);
  await Promise.all([db.end(), owner.end()]);
});

test("the library-desk duty lends holdings, book loans and catalogue loading; the office reviews a catalogue file and its duplicates before anything is added", async () => {
  const admin = as.get("admin")!, desk = as.get("faculty")!, student = as.get("student")!;
  const source = `District reading room ${tag}`;
  assert.equal(await hasDuty(desk, "library"), false);
  await rejects(() => addHolding(desk, { title: `Early ${tag}`, author: "Fictional", copies: 1 }), /unavailable|out of date|can do this/);
  await rejects(() => stageCatalogue(desk, { source, filename: "a.csv", text: "title,author\nA,B" }), /unavailable|out of date|can do this/);
  assert.deepEqual(await catalogueImports(desk), []);
  assert.deepEqual(await libraryDeskLoans(desk), []);
  await rejects(() => grantDelegation(admin, { duty: "lab", delegate: desk.account, days: 5, reason: `x ${tag}` }), /Choose the lab/);
  await rejects(() => grantDelegation(admin, { duty: "lab", delegate: desk.account, days: 5, reason: `x ${tag}`, lab: scope1 }), /Choose the lab/);
  await rejects(() => grantDelegation(admin, { duty: "library", delegate: student.account, days: 5, reason: `x ${tag}` }), /faculty member or department head/);
  await rejects(() => grantDelegation(admin, { duty: "shelving", delegate: desk.account, days: 5, reason: `x ${tag}` }));
  const duty = await grantDelegation(admin, { duty: "library", delegate: desk.account, days: 5, reason: `Librarian on leave ${tag}` });
  assert.equal(await hasDuty(desk, "library"), true);
  assert.equal(await hasDuty(as.get("replacement")!, "library"), false);
  assert.ok((await delegations(admin)).some(d => d.id === duty && d.duty === "library" && d.lab === null && d.active));

  // Holdings and book loans at the desk.
  const held = await addHolding(desk, { title: `Signals and Systems ${tag}`, author: "Fictional Author", copies: 2 });
  await owner.query("INSERT INTO library_item (institution_id,title,author,copies,isbn,created_by) VALUES ($1,$2,'Another Writer',3,$3,$4)",
    [i, `Network Theory ${tag}`, isbn(2), admin.account]);
  const due = day(7);
  await rejects(() => issueLoan(desk, { item: held, kind: "book", borrower: desk.account, due }), /unavailable|out of date|can do this/);
  await rejects(() => issueLoan(desk, { item: scope1, kind: "equipment", borrower: student.account, due }), /unavailable|out of date|can do this/);
  const loan = await issueLoan(desk, { item: held, kind: "book", borrower: student.account, due });
  assert.ok((await libraryDeskLoans(desk)).some(l => l.id === loan && l.borrower === personas.student[0] && !l.overdue));
  assert.ok((await deskBorrowers(desk)).some(p => p.id === student.account));
  assert.equal((await deskBorrowers(desk)).some(p => p.id === desk.account), false);
  assert.deepEqual(await deskBorrowers(student), []);
  await returnLoan(desk, { loan, condition: "good" });
  await rejects(() => returnLoan(desk, { loan, condition: "good" }), /already returned/);

  // A catalogue file with a problem is refused whole, with its line.
  assert.match(parseCatalogue("name,writer\nA,B").problems[0], /first line must name the columns/);
  assert.match(parseCatalogue("title,author,isbn,copies\nA,B,123,1").problems[0], /^Line 2: the ISBN/);
  assert.match(parseCatalogue("title,author,copies\nA,B,0").problems[0], /^Line 2: copies/);
  assert.match(parseCatalogue("title,author\n,B").problems[0], /^Line 2: the title/);
  await rejects(() => stageCatalogue(desk, { source, filename: "bad.csv", text: "title,author,isbn,copies\nGood,Writer,,1\nBad,Writer,12,1" }), /Line 3: the ISBN/);
  await rejects(() => stageCatalogue(desk, { source: "", filename: "a.csv", text: "title,author\nA,B" }));
  assert.equal(Number((await owner.query("SELECT count(*) FROM library_import WHERE institution_id=$1 AND source=$2", [i, source])).rows[0].count), 0);

  // A MARC-style file: new, already held by ISBN, already held by title and author, repeated line, new without ISBN.
  const file = [`245$a,100$a,020$a,copies`, `"Circuits, Volume One ${tag}",A. Writer,${isbn(1).slice(0, 3)}-${isbn(1).slice(3)},2`,
    `Network Theory (new edition) ${tag},Someone Else,${isbn(2)},4`, `signals and systems  ${tag},FICTIONAL AUTHOR,,1`,
    `Circuits Volume One ${tag},A Writer,${isbn(1)},1`, `Field Notes ${tag},B. Writer,,1`].join("\n");
  const staged = await stageCatalogue(desk, { source, filename: "district.csv", text: file });
  assert.deepEqual([staged.rows, staged.duplicates], [5, 3]);
  assert.equal(await audited(staged.id, "library.import_staged"), 1);
  const review = (await catalogueImports(desk)).find(f => f.id === staged.id)!;
  assert.equal(review.state, "review");
  assert.deepEqual(review.rows.map(r => [r.line, r.duplicate, r.action]),
    [[2, "none", "add"], [3, "holding", "skip"], [4, "holding", "skip"], [5, "file", "skip"], [6, "none", "add"]]);
  assert.equal(review.rows[0].isbn, isbn(1), "hyphens are removed from the ISBN");
  assert.equal(review.rows[1].match, `Network Theory ${tag}`);
  assert.equal(review.rows[2].match, `Signals and Systems ${tag}`);
  assert.equal((await holdings(student, `Circuits, Volume One ${tag}`)).length, 0, "nothing reaches the holdings before the office applies the file");

  // Only the office reviews and applies; choices must fit the duplicate check.
  await rejects(() => reviewImportRow(desk, { import: staged.id, line: 3, action: "add_copies" }), /unavailable|out of date|can do this/);
  await rejects(() => applyImport(desk, staged.id), /unavailable|out of date|can do this/);
  await rejects(() => applyImport({ ...admin, institution: fixtures.otherInstitution }, staged.id), /unavailable|out of date|can do this/);
  await rejects(() => reviewImportRow(admin, { import: staged.id, line: 4, action: "add" }), /already held/);
  await rejects(() => reviewImportRow(admin, { import: staged.id, line: 5, action: "add" }), /repeats an earlier line/);
  await rejects(() => reviewImportRow(admin, { import: staged.id, line: 2, action: "add_copies" }), /add or skip/);
  await rejects(() => reviewImportRow(admin, { import: staged.id, line: 99, action: "skip" }), /unavailable|out of date|can do this/);
  await reviewImportRow(admin, { import: staged.id, line: 3, action: "add_copies" });
  await reviewImportRow(admin, { import: staged.id, line: 6, action: "skip" });
  const done = await applyImport(admin, staged.id);
  assert.deepEqual(done, { added: 1, merged: 1, skipped: 3 });
  assert.equal(await audited(staged.id, "library.import_applied"), 1);
  const [circuits] = await holdings(student, `Circuits, Volume One ${tag}`);
  assert.deepEqual([circuits.copies, circuits.available], [2, 2]);
  assert.equal((await owner.query("SELECT isbn FROM library_item WHERE institution_id=$1 AND id=$2", [i, circuits.id])).rows[0].isbn, isbn(1));
  assert.equal((await holdings(student, `Network Theory ${tag}`))[0].copies, 7, "matched holding gains the file's copies");
  assert.equal((await holdings(student, `Signals and Systems ${tag}`))[0].copies, 2, "a skipped duplicate changes nothing");
  assert.equal((await holdings(student, `Field Notes ${tag}`)).length, 0);
  await rejects(() => applyImport(admin, staged.id), /already been applied/);
  await rejects(() => reviewImportRow(admin, { import: staged.id, line: 6, action: "add" }), /already been applied/);
  const applied = (await catalogueImports(admin)).find(f => f.id === staged.id)!;
  assert.deepEqual([applied.state, applied.added, applied.merged, applied.skipped, applied.decided_by, applied.rows.length], ["applied", 1, 1, 3, personas.admin[0], 0]);

  // Loading the same file again marks the new holding as held; discarding adds nothing.
  const again = await stageCatalogue(admin, { source, filename: "district.csv", text: file });
  assert.equal(again.duplicates, 4);
  await discardImport(admin, again.id);
  await rejects(() => discardImport(admin, again.id), /already been applied or discarded/);
  assert.equal((await holdings(student, `Field Notes ${tag}`)).length, 0);
  assert.deepEqual(await catalogueImports({ ...admin, institution: fixtures.otherInstitution }), []);

  // Revoking the duty ends the desk.
  await revokeDelegation(admin, duty);
  await rejects(() => addHolding(desk, { title: `Late ${tag}`, author: "Fictional", copies: 1 }), /unavailable|out of date|can do this/);
  await rejects(() => stageCatalogue(desk, { source, filename: "a.csv", text: file }), /unavailable|out of date|can do this/);
  assert.deepEqual(await catalogueImports(desk), []);
});

test("lab staff run only their own lab's inventory, maintenance, bookings and equipment loans, until the duty expires or is revoked", async () => {
  const admin = as.get("admin")!, staff = as.get("replacement")!, student = as.get("student")!, teacher = as.get("faculty")!;
  await placeEquipment(admin, { lab: labA, equipment: scope1 });
  await rejects(() => placeEquipment(admin, { lab: labA, equipment: scope1 }), /already in that lab/);
  await placeEquipment(admin, { lab: labB, equipment: scope2 });
  await rejects(() => placeEquipment(admin, { lab: scope1, equipment: scope2 }), /Choose a lab/);
  await rejects(() => placeEquipment(staff, { lab: labA, equipment: scope2 }), /unavailable|out of date|can do this/);
  await rejects(() => placeEquipment({ ...admin, institution: fixtures.otherInstitution }, { lab: labA, equipment: scope2 }), /unavailable|out of date|can do this/);
  assert.equal(await audited(scope1, "lab.equipment_placed"), 1);
  assert.equal((await equipmentPlacement(admin)).find(e => e.id === scope2)!.lab, `Physics lab ${tag}`);
  assert.deepEqual(await equipmentPlacement(staff), []);

  // Requests waiting in each lab, made before any duty exists.
  const slot = (n: number) => ({ start: `${day(offset)}T${String(9 + n).padStart(2, "0")}:00`, minutes: 60 });
  const inA = await requestBooking(student, { room: labA, purpose: `Project soldering ${tag}`, supervisor: teacher.account, ...slot(0) });
  const inB = await requestBooking(student, { room: labB, purpose: `Optics practice ${tag}`, supervisor: teacher.account, ...slot(1) });
  const ownRequest = await requestBooking(staff, { room: labA, purpose: `Staff prep ${tag}`, ...slot(2) });

  assert.deepEqual(await labDesk(staff), []);
  await rejects(() => recordMaintenance(staff, { equipment: scope1, kind: "service", note: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => decideBooking(staff, { booking: inA, decision: "approved", reason: "x" }), /unavailable|out of date|can do this/);
  const duty = await grantDelegation(admin, { duty: "lab", delegate: staff.account, days: 30, reason: `Electronics lab staff ${tag}`, lab: labA });
  assert.ok((await delegations(admin)).some(d => d.id === duty && d.lab === `Electronics lab ${tag}`));
  assert.deepEqual((await myLabs(staff)).map(l => l.id), [labA]);
  assert.equal(await hasDuty(staff, "library"), false, "a lab duty lends nothing at the library desk");

  // Inventory.
  const meter = await addLabItem(staff, { lab: labA, name: `Multimeter ${tag}` });
  await rejects(() => addLabItem(staff, { lab: labA, name: `Multimeter ${tag}` }), /already has an item/);
  await rejects(() => addLabItem(staff, { lab: labB, name: `Prism ${tag}` }), /unavailable|out of date|can do this/);
  await rejects(() => addLabItem(staff, { lab: labA, name: "x" }));
  let [view] = await labDesk(staff);
  assert.equal(view.id, labA);
  assert.deepEqual(view.items.map(x => [x.name, x.state]), [[`Multimeter ${tag}`, "available"], [`Oscilloscope ${tag}`, "available"]]);
  assert.deepEqual(view.staff, [personas.replacement[0]]);

  // Access: decide requests for this lab only, never one's own.
  assert.deepEqual(view.requests.map(r => r.id), [inA], "own requests and other labs' requests are not offered");
  await rejects(() => decideBooking(staff, { booking: inB, decision: "approved", reason: "Other lab" }), /unavailable|out of date|can do this/);
  await rejects(() => decideBooking(staff, { booking: ownRequest, decision: "approved", reason: "Own" }), /unavailable|out of date|can do this/);
  // Only the office assigns another room (OP-009); lab staff cannot move a request out of their lab.
  await rejects(() => decideBooking(staff, { booking: inA, decision: "approved", reason: "Move it", room: labB }), /unavailable|out of date|can do this/);
  // Lab staff keep the product's rules: the supervising teacher's endorsement, then a valid lab induction where required.
  await rejects(() => decideBooking(staff, { booking: inA, decision: "approved", reason: "Too early" }), /not endorsed this request yet/);
  await endorseBooking(teacher, { booking: inA, decision: "endorsed", reason: "I will supervise" });
  await changeLabInduction(admin, { operation: "lab-policy", room: labA, department: fixtures.department });
  await rejects(() => decideBooking(staff, { booking: inA, decision: "approved", reason: "No induction" }), /lab safety induction is required/);
  await changeLabInduction(admin, { operation: "lab-verify", room: labA, student: student.account, validThrough: day(offset + 30) });
  await decideBooking(staff, { booking: inA, decision: "approved", reason: "Bench 3 is free" });
  await rejects(() => decideBooking(staff, { booking: inA, decision: "declined", reason: "Again" }), /already decided/);
  assert.equal((await owner.query("SELECT state,decided_by FROM facility_booking WHERE institution_id=$1 AND id=$2", [i, inA])).rows[0].decided_by, staff.account);

  // Equipment loans for this lab only, never to oneself.
  const due = day(5);
  await rejects(() => issueLoan(staff, { item: scope2, kind: "equipment", borrower: student.account, due }), /unavailable|out of date|can do this/);
  await rejects(() => issueLoan(staff, { item: scope1, kind: "equipment", borrower: staff.account, due }), /unavailable|out of date|can do this/);
  const loan = await issueLoan(staff, { item: scope1, kind: "equipment", borrower: student.account, due });
  [view] = await labDesk(staff);
  assert.deepEqual(view.items.find(x => x.id === scope1)!.state, "on loan");
  assert.equal(view.items.find(x => x.id === scope1)!.borrower, personas.student[0]);
  await returnLoan(staff, { loan, condition: "damaged" });
  [view] = await labDesk(staff);
  assert.deepEqual([view.items.find(x => x.id === scope1)!.state, view.items.find(x => x.id === scope1)!.last_condition], ["out of service", "damaged"]);
  // A damaged return opens an out-of-service fault, recorded and audited like one reported at the desk; closing it lends the item again.
  const returnedFault = view.maintenance.find(m => m.equipment === `Oscilloscope ${tag}` && m.state === "open")!;
  assert.deepEqual([returnedFault.kind, returnedFault.out_of_service, returnedFault.recorded_by], ["fault", true, personas.replacement[0]]);
  assert.equal(await audited(returnedFault.id, "lab.maintenance_fault"), 1);
  await rejects(() => issueLoan(staff, { item: scope1, kind: "equipment", borrower: student.account, due }), /reported broken/);
  await closeMaintenance(staff, { record: returnedFault.id, outcome: "Probe tip replaced" });
  [view] = await labDesk(staff);
  assert.equal(view.items.find(x => x.id === scope1)!.state, "available");

  // Maintenance: a fault takes the item out of service until it is closed.
  await rejects(() => recordMaintenance(staff, { equipment: scope1, kind: "repainting", note: "x" }));
  await rejects(() => recordMaintenance(staff, { equipment: scope1, kind: "fault", note: " " }));
  await rejects(() => recordMaintenance(staff, { equipment: scope2, kind: "fault", note: "Other lab" }), /unavailable|out of date|can do this/);
  const fault = await recordMaintenance(staff, { equipment: scope1, kind: "fault", note: "Channel 2 dead after return", out_of_service: true });
  assert.equal(await audited(fault, "lab.maintenance_fault"), 1);
  await rejects(() => issueLoan(staff, { item: scope1, kind: "equipment", borrower: student.account, due }), /reported broken/);
  await rejects(() => issueLoan(admin, { item: scope1, kind: "equipment", borrower: student.account, due }), /reported broken/);
  [view] = await labDesk(staff);
  assert.equal(view.items.find(x => x.id === scope1)!.state, "out of service");
  assert.deepEqual(view.maintenance.filter(m => m.state === "open").map(m => [m.kind, m.state, m.out_of_service, m.equipment]), [["fault", "open", true, `Oscilloscope ${tag}`]]);
  await recordMaintenance(staff, { equipment: meter, kind: "calibration", note: "Yearly calibration" });
  await rejects(() => closeMaintenance(as.get("faculty")!, { record: fault, outcome: "x" }), /unavailable|out of date|can do this/);
  await closeMaintenance(staff, { record: fault, outcome: "Probe replaced" });
  await rejects(() => closeMaintenance(staff, { record: fault, outcome: "Again" }), /already closed/);
  assert.equal(await audited(fault, "lab.maintenance_closed"), 1);
  const second = await issueLoan(staff, { item: scope1, kind: "equipment", borrower: student.account, due });
  await returnLoan(staff, { loan: second, condition: "good" });

  // The office sees both labs; another member sees none.
  const office = await labDesk(admin);
  assert.deepEqual(office.filter(l => l.id === labA || l.id === labB).map(l => l.id).sort(), [labA, labB].sort());
  assert.deepEqual(await labDesk(student), []);
  assert.deepEqual(await labDesk(teacher), []);

  // Expiry ends it; a fresh duty revoked early ends it too.
  await owner.query("UPDATE delegation SET starts_at=now()-interval '40 days',expires_at=now()-interval '1 second' WHERE institution_id=$1 AND id=$2", [i, duty]);
  assert.deepEqual(await labDesk(staff), []);
  await rejects(() => recordMaintenance(staff, { equipment: scope1, kind: "service", note: "After expiry" }), /unavailable|out of date|can do this/);
  await rejects(() => decideBooking(staff, { booking: ownRequest, decision: "declined", reason: "x" }), /unavailable|out of date|can do this/);
  const fresh = await grantDelegation(admin, { duty: "lab", delegate: staff.account, days: 2, reason: `Short cover ${tag}`, lab: labA });
  assert.equal((await labDesk(staff)).length, 1);
  await revokeDelegation(admin, fresh);
  assert.deepEqual(await labDesk(staff), []);
  await rejects(() => issueLoan(staff, { item: scope1, kind: "equipment", borrower: student.account, due }), /unavailable|out of date|can do this/);
  await rejects(() => addLabItem(staff, { lab: labA, name: `Late ${tag}` }), /unavailable|out of date|can do this/);
});
