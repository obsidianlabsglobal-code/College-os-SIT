// covers: PL-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addResource, withdrawResource } from "../lib/course-delivery";
import { changeLearning } from "../lib/learning";
import { changeConceptMap, conceptLayout, conceptMap } from "../lib/concept-maps";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { auditActions, i, personas, tempOffering } from "./learning-tools-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let as: Awaited<ReturnType<typeof personas>>;
before(async () => { as = await personas(owner); });
after(async () => { await Promise.all([db.end(), owner.end()]); });

const clean = async (student: string) => {
  for (const table of ["concept_link", "concept_source", "concept_goal"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND student_id=$2`, [i, student]);
  await owner.query("DELETE FROM concept WHERE institution_id=$1 AND student_id=$2", [i, student]);
};

test("a student builds a private concept map linked to readable materials and their own goals", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), riya = as("faculty", "faculty");
  const tag = randomUUID().slice(0, 6);
  await Promise.all([clean(asha.account), clean(neel.account)]);
  const material = await addResource(riya, { offering: fixtures.offering, title: `Sampling notes ${tag}` }, { filename: "notes.txt", mime: "text/plain", bytes: Buffer.from("x") });
  const goal = await changeLearning(asha, { operation: "goal-add", title: `Understand sampling ${tag}` });
  const neelGoal = await changeLearning(neel, { operation: "goal-add", title: `Neel goal ${tag}` });
  const temp = await tempOffering(owner, [[neel.account, "student"], [riya.account, "faculty"]]);
  try {
    // Only a current student of this institution has a concept map.
    for (const who of [riya, as("admin", "admin"), as("tenant", "student"), { ...asha, institution: fixtures.otherInstitution } as Scope])
      await assert.rejects(changeConceptMap(who, { operation: "concept-add", title: "Not mine" }), /unavailable|out of date|can do this/);
    assert.equal(await conceptMap(riya), null);
    assert.equal(await conceptMap({ ...asha, institution: fixtures.otherInstitution }), null);

    // Validation
    await assert.rejects(changeConceptMap(asha, { operation: "concept-add", title: "  " }));
    await assert.rejects(changeConceptMap(asha, { operation: "concept-add", title: "x".repeat(121) }));
    await assert.rejects(changeConceptMap(asha, { operation: "link-add", from: "not-an-id", to: randomUUID() }));

    const sampling = await changeConceptMap(asha, { operation: "concept-add", title: "Sampling", note: "Turning a signal into numbers." });
    const nyquist = await changeConceptMap(asha, { operation: "concept-add", title: "Nyquist rate" });
    const aliasing = await changeConceptMap(asha, { operation: "concept-add", title: "Aliasing" });
    await assert.rejects(changeConceptMap(asha, { operation: "concept-add", title: " sampling " }), /already have a concept/);

    // Links join two of the student's own live concepts, once, in either direction.
    await changeConceptMap(asha, { operation: "link-add", from: sampling, to: nyquist, label: "needs at least" });
    await changeConceptMap(asha, { operation: "link-add", from: nyquist, to: aliasing });
    await assert.rejects(changeConceptMap(asha, { operation: "link-add", from: nyquist, to: sampling }), /unavailable|out of date|can do this/, "reverse of an existing link");
    await assert.rejects(changeConceptMap(asha, { operation: "link-add", from: sampling, to: nyquist }), /already linked/);
    await assert.rejects(changeConceptMap(asha, { operation: "link-add", from: sampling, to: sampling }), /two different/);
    const neelConcept = await changeConceptMap(neel, { operation: "concept-add", title: "Sampling" });
    await assert.rejects(changeConceptMap(neel, { operation: "link-add", from: neelConcept, to: sampling }), /unavailable|out of date|can do this/, "another student's concept");
    await assert.rejects(changeConceptMap(asha, { operation: "link-add", from: sampling, to: neelConcept }), /unavailable|out of date|can do this/);

    // Sources: only a material the student can read now; goals: only their own.
    await changeConceptMap(asha, { operation: "source-add", concept: sampling, resource: material });
    await assert.rejects(changeConceptMap(asha, { operation: "source-add", concept: sampling, resource: material }), /already linked/);
    await assert.rejects(changeConceptMap(neel, { operation: "source-add", concept: neelConcept, resource: material }), /course you are on/);
    await changeConceptMap(asha, { operation: "goal-link", concept: sampling, goal });
    await assert.rejects(changeConceptMap(asha, { operation: "goal-link", concept: sampling, goal: neelGoal }), /own goals/);
    await assert.rejects(changeConceptMap(neel, { operation: "goal-link", concept: neelConcept, goal }), /own goals/);

    let map = (await conceptMap(asha))!;
    assert.deepEqual(map.concepts.map(k => k.title), ["Aliasing", "Nyquist rate", "Sampling"]);
    const node = map.concepts.find(k => k.id === sampling)!;
    assert.deepEqual([node.note, node.sources.map(s => s.title), node.goals.map(g => g.title), node.hidden_sources],
      ["Turning a signal into numbers.", [`Sampling notes ${tag}`], [`Understand sampling ${tag}`], 0]);
    assert.deepEqual(map.links, [{ from: sampling, to: nyquist, label: "needs at least" }, { from: nyquist, to: aliasing, label: null }]);
    assert.ok(map.materials.some(m => m.id === material));
    assert.deepEqual((await conceptMap(neel))!.concepts.map(k => k.id), [neelConcept], "another student sees only their own map");
    const picture = conceptLayout(map);
    assert.equal(picture.nodes.length, 3);
    assert.equal(picture.edges.length, 2);
    assert.ok(picture.nodes.every(n => n.x >= 0 && n.x <= 360 && n.y >= 0 && n.y <= 360));

    // A withdrawn material leaves the map but is counted, so the student knows something went away.
    await withdrawResource(riya, material);
    map = (await conceptMap(asha))!;
    assert.deepEqual([map.concepts.find(k => k.id === sampling)!.sources.length, map.concepts.find(k => k.id === sampling)!.hidden_sources], [0, 1]);
    assert.ok(!map.materials.some(m => m.id === material));
    await assert.rejects(changeConceptMap(asha, { operation: "source-add", concept: nyquist, resource: material }), /course you are on/);

    // Leaving a course hides its materials too.
    const other = await addResource(riya, { offering: temp.offering, title: `Neel notes ${tag}` }, { filename: "n.txt", mime: "text/plain", bytes: Buffer.from("y") });
    await changeConceptMap(neel, { operation: "source-add", concept: neelConcept, resource: other });
    assert.equal((await conceptMap(neel))!.concepts[0].sources.length, 1);
    await temp.end(neel.account);
    assert.deepEqual([(await conceptMap(neel))!.concepts[0].sources.length, (await conceptMap(neel))!.concepts[0].hidden_sources], [0, 1]);

    // Edits and removals by the owner only; a removed concept takes its links with it.
    await assert.rejects(changeConceptMap(neel, { operation: "concept-edit", concept: sampling, title: "Mine now" }), /unavailable|out of date|can do this/);
    await changeConceptMap(asha, { operation: "concept-edit", concept: aliasing, title: "Aliasing (folding)" });
    await assert.rejects(changeConceptMap(neel, { operation: "concept-remove", concept: nyquist }), /unavailable|out of date|can do this/);
    await changeConceptMap(asha, { operation: "concept-remove", concept: nyquist });
    await assert.rejects(changeConceptMap(asha, { operation: "concept-remove", concept: nyquist }), /unavailable|out of date|can do this/, "already removed");
    await assert.rejects(changeConceptMap(asha, { operation: "link-add", from: sampling, to: nyquist }), /unavailable|out of date|can do this/);
    map = (await conceptMap(asha))!;
    assert.deepEqual([map.concepts.map(k => k.title), map.links.length], [["Aliasing (folding)", "Sampling"], 0]);
    await changeConceptMap(asha, { operation: "goal-unlink", concept: sampling, goal });
    await assert.rejects(changeConceptMap(asha, { operation: "goal-unlink", concept: sampling, goal }), /unavailable|out of date|can do this/);
    await changeConceptMap(asha, { operation: "source-remove", concept: sampling, resource: material });
    assert.equal((await conceptMap(asha))!.concepts.find(k => k.id === sampling)!.hidden_sources, 0);

    assert.deepEqual(await auditActions(owner, [sampling, nyquist, aliasing]), ["concept.concept-add", "concept.concept-edit", "concept.concept-remove",
      "concept.goal-link", "concept.goal-unlink", "concept.link-add", "concept.source-add", "concept.source-remove"]);
  } finally {
    await Promise.all([clean(asha.account), clean(neel.account)]);
    await owner.query("DELETE FROM learning_goal WHERE institution_id=$1 AND id IN ($2,$3)", [i, goal, neelGoal]);
    await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [i, material]);
    await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [i, material]);
    await temp.drop();
  }
});
