// covers: AD-028
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { recordOutcome, saveApplication, trackListing } from "../lib/careers";
import { changeEmployer, employerOutcomeTotals, linkableDrives, placementEmployers } from "../lib/placement-employers";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const listings: string[] = [randomUUID(), randomUUID(), randomUUID()];
after(async () => {
  await owner.query("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=ANY($2)", [f.institution, listings]);
  await owner.query("DELETE FROM placement_drive_employer WHERE institution_id=$1 AND listing_id=ANY($2)", [f.institution, listings]);
  await owner.query("DELETE FROM placement_employer WHERE institution_id=$1 AND name LIKE $2", [f.institution, `%${tag}`]);
  await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)", [f.institution, listings]);
  await Promise.all([owner.end(), db.end()]);
});
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});

test("AD-028: the office keeps employer records linked to placement drives; contacts stay with the office and outcomes are counted per employer", async () => {
  const [office, principal, student, outsider, faculty, hod] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"), actor("student", "student"),
    actor("outsider", "student"), actor("faculty", "faculty"), actor("hod", "hod")]);
  const elsewhere = { ...office, institution: f.otherInstitution };
  for (const [index, kind] of ["placement", "placement", "internship"].entries())
    await owner.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by)
      VALUES ($1,$2,$3,$4,'Fictional sponsor','Final-year students','https://example.org/fictional',current_date+20,$5)`,
    [f.institution, listings[index], kind, `Fictional drive ${index + 1} ${tag}`, office.account]);

  // Records: the office only, validated.
  const employer = { operation: "create", name: `Fictional Circuits Ltd ${tag}`, sector: "Electronics manufacturing", contactName: "Fictional Recruiter",
    contactEmail: "recruiter@circuits.example.invalid", contactPhone: "+91 80000 00000" };
  for (const who of [principal, student, faculty, hod]) await assert.rejects(() => changeEmployer(who, employer), /unavailable/);
  await assert.rejects(() => changeEmployer(elsewhere, employer), /unavailable/);
  for (const bad of [{ contactEmail: "not-an-email" }, { contactPhone: "12ab" }, { name: "" }, { sector: "x".repeat(81) }])
    await assert.rejects(() => changeEmployer(office, { ...employer, ...bad }), { name: "ZodError" });
  const id = await changeEmployer(office, employer);
  await assert.rejects(() => changeEmployer(office, { ...employer, name: employer.name.toUpperCase() }), /already recorded/);
  const other = await changeEmployer(office, { ...employer, name: `Fictional Motors ${tag}`, contactPhone: "" });

  // Links: one employer per placement drive, relinkable; other listing kinds refused.
  await assert.rejects(() => changeEmployer(office, { operation: "link", employer: id, listing: listings[2] }), /current placement drive/);
  await assert.rejects(() => changeEmployer(principal, { operation: "link", employer: id, listing: listings[0] }), /unavailable/);
  await changeEmployer(office, { operation: "link", employer: other, listing: listings[0] });
  await changeEmployer(office, { operation: "link", employer: id, listing: listings[0] });
  await changeEmployer(office, { operation: "link", employer: id, listing: listings[1] });
  const drives = (await linkableDrives(office)).filter(d => listings.includes(d.id));
  assert.deepEqual(drives.map(d => d.employer_id), [id, id], "both drives now link to the first employer; the internship is not listed");
  assert.deepEqual(await linkableDrives(principal), []);

  // Outcomes come from the applications and the outcomes the office records on those drives.
  for (const who of [student, outsider]) {
    await trackListing(who, listings[0]);
    await saveApplication(who, { listing: listings[0], statement: "Fictional statement of interest.", submit: true });
  }
  await recordOutcome(office, { listing: listings[0], student: student.account, outcome: "shortlisted", note: "Cleared the fictional aptitude round." });
  await recordOutcome(office, { listing: listings[0], student: student.account, outcome: "offered", note: "Fictional offer recorded." });
  await recordOutcome(office, { listing: listings[0], student: outsider.account, outcome: "rejected", note: "Fictional interview outcome." });
  await trackListing(student, listings[1]);
  const mine = async (who: Scope) => (await placementEmployers(who)).filter(e => e.name.endsWith(tag));
  const seen = await mine(office);
  assert.deepEqual(seen.map(e => [e.name, e.applicants, e.shortlisted, e.offers, e.drives.length]),
    [[employer.name, 2, 1, 1, 2], [`Fictional Motors ${tag}`, 0, 0, 0, 0]], "a saved but unsent application does not count");
  assert.deepEqual([seen[0].contact_email, seen[0].contact_phone, seen[1].contact_phone], [employer.contactEmail, employer.contactPhone, null]);
  const principalView = await mine(principal);
  assert.deepEqual(principalView.map(e => [e.name, e.offers]), [[employer.name, 1], [`Fictional Motors ${tag}`, 0]]);
  for (const row of principalView) for (const key of ["contact_name", "contact_email", "contact_phone"]) assert.equal(key in row, false, "the principal never receives contact details");
  for (const who of [student, faculty, hod, elsewhere]) assert.deepEqual(await mine(who), []);
  assert.ok((await employerOutcomeTotals(principal))!.offers >= 1);
  assert.equal(await employerOutcomeTotals(student), null);

  // Updates and archiving.
  await changeEmployer(office, { operation: "update", employer: id, sector: "Electronics", contactName: "Fictional Lead", contactEmail: "lead@circuits.example.invalid", contactPhone: "" });
  assert.deepEqual((await mine(office)).map(e => [e.sector, e.contact_name, e.contact_phone])[0], ["Electronics", "Fictional Lead", null]);
  await changeEmployer(office, { operation: "archive", employer: other });
  await assert.rejects(() => changeEmployer(office, { operation: "link", employer: other, listing: listings[1] }), /unavailable or archived/);
  await assert.rejects(() => changeEmployer(office, { operation: "archive", employer: other }), /unavailable or archived/);
  assert.deepEqual((await mine(office)).map(e => e.name), [employer.name]);

  const { rows: events } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2) AND action LIKE 'employer.%' ORDER BY id",
    [f.institution, [id, other, ...listings]]);
  assert.deepEqual(events.map(e => e.action), ["employer.recorded", "employer.recorded", "employer.drive_linked", "employer.drive_linked", "employer.drive_linked",
    "employer.updated", "employer.archived"]);
});
