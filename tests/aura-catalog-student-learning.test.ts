// covers: AGST-002, AGST-003, AGST-004, AGST-005, AGST-006, AGST-007, AGST-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, catalogFor, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import type { AgentPreview } from "../lib/aura/catalog/types";
import { fixtures } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, assertWrittenFromSources, clearRuns, fixtureModel, owner, withTestModel } from "./aura-catalog-support";

// Fictional records only, tagged so they can be found and removed.
const f = fixtures, i = f.institution, tag = randomUUID().slice(0, 8);
const ids = {
  room: randomUUID(), r1: randomUUID(), r2: randomUUID(), r3: randomUUID(), r4: randomUUID(), a1: randomUUID(), a2: randomUUID(), c1: randomUUID(), c2: randomUUID(),
  e1: randomUUID(), e2: randomUUID(), quiz: randomUUID(), o1: randomUUID(), o2: randomUUID(), o3: randomUUID(), o4: randomUUID(), o5: randomUUID(),
  k1: randomUUID(), k2: randomUUID(), k3: randomUUID(), k1o: randomUUID(), k2o: randomUUID(), k3o: randomUUID(), goal: randomUUID(), cert1: randomUUID(), cert2: randomUUID(),
};
let student: Scope, outsider: Scope, tenant: Scope, faculty: Scope, replacement: Scope, admin: Scope;
let planCreated = false;
const blocks: string[] = [];

const items = (preview: AgentPreview | null | undefined, heading?: string) =>
  (preview?.sections ?? []).filter(section => !heading || section.heading === heading).flatMap(section => section.items);
const titles = (preview: AgentPreview | null | undefined, heading?: string) => items(preview, heading).map(item => item.title);
const everything = (preview: AgentPreview | null | undefined) => JSON.stringify(preview ?? {});
function wellFormed(preview: AgentPreview | null | undefined) {
  assert.ok(preview);
  for (const item of items(preview)) {
    assert.ok(item.source, `${item.title} has a source`);
    assert.ok(!item.href || (item.href.startsWith("/") && !item.href.includes("institution=")), `${item.title} has an in-app link without the workspace query`);
  }
}

