// covers: AGST-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { courseCatalog, setCourseDetails } from "../lib/catalog";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional courses only, removed in after().
const tag = randomUUID().slice(0, 8), i = f.institution;
const ids = { a: randomUUID(), b: randomUUID(), ao: randomUUID(), bo: randomUUID(), other: randomUUID() };
let admin: Scope, student: Scope, faculty: Scope;

before(async () => {
  [admin, student, faculty] = await Promise.all([actor("admin", "admin"), actor("student", "student"), actor("faculty", "faculty")]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4),($1,$5,$3,$6),($7,$8,$3,$9)",
    [i, ids.a, f.department, `Power Electronics ${tag}`, ids.b, `Power Systems Lab ${tag}`, f.otherInstitution, ids.other, `Westhaven Circuits ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id,catalog_visible) VALUES ($1,$2,$3,$4,$5,true),($1,$6,$7,$4,$5,true)",
    [i, ids.ao, ids.a, f.section, f.term, ids.bo, ids.b]);
});

after(async () => {
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [i, [ids.a, ids.b]]);
  await owner.query("DELETE FROM course_prerequisite WHERE course_id=ANY($1) OR prerequisite_id=ANY($1)", [[ids.a, ids.b, f.course]]);
  await owner.query("UPDATE course SET credits=NULL WHERE institution_id=$1 AND id=$2", [i, f.course]);
  await owner.query("DELETE FROM offering WHERE id=ANY($1)", [[ids.ao, ids.bo]]);
  await owner.query("DELETE FROM course WHERE id=ANY($1)", [[ids.a, ids.b, ids.other]]);
  await clearRuns([student]);
  await owner.end(); await db.end();
});

test("the office records credits and prerequisites, and course discovery shows and ranks by them", async () => {
  await setCourseDetails(admin, { course: ids.a, credits: "4", prerequisites: [f.course] });
  await setCourseDetails(admin, { course: ids.b, credits: "1.5", prerequisites: [ids.a] });
  const entry = (await courseCatalog(student)).find(e => e.course_id === ids.a);
  assert.equal(Number(entry?.credits), 4);
  assert.deepEqual(entry?.prerequisites, ["Introduction to Programming"]);
  const { rows: [event] } = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, ids.a]);
  assert.deepEqual(event, { action: "course.details", actor_id: admin.account });

  await clearRuns([student]);
  const run = await agentRun(student, await runAgent(student, "course-discovery", { goal: `power ${tag}` }));
  const best = (run?.preview?.sections ?? []).find(s => s.heading === "Best matches for your goal")!.items;
  // Both match the goal; the one whose prerequisite the student is taking ranks first.
  assert.deepEqual(best.map(item => item.title), [`Power Electronics ${tag}`, `Power Systems Lab ${tag}`]);
  assert.match(best[0].detail, /4 credits · .* · Prerequisites: Introduction to Programming \(you take this\)/);
  assert.match(best[1].detail, /1\.5 credits · .* · Prerequisites: Power Electronics .* · Check with the department that you have completed Power Electronics/);

  // Clearing credits and prerequisites is recorded too.
  await setCourseDetails(admin, { course: ids.b, credits: "", prerequisites: [] });
  const cleared = (await courseCatalog(student)).find(e => e.course_id === ids.b);
  assert.equal(cleared?.credits, null);
  assert.deepEqual(cleared?.prerequisites, []);
});

test("only the office of the same college can record course details, with valid values", async () => {
  for (const who of [student, faculty]) await assert.rejects(() => setCourseDetails(who, { course: ids.a, credits: "3", prerequisites: [] }), /unavailable|out of date|can do this/);
  // An admin scope for a college the account has no post in.
  await assert.rejects(() => setCourseDetails({ ...admin, institution: f.otherInstitution }, { course: ids.other, credits: "3", prerequisites: [] }), /unavailable|out of date|can do this/);
  await assert.rejects(() => setCourseDetails(admin, { course: ids.other, credits: "3", prerequisites: [] }), /course is unavailable/);
  await assert.rejects(() => setCourseDetails(admin, { course: ids.a, credits: "3", prerequisites: [ids.other] }), /prerequisite course is unavailable/);
  await assert.rejects(() => setCourseDetails(admin, { course: ids.a, credits: "3", prerequisites: [ids.a] }), /own prerequisite/);
  for (const credits of ["0", "-1", "41", "2.3", "many"]) await assert.rejects(() => setCourseDetails(admin, { course: ids.a, credits, prerequisites: [] }), credits);
  const entry = (await courseCatalog(admin)).find(e => e.course_id === ids.a);
  assert.equal(Number(entry?.credits), 4, "refused changes leave the record as it was");
  assert.deepEqual(entry?.prerequisites, ["Introduction to Programming"]);
});
