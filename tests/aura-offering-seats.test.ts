// covers: AGST-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { courseCatalog, seatsText, setOfferingSeats } from "../lib/catalog";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional courses only, removed in after(). Two courses match the same goal; one is full.
const tag = randomUUID().slice(0, 8), i = f.institution;
const ids = { full: randomUUID(), open: randomUUID(), fo: randomUUID(), oo: randomUUID(), other: randomUUID(), otherOffering: randomUUID() };
let admin: Scope, student: Scope, faculty: Scope;

before(async () => {
  [admin, student, faculty] = await Promise.all([actor("admin", "admin"), actor("student", "student"), actor("faculty", "faculty")]);
  const { rows: [otherSection] } = await owner.query("SELECT id FROM section WHERE institution_id=$1 LIMIT 1", [f.otherInstitution]);
  const { rows: [otherTerm] } = await owner.query("SELECT id FROM academic_term WHERE institution_id=$1 LIMIT 1", [f.otherInstitution]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4),($1,$5,$3,$6)",
    [i, ids.full, f.department, `Antenna Design ${tag}`, ids.open, `Antenna Measurement ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id,catalog_visible) VALUES ($1,$2,$3,$4,$5,true),($1,$6,$7,$4,$5,true)",
    [i, ids.fo, ids.full, f.section, f.term, ids.oo, ids.open]);
  // Another fictional student on the roster of the full course (not the student who searches).
  const { rows: students } = await owner.query("SELECT account_id FROM membership WHERE institution_id=$1 AND role='student' AND ended_at IS NULL AND account_id<>$2 ORDER BY account_id LIMIT 1", [i, student.account]);
  assert.equal(students.length, 1);
  for (const row of students) await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, ids.fo, row.account_id]);
  if (otherSection && otherTerm) {
    const { rows: [dept] } = await owner.query("SELECT id FROM department WHERE institution_id=$1 LIMIT 1", [f.otherInstitution]);
    await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [f.otherInstitution, ids.other, dept.id, `Westhaven Antennas ${tag}`]);
    await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id,catalog_visible) VALUES ($1,$2,$3,$4,$5,true)",
      [f.otherInstitution, ids.otherOffering, ids.other, otherSection.id, otherTerm.id]);
  }
});

after(async () => {
  await owner.query("DELETE FROM audit_event WHERE entity_id=ANY($1)", [[ids.fo, ids.oo, ids.otherOffering]]);
  await owner.query("DELETE FROM roster WHERE offering_id=ANY($1)", [[ids.fo, ids.oo]]);
  await owner.query("DELETE FROM offering WHERE id=ANY($1)", [[ids.fo, ids.oo, ids.otherOffering]]);
  await owner.query("DELETE FROM course WHERE id=ANY($1)", [[ids.full, ids.open, ids.other]]);
  await clearRuns([student]);
  await owner.end(); await db.end();
});

test("the office records seats per section; the catalog counts the roster and course discovery ranks open sections first", async () => {
  assert.equal(seatsText((await courseCatalog(student)).find(e => e.offering === ids.oo)!), "Seats not recorded");
  await setOfferingSeats(admin, { offering: ids.fo, seats: "1" });
  await setOfferingSeats(admin, { offering: ids.oo, seats: "30" });
  const entries = await courseCatalog(student);
  const full = entries.find(e => e.offering === ids.fo)!, open = entries.find(e => e.offering === ids.oo)!;
  assert.deepEqual([full.seat_limit, full.enrolled, seatsText(full)], [1, 1, "Full (1 seat)"]);
  assert.deepEqual([open.seat_limit, open.enrolled, seatsText(open)], [30, 0, "30 of 30 seats left"]);
  const { rows: [event] } = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id DESC LIMIT 1", [i, ids.fo]);
  assert.deepEqual(event, { action: "offering.seats", actor_id: admin.account });

  await clearRuns([student]);
  const run = await agentRun(student, await runAgent(student, "course-discovery", { goal: `antenna ${tag}` }));
  const best = (run?.preview?.sections ?? []).find(s => s.heading === "Best matches for your goal")!.items;
  // Both match equally; the course with seats left ranks above the full one, even though "Design" sorts first by name.
  assert.deepEqual(best.map(item => item.title), [`Antenna Measurement ${tag}`, `Antenna Design ${tag}`]);
  assert.match(best[0].detail, /Sections Section A \(30 of 30 seats left\)/);
  assert.match(best[1].detail, /Sections Section A \(Full \(1 seat\)\)/);

  // Clearing the limit is allowed and shows as not recorded again.
  await setOfferingSeats(admin, { offering: ids.oo, seats: "" });
  assert.equal(seatsText((await courseCatalog(student)).find(e => e.offering === ids.oo)!), "Seats not recorded");
});

test("only the office of the same college can record seats, with whole numbers from 1 to 1000", async () => {
  for (const who of [student, faculty]) await assert.rejects(() => setOfferingSeats(who, { offering: ids.oo, seats: "10" }), /unavailable|out of date|can do this/);
  await assert.rejects(() => setOfferingSeats({ ...admin, institution: f.otherInstitution }, { offering: ids.otherOffering, seats: "10" }), /unavailable|out of date|can do this/);
  await assert.rejects(() => setOfferingSeats(admin, { offering: ids.otherOffering, seats: "10" }), /offering is unavailable/);
  for (const seats of ["0", "-3", "1001", "2.5", "many"]) await assert.rejects(() => setOfferingSeats(admin, { offering: ids.fo, seats }), seats);
  assert.equal((await courseCatalog(admin)).find(e => e.offering === ids.fo)?.seat_limit, 1, "refused changes leave the record as it was");
});