before(async () => {
  [student, outsider, tenant, faculty, replacement, admin] = await Promise.all([actor("student", "student"), actor("outsider", "student"),
    actor("tenant", "student", f.otherInstitution), actor("faculty", "faculty"), actor("replacement", "faculty"), actor("admin", "admin")]);
  const q = (sql: string, values: unknown[]) => owner.query(sql, values);
  // Course materials: two live in Asha's course, one withdrawn, one in Section B only.
  for (const [id, offering, title, mime, body, note, withdrawn] of [
    [ids.r1, f.offering, `Recursion basics ${tag}`, "text/plain", "Recursion is when a function calls itself. Every recursive function needs a base case that stops it.", "Read before lab 3", false],
    [ids.r2, f.offering, `Loops worksheet ${tag}`, "application/pdf", "%PDF-1.4 fictional", null, false],
    [ids.r3, f.offering, `Withdrawn recursion notes ${tag}`, "text/plain", "Old recursion notes", null, true],
    [ids.r4, f.otherOffering, `Recursion for section B ${tag}`, "text/plain", "Section B recursion notes", null, false],
  ] as const) {
    await q(`INSERT INTO course_resource (institution_id,id,offering_id,title,created_by,withdrawn_at) VALUES ($1,$2,$3,$4,$5,$6)`, [i, id, offering, title, faculty.account, withdrawn ? new Date() : null]);
    await q(`INSERT INTO course_resource_version (institution_id,resource_id,version,filename,mime,bytes,note,uploaded_by) VALUES ($1,$2,1,$3,$4,$5,$6,$7)`,
      [i, id, `${title.split(" ")[0].toLowerCase()}.txt`, mime, Buffer.from(body), note, faculty.account]);
  }
  if (!(await q("SELECT 1 FROM course_plan WHERE institution_id=$1 AND offering_id=$2", [i, f.offering])).rowCount) {
    planCreated = true;
    await q(`INSERT INTO course_plan (institution_id,offering_id,state,decided_by,decided_at,decision_reason) VALUES ($1,$2,'approved',$3,now(),'Fictional approval')`,
      [i, f.offering, (await actor("hod", "hod")).account]);
    await q("INSERT INTO course_plan_item (institution_id,offering_id,sequence,topic) VALUES ($1,$2,1,'Recursion and base cases'),($1,$2,2,'Loops and iteration')", [i, f.offering]);
  }
  // Assignments: one open in Asha's course with a rubric, one in Section B.
  await q(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at) VALUES
    ($1,$2,$3,$4,$5,now()+interval '5 days',10,now()),($1,$6,$7,$8,'Section B only work.',now()+interval '5 days',10,now())`,
  [i, ids.a1, f.offering, `Factorial lab ${tag}`, "Write a recursive factorial function.\nExplain the base case in two sentences.\n- Include three test cases", ids.a2, f.otherOffering, `Section B lab ${tag}`]);
  await q(`INSERT INTO rubric_criterion (institution_id,id,assignment_id,position,name,points,descriptor) VALUES
    ($1,$2,$4,1,'Correctness',6,'The function returns the right factorial for every test case'),($1,$3,$4,2,'Explanation',4,'A clear description of the base case')`, [i, ids.c1, ids.c2, ids.a1]);
  // Published exams: Asha's section in five days, Section B in six.
  await q("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional exam block',60)", [i, ids.room, `Exam hall ${tag}`]);
  for (const [id, offering, section, days, title] of [[ids.e1, f.offering, f.section, "5 days 3 hours 7 minutes", `Fictional CIE ${tag}`], [ids.e2, f.otherOffering, f.otherSection, "6 days 3 hours 7 minutes", `Section B CIE ${tag}`]]) {
    await q(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
      VALUES ($1,$2,$3,$4,'internal',$5,tstzrange(now()+$6::interval,now()+$6::interval+interval '1 hour'),$7,$8,'published',$9,now())`,
    [i, id, offering, section, title, days, ids.room, replacement.account, admin.account]);
  }
  await q("INSERT INTO practice_quiz (institution_id,id,offering_id,author_id,title,published_at) VALUES ($1,$2,$3,$4,$5,now())", [i, ids.quiz, f.offering, faculty.account, `Recursion quiz ${tag}`]);
  await q("INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation) VALUES ($1,$2,1,'What stops recursion?',$3,0,'The base case.')",
    [i, ids.quiz, ["A base case", "A loop"]]);
  // Verified openings: open to Asha, limited to another department, another college, withdrawn, and a hackathon.
  const listing = `INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by,department_id,withdrawn_at,withdrawn_by,withdrawal_reason)
    VALUES ($1,$2,$3,$4,'Fictional Circuits',$5,'https://example.org/fictional',current_date+$6::int,$7,$8,$9,
      CASE WHEN $9::timestamptz IS NOT NULL THEN $7 END,CASE WHEN $9::timestamptz IS NOT NULL THEN 'Fictional withdrawal' END)`;
  await q(listing, [i, ids.o1, "internship", `Embedded systems intern ${tag}`, "Open to students who know C programming", 10, admin.account, null, null]);
  await q(listing, [i, ids.o2, "internship", `Mechanical design intern ${tag}`, "Mechanical students", 8, admin.account, f.otherDepartment, null]);
  await q(listing, [f.otherInstitution, ids.o3, "internship", `Westhaven embedded intern ${tag}`, "Westhaven students", 9, admin.account, null, null]);
  await q(listing, [i, ids.o4, "internship", `Withdrawn embedded intern ${tag}`, "Anyone", 9, admin.account, null, new Date()]);
  await q(listing, [i, ids.o5, "hackathon", `Embedded hack ${tag}`, "Anyone", 12, admin.account, null, null]);
  // Catalog: a listed course, a hidden one, and one at another college.
  await q("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4),($1,$5,$3,$6),($7,$8,$3,$9)",
    [i, ids.k1, f.department, `Signal Processing ${tag}`, ids.k2, `Hidden Signal Lab ${tag}`, f.otherInstitution, ids.k3, `Westhaven Signal Systems ${tag}`]);
  await q(`INSERT INTO offering (institution_id,id,course_id,section_id,term_id,catalog_visible) VALUES ($1,$2,$3,$4,$5,true),($1,$6,$7,$4,$5,false),($8,$9,$10,$4,$5,true)`,
    [i, ids.k1o, ids.k1, f.section, f.term, ids.k2o, ids.k2, f.otherInstitution, ids.k3o, ids.k3]);
  // Career evidence: Asha's goal, an issued certificate and a tracked hackathon; the outsider's own certificate.
  await q("INSERT INTO learning_goal (institution_id,id,student_id,title) VALUES ($1,$2,$3,'Fictional goal: work on embedded systems')", [i, ids.goal, student.account]);
  await q(`INSERT INTO certificate (institution_id,id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code) VALUES
    ($1,$2,$3,'results','Fictional results','[]','issued',$5,$5,now(),$7),($1,$4,$6,'attendance','Fictional attendance','[]','issued',$5,$5,now(),$8)`,
  [i, ids.cert1, student.account, ids.cert2, admin.account, outsider.account, ...[ids.cert1, ids.cert2].map(id => id.replaceAll("-", "").slice(0, 12).toUpperCase())]);
  await q("INSERT INTO opportunity_application (institution_id,listing_id,student_id) VALUES ($1,$2,$3)", [i, ids.o5, student.account]);
});

