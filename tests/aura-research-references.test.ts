// covers: AGFT-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { changeResearchReference, researchProjects } from "../lib/faculty-records";
import { facultyOpenings } from "../lib/research-openings";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, clearRuns, fixtureModel, owner } from "./aura-catalog-support";

// Fictional projects only, removed in after().
const i = f.institution, tag = randomUUID().slice(0, 6);
const projects = { mine: randomUUID(), theirs: randomUUID(), other: randomUUID(), returned: randomUUID() };
let faculty: Scope, replacement: Scope, student: Scope, hod: Scope;

before(async () => {
  [faculty, replacement, student, hod] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("student", "student"), actor("hod", "hod")]);
  await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state) VALUES
    ($1,$2,$6,$8,$10,'Fictional summary.','approved'),($1,$3,$6,$9,$11,'Fictional colleague summary.','approved'),
    ($1,$4,$7,$9,$12,'Fictional other department summary.','approved'),($1,$5,$6,$8,$13,'Fictional returned summary.','returned')`,
  [i, projects.mine, projects.theirs, projects.other, projects.returned, f.department, f.otherDepartment, faculty.account, replacement.account,
    `AURA antenna study ${tag}`, `AURA colleague study ${tag}`, `AURA mechanical study ${tag}`, `AURA returned study ${tag}`]);
  await owner.query(`INSERT INTO research_opening (institution_id,project_id,public_title,public_summary,deadline,revision,published_by) VALUES
    ($1,$2,$4,'Fictional opening for students.',current_date+20,1,$6),($1,$3,$5,'Fictional opening elsewhere.',current_date+20,1,$6)`,
  [i, projects.theirs, projects.other, `Antenna testers wanted ${tag}`, `Gearbox testers wanted ${tag}`, hod.account]);
});

after(async () => {
  const ids = Object.values(projects);
  await owner.query("DELETE FROM research_reference WHERE institution_id=$1 AND project_id=ANY($2::uuid[])", [i, ids]);
  await owner.query("DELETE FROM research_opening WHERE institution_id=$1 AND project_id=ANY($2::uuid[])", [i, ids]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [i, ids]);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, ids]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, ids]);
  await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, ids]);
  await clearRuns([faculty, replacement]);
  await owner.end(); await db.end();
});

test("the project lead keeps a reference list that readers of the project can read", async () => {
  const first = await changeResearchReference(faculty, { operation: "add", project: projects.mine, citation: `Fictional, A. (2025). Printed antennas. Journal of Examples ${tag}.`, link: "https://example.org/antennas" });
  await changeResearchReference(faculty, { operation: "add", project: projects.mine, citation: "Fictional, B. (2024). Campus sensors.", link: "" });
  const read = async (who: Scope) => (await researchProjects(who)).find(p => p.id === projects.mine)?.references.map(r => [r.citation.slice(0, 13), r.link]);
  assert.deepEqual(await read(faculty), [["Fictional, A.", "https://example.org/antennas"], ["Fictional, B.", null]]);
  assert.equal(await read(replacement), undefined, "a teacher outside the project's department reads nothing");
  assert.deepEqual(await read(hod), [["Fictional, A.", "https://example.org/antennas"], ["Fictional, B.", null]]);
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action LIKE 'research.reference%'", [i, projects.mine]);
  assert.equal(rows.length, 2);

  await assert.rejects(() => changeResearchReference(replacement, { operation: "add", project: projects.mine, citation: "Not the lead" }), /unavailable|out of date|can do this/);
  await assert.rejects(() => changeResearchReference(replacement, { operation: "remove", reference: first }), /unavailable|out of date|can do this/);
  await assert.rejects(() => changeResearchReference(student, { operation: "add", project: projects.mine, citation: "A student" }), /unavailable|out of date|can do this/);
  await assert.rejects(() => changeResearchReference(hod, { operation: "add", project: projects.mine, citation: "A head" }), /unavailable|out of date|can do this/);
  await assert.rejects(() => changeResearchReference({ ...faculty, institution: f.otherInstitution }, { operation: "add", project: projects.mine, citation: "Elsewhere" }), /unavailable|out of date|can do this/);
  await assert.rejects(() => changeResearchReference(faculty, { operation: "add", project: projects.returned, citation: "Returned project" }), /unavailable|out of date|can do this/);
  for (const link of ["http://example.org", "javascript:alert(1)", "not a link"])
    await assert.rejects(() => changeResearchReference(faculty, { operation: "add", project: projects.mine, citation: "Bad link", link }), link);
  await assert.rejects(() => changeResearchReference(faculty, { operation: "add", project: projects.mine, citation: " " }));
  assert.equal((await read(faculty))?.length, 2, "refusals add nothing");

  const extra = await changeResearchReference(faculty, { operation: "add", project: projects.mine, citation: "To be removed" });
  await changeResearchReference(faculty, { operation: "remove", reference: extra });
  assert.equal((await read(faculty))?.length, 2);
});

test("teachers read current research openings in departments they teach in", async () => {
  const titles = async (who: Scope) => (await facultyOpenings(who)).map(o => o.title).filter(t => t.endsWith(tag));
  assert.deepEqual(await titles(faculty), [`Antenna testers wanted ${tag}`]);
  assert.deepEqual(await facultyOpenings(student), []);
  assert.deepEqual(await facultyOpenings({ ...faculty, institution: f.otherInstitution }), []);
  await owner.query("UPDATE research_opening SET withdrawn_at=now() WHERE institution_id=$1 AND project_id=$2", [i, projects.theirs]);
  assert.deepEqual(await titles(faculty), [], "a withdrawn opening is not listed");
  await owner.query("UPDATE research_opening SET withdrawn_at=NULL WHERE institution_id=$1 AND project_id=$2", [i, projects.theirs]);
});

test("faculty research lists the reference list and openings and gives references to the model as sources", async () => {
  await clearRuns([faculty]);
  const run = await agentRun(faculty, await runAgent(faculty, "faculty-research", { project: projects.mine }));
  assert.deepEqual(run?.tools, ["list_research_projects", "list_research_teams", "list_research_openings"]);
  const sections = run!.preview!.sections;
  const refs = sections.find(s => s.heading === "Reference list")!.items;
  assert.deepEqual(refs.map(r => r.detail), [`AURA antenna study ${tag} · https://example.org/antennas`, `AURA antenna study ${tag}`]);
  assert.ok(sections.find(s => s.heading === "Research openings in your departments")!.items.some(o => o.title === `Antenna testers wanted ${tag}`));
  assert.ok(!JSON.stringify(run!.preview).includes(`Gearbox testers wanted ${tag}`), "another department's opening is not listed");
  assert.match(run!.preview!.needsModel!, /approved AI model/);

  await clearRuns([faculty]);
  const model = fixtureModel();
  const id = await runAgent(faculty, "faculty-research", { project: projects.mine }, { model });
  assert.ok((await agentRun(faculty, id))?.preview?.generated);
  assert.equal(model.requests[0].materials.filter(m => m.id.startsWith("reference-")).length, 2);
});
