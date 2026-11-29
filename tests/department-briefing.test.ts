// covers: DH-027
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, catalogFor, runAgent } from "../lib/aura/catalog/runtime";
import { departmentFaculty, departmentSections } from "../lib/department";
import { fixtures as f } from "../scripts/fixtures";
import { actor, clearRuns, fixtureModel, owner } from "./aura-catalog-support";

// The head of department's AURA assistant: a department briefing in which every item names its source and links to the
// record it came from inside NEXUS. Fictional records only; no model is ever called.
after(async () => { await Promise.all([owner.end(), db.end()]); });
const i = f.institution;
const tag = randomUUID().slice(0, 8);

test("an HOD gets a department briefing where every item has a source and an in-app link to its record, without a model", async () => {
  const [hod, faculty, student, replacement] = await Promise.all([actor("hod", "hod"), actor("faculty", "faculty"), actor("student", "student"), actor("replacement", "faculty")]);
  const otherHod = { ...replacement, role: "hod" as const };
  await clearRuns([hod, faculty, student, otherHod]);
  const ids = { exception: randomUUID(), support: randomUUID(), mech: randomUUID() };
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3) ON CONFLICT DO NOTHING", [i, replacement.account, f.otherDepartment]);
  try {
    await owner.query(`INSERT INTO attendance_exception (institution_id,id,student_id,starts_on,ends_on,kind,reason) VALUES ($1,$2,$3,current_date,current_date+1,'medical','Fictional')`,
      [i, ids.exception, student.account]);
    await owner.query(`INSERT INTO case_record (institution_id,id,kind,subject_id,department_id,opened_by,title,body) VALUES
      ($1,$2,'support',$4,$5,$7,$8,'Fictional'),($1,$3,'support',$4,$6,$7,$9,'Fictional')`,
    [i, ids.support, ids.mech, student.account, f.department, f.otherDepartment, hod.account, `Briefing source ${tag}`, `Mechanical source ${tag}`]);
    const model = fixtureModel();
    const id = await runAgent(hod, "department-briefing", { show: "all" }, { model });
    const run = await agentRun(hod, id);
    assert.equal(run?.state, "answered");
    assert.equal(run?.mode, "deterministic");
    assert.equal(run?.model_calls, 0);
    assert.equal(model.requests.length, 0, "the briefing never asks a model");
    const items = run!.preview!.sections.flatMap(part => part.items.map(item => ({ ...item, heading: part.heading })));
    assert.ok(items.length >= 3);
    for (const item of items) {
      assert.ok(item.source.trim(), `${item.heading}: ${item.title} names its source`);
      assert.ok(item.href, `${item.heading}: ${item.title} links to its record`);
      assert.match(item.href!, /^\/(?![/\\])/, "an in-app path");
      assert.ok(!item.href!.includes("institution="), "the page adds the workspace itself");
    }
    // Links point at the record itself, not only at the page that lists it.
    assert.ok(items.some(item => item.href === `/attendance-exceptions#exception-${ids.exception}`));
    assert.ok(items.some(item => item.title === `Briefing source ${tag}` && item.href === `/cases?kind=support#case-${ids.support}`));
    assert.ok(!JSON.stringify(run!.preview).includes(`Mechanical source ${tag}`), "another department's case is not in the briefing");
    const teachers = new Set((await departmentFaculty(hod)).map(row => row.account));
    const offerings = new Set((await departmentSections(hod)).map(row => row.offering));
    for (const item of items) {
      const [, anchor] = item.href!.split("#");
      if (anchor?.startsWith("faculty-") && anchor !== "faculty-title") assert.ok(teachers.has(anchor.slice(8)), `${item.title} links to a teacher of the department`);
      if (anchor?.startsWith("section-") || anchor?.startsWith("plan-")) assert.ok(offerings.has(anchor.replace(/^(section|plan)-/, "")), `${item.title} links to a department section`);
    }
    // The anchors exist on the pages the links open.
    const [board, cases, exceptions] = await Promise.all(["app/leadership/boards.tsx", "app/cases/page.tsx", "app/attendance-exceptions/page.tsx"].map(path => readFile(path, "utf8")));
    for (const anchor of ["id={`faculty-${row.account}`}", "id={`section-${row.offering}`}", "id={`plan-${row.offering}`}", 'id="activity-title"', 'id="faculty-title"']) assert.ok(board.includes(anchor), anchor);
    assert.ok(cases.includes("id={`case-${row.id}`}"));
    assert.ok(exceptions.includes("id={`exception-${r.id}`}"));
    // The HOD dashboard offers the assistant in plain words.
    assert.match(board, /href=\{`\/aura\/agents\/department-briefing\?\$\{workspaceQuery\(current\)\}`\}>Ask for a department briefing<\/Link>/);

    // Teachers and students cannot run it, and nobody else can read the HOD's run, including another department's head.
    for (const other of [faculty, student]) {
      assert.ok(!catalogFor(other.role).some(agent => agent.key === "department-briefing"));
      await assert.rejects(() => runAgent(other, "department-briefing", {}), /unavailable/);
      assert.equal(await agentRun(other, id), null);
    }
    assert.equal(await agentRun(otherHod, id), null);
    assert.equal(await agentRun({ ...hod, institution: f.otherInstitution }, id), null);
    const theirs = await agentRun(otherHod, await runAgent(otherHod, "department-briefing", {}));
    assert.ok(!JSON.stringify(theirs?.preview).includes(`Briefing source ${tag}`), "another department's head does not see this department's records");
    assert.ok(JSON.stringify(theirs?.preview).includes(`Mechanical source ${tag}`));
  } finally {
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.support, ids.mech]]);
    await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND id=$2", [i, ids.exception]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3", [i, replacement.account, f.otherDepartment]);
    await clearRuns([hod, otherHod]);
  }
});