after(async () => {
  const q = (sql: string, values: unknown[]) => owner.query(sql, values);
  try {
    await q("DELETE FROM study_block WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, blocks]);
    await q("DELETE FROM opportunity_application WHERE listing_id=ANY($1)", [[ids.o1, ids.o2, ids.o3, ids.o4, ids.o5]]);
    await q("DELETE FROM opportunity_listing WHERE id=ANY($1)", [[ids.o1, ids.o2, ids.o3, ids.o4, ids.o5]]);
    await q("DELETE FROM certificate WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.cert1, ids.cert2]]);
    await q("DELETE FROM learning_goal WHERE institution_id=$1 AND id=$2", [i, ids.goal]);
    await q("DELETE FROM offering WHERE id=ANY($1)", [[ids.k1o, ids.k2o, ids.k3o]]);
    await q("DELETE FROM course WHERE id=ANY($1)", [[ids.k1, ids.k2, ids.k3]]);
    await q("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2", [i, ids.quiz]);
    await q("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [i, ids.quiz]);
    await q("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [i, ids.quiz]);
    await q("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.e1, ids.e2]]);
    await q("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, ids.room]);
    await q("DELETE FROM rubric_criterion WHERE institution_id=$1 AND assignment_id=$2", [i, ids.a1]);
    await q("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.a1, ids.a2]]);
    if (planCreated) {
      await q("DELETE FROM course_plan_item WHERE institution_id=$1 AND offering_id=$2", [i, f.offering]);
      await q("DELETE FROM course_plan WHERE institution_id=$1 AND offering_id=$2", [i, f.offering]);
    }
    const resources = [ids.r1, ids.r2, ids.r3, ids.r4];
    await q("DELETE FROM learning_bookmark WHERE institution_id=$1 AND resource_id=ANY($2)", [i, resources]);
    await q("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=ANY($2)", [i, resources]);
    await q("DELETE FROM course_resource WHERE institution_id=$1 AND id=ANY($2)", [i, resources]);
    await clearRuns([student, outsider, tenant, faculty]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

test("the seven learning and career agents are listed for students only", async () => {
  const keys = ["learning-assistant", "assignment-preparation", "exam-preparation", "course-discovery", "internship-discovery", "career-pathway", "application-preparation"];
  assert.deepEqual(catalogFor("student").filter(agent => keys.includes(agent.key)).map(agent => agent.id),
    ["AGST-002", "AGST-003", "AGST-004", "AGST-005", "AGST-006", "AGST-007", "AGST-008"]);
  for (const role of ["faculty", "hod", "admin", "principal"] as const) assert.ok(!catalogFor(role).some(agent => keys.includes(agent.key)), role);
  await clearRuns([faculty]);
  for (const key of keys) await assert.rejects(() => runAgent(faculty, key, {}), /unavailable/, key);
});

test("learning assistant lists only approved materials of the student's own course and explains only through a model", async () => {
  await clearRuns([student, outsider, tenant]);
  const input = { course: f.offering, topic: "recursion", question: "What is a base case?" };
  const id = await runAgent(student, "learning-assistant", input);
  const run = await agentRun(student, id);
  wellFormed(run?.preview);
  assert.equal(run?.state, "answered");
  assert.equal(run?.mode, "model_unavailable");
  assert.equal(run?.model_calls, 0);
  assert.deepEqual(run?.tools, ["list_my_courses", "list_course_materials", "read_course_topics", "read_material_text"]);
  assert.match(run!.preview!.needsModel!, /approved AI model/);
  assert.equal(run?.preview?.generated, undefined);
  const found = titles(run?.preview, "Approved materials for this topic");
  assert.ok(found.includes(`Recursion basics ${tag}`));
  assert.ok(!everything(run?.preview).includes(`Withdrawn recursion notes ${tag}`), "withdrawn materials are not listed");
  assert.ok(!everything(run?.preview).includes(`Recursion for section B ${tag}`), "another section's materials are not listed");
  assert.ok(titles(run?.preview, "Other materials in this course").includes(`Loops worksheet ${tag}`));
  if (planCreated) assert.ok(titles(run?.preview, "Approved course topics").includes("Recursion and base cases"));

  const listOnly = await agentRun(student, await runAgent(student, "learning-assistant", { course: f.offering }));
  assert.equal(listOnly?.preview?.needsModel, undefined, "listing materials needs no model");
  assert.deepEqual(listOnly?.tools, ["list_my_courses", "list_course_materials", "read_course_topics"]);

  await assert.rejects(() => runAgent(student, "learning-assistant", { course: f.otherOffering, topic: "recursion" }), /current courses/);
  await assert.rejects(() => runAgent(outsider, "learning-assistant", { course: f.offering, topic: "recursion" }), /current courses/);
  const elsewhere = await agentRun(tenant, await runAgent(tenant, "learning-assistant", { course: f.offering, topic: "recursion" }));
  assert.ok(!everything(elsewhere?.preview).includes(tag), "another college's student sees none of these materials");
  assert.equal(await agentRun(outsider, id), null);

  const model = fixtureModel();
  const generated = await agentRun(student, await runAgent(student, "learning-assistant", input, { model }));
  assert.equal(model.requests.length, 1);
  assert.equal(generated?.model_calls, 1);
  assert.equal(generated?.mode, "model");
  assert.match(generated!.preview!.generated!.text, /^Fixture summary of Recursion basics/);
  assert.equal(generated?.preview?.needsModel, undefined);
  const supplied = model.requests[0].materials;
  assert.ok(supplied.every(item => [ids.r1, ids.r2, `topics-${f.offering}`].includes(item.id)), "only approved materials of the course are supplied");
  assert.match(supplied.find(item => item.id === ids.r1)!.text, /calls itself/, "the text of a published text file is supplied");
  assert.ok(!JSON.stringify(model.requests).includes("Asha Sen") && !JSON.stringify(model.requests).includes("Riya Rao"), "no names reach the model");
  // The deployment's own switch (environment only) selects the model: here the deterministic test model.
  assertWrittenFromSources(await withTestModel(async () => agentRun(student, await runAgent(student, "learning-assistant", input))));

  const liar = fixtureModel(() => ({ text: "Made-up explanation.", citations: ["not-a-material"] }));
  const refused = await agentRun(student, await runAgent(student, "learning-assistant", input, { model: liar }));
  assert.equal(liar.requests.length, 1);
  assert.equal(refused?.preview?.generated, undefined, "a passage citing an unknown material is not shown");
  assert.match(refused!.preview!.needsModel!, /approved AI model/);
});

test("assignment preparation builds a checklist from the open assignment and reviews a draft only through a model", async () => {
  await clearRuns([student, outsider, tenant]);
  const id = await runAgent(student, "assignment-preparation", { assignment: ids.a1 });
  const run = await agentRun(student, id);
  wellFormed(run?.preview);
  assert.equal(run?.state, "answered");
  assert.deepEqual(run?.tools, ["list_my_assignments", "read_assignment", "read_rubric", "read_own_submission", "list_assignment_files"]);
  assert.deepEqual(titles(run?.preview, "Checklist from the instructions"),
    ["Write a recursive factorial function.", "Explain the base case in two sentences.", "Include three test cases"]);
  assert.deepEqual(titles(run?.preview, "How it will be marked"), ["Correctness · 6 points", "Explanation · 4 points", "Marked out of 10"]);
  assert.ok(titles(run?.preview, "Deadline and submission rules").some(title => title.startsWith("Due ")));
  assert.deepEqual(titles(run?.preview, "Your submission"), ["Not submitted yet"]);
  assert.equal(items(run?.preview, "Your submission")[0].href, `/assignments/${ids.a1}`);
  assert.equal(run?.preview?.needsModel, undefined, "a checklist needs no model");
  assert.equal(run?.draft, null, "the agent never prepares a submission");

  await assert.rejects(() => runAgent(student, "assignment-preparation", { assignment: ids.a2 }), /open assignments/);
  await assert.rejects(() => runAgent(outsider, "assignment-preparation", { assignment: ids.a1 }), /open assignments/);
  const outsiderDefault = await agentRun(outsider, await runAgent(outsider, "assignment-preparation", {}));
  assert.ok(!everything(outsiderDefault?.preview).includes(`Factorial lab ${tag}`));
  await assert.rejects(() => runAgent(tenant, "assignment-preparation", { assignment: ids.a1 }), /open assignments/);

  const draft = "My factorial function calls itself until n is 1, which is the base case. Tests: 0, 1 and 5.";
  const offline = await agentRun(student, await runAgent(student, "assignment-preparation", { assignment: ids.a1, draft }));
  assert.equal(offline?.model_calls, 0);
  assert.match(offline!.preview!.needsModel!, /approved AI model/);
  const check = items(offline?.preview, "Quick check of your draft");
  assert.equal(check[0].title, "19 words");
  assert.match(check.find(item => item.title === "Explanation")!.detail, /mentions/);
  assert.equal(Number((await owner.query("SELECT count(*) FROM submission WHERE institution_id=$1 AND assignment_id=$2", [i, ids.a1])).rows[0].count), 0, "nothing is submitted");

  const model = fixtureModel();
  const reviewed = await agentRun(student, await runAgent(student, "assignment-preparation", { assignment: ids.a1, draft }, { model }));
  assert.equal(model.requests.length, 1);
  assert.equal(reviewed?.model_calls, 1);
  assert.match(reviewed!.preview!.generated!.text, /^Fixture summary of Instructions: Factorial lab/);
  assert.deepEqual(model.requests[0].materials.map(item => item.id), [ids.a1, ids.c1, ids.c2, "your-draft"], "only the instructions, rubric and own draft are supplied");
  assert.ok(!JSON.stringify(model.requests).includes("Asha Sen"));
  const liar = fixtureModel(() => ({ text: "Looks perfect.", citations: [ids.a2] }));
  assertWrittenFromSources(await withTestModel(async () => agentRun(student, await runAgent(student, "assignment-preparation", { assignment: ids.a1, draft }))));
  const refused = await agentRun(student, await runAgent(student, "assignment-preparation", { assignment: ids.a1, draft }, { model: liar }));
  assert.equal(refused?.preview?.generated, undefined);
  assert.ok(refused?.preview?.needsModel);
});

test("exam preparation plans revision from published exams and saves one study session only on confirmation", async () => {
  await clearRuns([student, outsider, tenant]);
  const id = await runAgent(student, "exam-preparation", { days: "14", minutes: "45", start: "17:30" });
  const run = await agentRun(student, id);
  wellFormed(run?.preview);
  assert.equal(run?.state, "awaiting_confirmation");
  assert.deepEqual(run?.tools, ["list_my_exams", "list_course_topics", "list_practice_quizzes", "list_practice_by_topic", "list_my_attendance", "list_pending_work", "read_my_study_plan"]);
  const exams = titles(run?.preview, "Upcoming exams");
  assert.ok(exams.includes(`Fictional CIE ${tag} · Introduction to Programming`));
  assert.ok(!everything(run?.preview).includes(`Section B CIE ${tag}`), "another section's exam is not shown");
  const sessions = items(run?.preview, "Revision plan");
  assert.ok(sessions.length >= 3);
  assert.ok(sessions.every(item => item.title.endsWith("at 5:30 PM · 45 minutes")));
  assert.ok(sessions.some(item => item.detail.includes(`Practice quiz: Recursion quiz ${tag}`)), "the day before the exam is for the practice quiz");
  if (planCreated) assert.match(sessions[0].detail, /Introduction to Programming: Recursion and base cases/);
  assert.ok(titles(run?.preview, "Practice").includes(`Recursion quiz ${tag}`));
  assert.equal(items(run?.preview, "Practice").find(item => item.title === `Recursion quiz ${tag}`)?.href, `/courses/${f.offering}/quizzes/${ids.quiz}`);
  assert.ok(titles(run?.preview, "Open work due before your exams").includes(`Factorial lab ${tag}`));
  const draft = run!.draft!;
  assert.equal(draft.fields.start, "17:30");
  assert.equal(draft.fields.minutes, 45);
  assert.equal(draft.fields.topic, sessions[0].detail.split(" · before ")[0]);

  const count = async () => Number((await owner.query("SELECT count(*) FROM study_block WHERE institution_id=$1 AND student_id=$2 AND removed_at IS NULL", [i, student.account])).rows[0].count);
  const before = await count();
  assert.equal(before, await count(), "nothing is saved before confirmation");
  await assert.rejects(() => decideAgentRun(outsider, id, "confirmed"), /unavailable/);
  await assert.rejects(() => decideAgentRun(student, id, "confirmed", { topic: "x", owner: "me" }), /own fields/);
  const saved = await decideAgentRun(student, id, "confirmed", { start: "19:00" });
  blocks.push(saved!.entity);
  assert.equal(saved?.href, "/learning");
  assert.equal(await count(), before + 1, "confirmation saves exactly one study session");
  const { rows: [block] } = await owner.query("SELECT to_char(day,'YYYY-MM-DD') AS day,to_char(starts_at,'HH24:MI') AS start,minutes,topic FROM study_block WHERE institution_id=$1 AND id=$2", [i, saved!.entity]);
  assert.deepEqual(block, { day: draft.fields.day, start: "19:00", minutes: 45, topic: draft.fields.topic });

  const cancelled = await runAgent(student, "exam-preparation", {});
  assert.equal(await decideAgentRun(student, cancelled, "cancelled"), null);
  assert.equal(await count(), before + 1, "cancelling saves nothing");

  const other = await agentRun(outsider, await runAgent(outsider, "exam-preparation", {}));
  assert.ok(titles(other?.preview, "Upcoming exams").includes(`Section B CIE ${tag} · Introduction to Programming`));
  assert.ok(!everything(other?.preview).includes(`Fictional CIE ${tag}`));
  const elsewhere = await agentRun(tenant, await runAgent(tenant, "exam-preparation", {}));
  assert.ok(!everything(elsewhere?.preview).includes(tag));
  const scoped = await agentRun(student, await runAgent(student, "exam-preparation", { course: f.otherDepartmentOffering }));
  assert.equal(scoped?.draft, null, "no session is offered when the chosen course has no exam");
});

test("course discovery ranks catalog courses against a goal without hidden or other-college courses", async () => {
  await clearRuns([student, tenant]);
  const run = await agentRun(student, await runAgent(student, "course-discovery", { goal: "I want to learn signal processing" }));
  wellFormed(run?.preview);
  assert.deepEqual(run?.tools, ["list_course_catalog"]);
  const best = items(run?.preview, "Best matches for your goal");
  assert.equal(best[0].title, `Signal Processing ${tag}`);
  assert.match(best[0].detail, /Electronics and Communication Engineering · Credits not recorded · Term 1 · Fictional Engineering Scheme · Sections Section A \(Seats not recorded\) · No prerequisites recorded · Matches: signal, processing/);
  assert.equal(best[0].href, "/catalog");
  assert.ok(!everything(run?.preview).includes(`Hidden Signal Lab ${tag}`), "an offering the office hides is not listed");
  assert.ok(!everything(run?.preview).includes(`Westhaven Signal Systems ${tag}`), "another college's catalog is not listed");
  const mine = items(run?.preview).find(item => item.title === "Introduction to Programming");
  assert.equal(mine?.href, `/courses/${f.offering}`);
  assert.match(mine!.detail, /You take this course/);

  const fromGoals = await agentRun(student, await runAgent(student, "course-discovery", {}));
  assert.deepEqual(fromGoals?.tools, ["list_course_catalog", "read_my_goals"]);
  const elsewhere = await agentRun(tenant, await runAgent(tenant, "course-discovery", { goal: "signal" }));
  assert.ok(titles(elsewhere?.preview, "Best matches for your goal").includes(`Westhaven Signal Systems ${tag}`));
  assert.ok(!everything(elsewhere?.preview).includes(`Signal Processing ${tag}`));
});

test("internship discovery compares verified open listings by fit, eligibility and deadline", async () => {
  await clearRuns([student, tenant]);
  const run = await agentRun(student, await runAgent(student, "internship-discovery", { interest: "embedded systems" }));
  wellFormed(run?.preview);
  assert.deepEqual(run?.tools, ["list_verified_openings", "check_eligibility", "list_my_applications"]);
  const best = items(run?.preview, "Best fit for your interest").find(item => item.title === `Embedded systems intern ${tag} · Fictional Circuits`);
  assert.ok(best);
  assert.match(best.detail, /Internship · Apply by .* \(\d+ days? left\) · Open to all current students\. · Matches: embedded, systems/);
  assert.match(best.source, /^Verified by the office on /);
  const blocked = items(run?.preview, "Not open to you right now").find(item => item.title.startsWith(`Mechanical design intern ${tag}`));
  assert.match(blocked!.detail, /Requires a current Mechanical Engineering course/);
  const text = everything(run?.preview);
  for (const hidden of [`Westhaven embedded intern ${tag}`, `Withdrawn embedded intern ${tag}`, `Embedded hack ${tag}`]) assert.ok(!text.includes(hidden), hidden);
  const all = await agentRun(student, await runAgent(student, "internship-discovery", { interest: "embedded", kind: "any" }));
  assert.ok(everything(all?.preview).includes(`Embedded hack ${tag}`));
  await assert.rejects(() => runAgent(student, "internship-discovery", { kind: "bounty" }));
  const elsewhere = await agentRun(tenant, await runAgent(tenant, "internship-discovery", { interest: "embedded" }));
  assert.ok(everything(elsewhere?.preview).includes(`Westhaven embedded intern ${tag}`));
  assert.ok(!everything(elsewhere?.preview).includes(`Embedded systems intern ${tag}`));
});

test("career pathway maps a goal to the student's own verified evidence and lists the gaps", async () => {
  await clearRuns([student, outsider]);
  const run = await agentRun(student, await runAgent(student, "career-pathway", { goal: "embedded systems engineer" }));
  wellFormed(run?.preview);
  assert.deepEqual(run?.tools, ["read_my_goals", "read_my_profile", "list_verified_records", "list_outcome_evidence", "list_my_applications"]);
  assert.ok(titles(run?.preview, "Your goal").includes("Fictional goal: work on embedded systems"));
  assert.ok(titles(run?.preview, "Evidence that supports your goal").includes(`Embedded hack ${tag} · Fictional Circuits`));
  assert.ok(titles(run?.preview, "Other verified records").includes("Certificate: results"));
  const gaps = titles(run?.preview, "Missing evidence");
  assert.ok(gaps.includes('Nothing yet shows "engineer"'));
  assert.ok(!gaps.includes('Nothing yet shows "embedded"'));
  assert.ok(gaps.includes("No accepted project milestone"));
  assert.ok(!gaps.includes("No issued certificate"));
  assert.ok(!everything(run?.preview).includes("Certificate: attendance"), "another student's certificate is not shown");

  const other = await agentRun(outsider, await runAgent(outsider, "career-pathway", { goal: "embedded systems engineer" }));
  const text = everything(other?.preview);
  assert.ok(!text.includes(`Embedded hack ${tag}`) && !text.includes("Certificate: results") && !text.includes("Fictional goal"), "no record of another student appears");
  assert.ok(titles(other?.preview, "Other verified records").includes("Certificate: attendance"));
});

test("application preparation saves a draft application only on confirmation and never submits it", async () => {
  await clearRuns([student, outsider, tenant]);
  const applications = async (listing: string) => (await owner.query("SELECT state,statement FROM opportunity_application WHERE institution_id=$1 AND listing_id=$2 AND student_id=$3",
    [i, listing, student.account])).rows;
  const id = await runAgent(student, "application-preparation", { listing: ids.o1 });
  const run = await agentRun(student, id);
  wellFormed(run?.preview);
  assert.equal(run?.state, "awaiting_confirmation");
  assert.deepEqual(run?.tools, ["read_opening", "check_eligibility", "list_my_applications", "list_verified_records", "read_my_profile"]);
  const checklist = titles(run?.preview, "Packet checklist");
  assert.ok(checklist.includes("You meet the requirement"));
  assert.ok(checklist.includes("Not tracked yet"));
  assert.ok(checklist.includes("You submit it yourself"));
  assert.ok(titles(run?.preview).includes("Certificate: results"));
  assert.ok(!everything(run?.preview).includes("Certificate: attendance"));
  assert.equal(run?.draft?.fields.listing, ids.o1);
  assert.match(String(run?.draft?.fields.statement), new RegExp(`^I am applying for Embedded systems intern ${tag} with Fictional Circuits\\.`));
  assert.deepEqual(await applications(ids.o1), [], "nothing is saved before confirmation");

  await assert.rejects(() => decideAgentRun(outsider, id, "confirmed"), /unavailable/);
  const statement = "Fictional statement: I enjoy building small embedded projects in C.";
  const saved = await decideAgentRun(student, id, "confirmed", { statement });
  assert.deepEqual(saved, { entity: ids.o1, href: "/careers", message: "Draft application saved in Careers. Review and submit it yourself." });
  assert.deepEqual(await applications(ids.o1), [{ state: "saved", statement }], "one draft application is saved and not submitted");

  const again = await agentRun(student, await runAgent(student, "application-preparation", { listing: ids.o1 }));
  assert.equal(again?.draft?.fields.statement, statement, "the saved draft is the starting point next time");
  assert.ok(titles(again?.preview, "Packet checklist").includes("Application saved"));
  assert.equal(await decideAgentRun(student, again!.id, "cancelled"), null);
  assert.deepEqual(await applications(ids.o1), [{ state: "saved", statement }], "cancelling changes nothing");

  const ineligible = await runAgent(student, "application-preparation", { listing: ids.o2 });
  assert.ok(titles((await agentRun(student, ineligible))?.preview, "Packet checklist").includes("You do not meet the requirement yet"));
  assert.equal(await decideAgentRun(student, ineligible, "cancelled"), null);
  assert.deepEqual(await applications(ids.o2), [], "a cancelled draft saves nothing");

  await assert.rejects(() => runAgent(student, "application-preparation", { listing: ids.o3 }), /open listing/);
  await assert.rejects(() => runAgent(student, "application-preparation", { listing: ids.o4 }), /open listing/);
  await assert.rejects(() => runAgent(tenant, "application-preparation", { listing: ids.o1 }), /open listing/);
  await assert.rejects(() => runAgent(student, "application-preparation", {}));
});
