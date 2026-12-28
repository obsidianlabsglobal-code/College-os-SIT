// covers: PL-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addResource, withdrawResource } from "../lib/course-delivery";
import { changeKnowledgeHub, hubChoices, knowledgeHub } from "../lib/knowledge-hub";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { auditActions, i, personas, tempOffering } from "./learning-tools-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let as: Awaited<ReturnType<typeof personas>>;
before(async () => { as = await personas(owner); });
after(async () => { await Promise.all([db.end(), owner.end()]); });

const clean = async (student: string) => {
  await owner.query("DELETE FROM knowledge_tag WHERE institution_id=$1 AND reference_id IN (SELECT id FROM knowledge_reference WHERE institution_id=$1 AND student_id=$2)", [i, student]);
  await owner.query("DELETE FROM knowledge_reference WHERE institution_id=$1 AND student_id=$2", [i, student]);
  await owner.query("DELETE FROM knowledge_collection WHERE institution_id=$1 AND student_id=$2", [i, student]);
};
const notice = async (author: string, offering: string, title: string) => (await owner.query<{ id: string }>(`INSERT INTO notice
  (institution_id,author_id,author_role,offering_id,title,body,published_at) VALUES ($1,$2,'faculty',$3,$4,'Fictional notice',now()) RETURNING id`, [i, author, offering, title])).rows[0].id;
const policy = async (author: string, audience: string, title: string) => {
  const { rows: [p] } = await owner.query<{ id: string }>("INSERT INTO policy (institution_id,kind,title,audience,created_by) VALUES ($1,'general',$2,$3,$4) RETURNING id", [i, title, audience, author]);
  await owner.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,1,'Fictional policy text','approved',$3,$3,now(),'Fictional approval')`, [i, p.id, author]);
  return p.id;
};

test("a student organizes readable references with tags and search; access is checked again on every read", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), riya = as("faculty", "faculty"), admin = as("admin", "admin");
  const tag = randomUUID().slice(0, 6);
  await Promise.all([clean(asha.account), clean(neel.account)]);
  const material = await addResource(riya, { offering: fixtures.offering, title: `Filter design ${tag}` }, { filename: "f.txt", mime: "text/plain", bytes: Buffer.from("x") });
  const mine = await notice(riya.account, fixtures.offering, `Lab moved ${tag}`);
  const elsewhere = await notice(riya.account, fixtures.otherOffering, `Other section ${tag}`);
  const forStudents = await policy(admin.account, "students", `Library rules ${tag}`);
  const forStaff = await policy(admin.account, "staff", `Staff leave ${tag}`);
  const temp = await tempOffering(owner, [[neel.account, "student"], [riya.account, "faculty"]]);
  try {
    for (const who of [riya, admin, as("tenant", "student"), { ...asha, institution: fixtures.otherInstitution } as Scope])
      await assert.rejects(changeKnowledgeHub(who, { operation: "collection-add", name: "Not mine" }), /unavailable|out of date|can do this/);
    assert.equal(await knowledgeHub(riya), null);
    assert.equal(await knowledgeHub({ ...asha, institution: fixtures.otherInstitution }), null);

    const signals = await changeKnowledgeHub(asha, { operation: "collection-add", name: "Signals" });
    const admin2 = await changeKnowledgeHub(asha, { operation: "collection-add", name: "College admin" });
    await assert.rejects(changeKnowledgeHub(asha, { operation: "collection-add", name: "signals" }), /already have a collection/);
    await assert.rejects(changeKnowledgeHub(asha, { operation: "collection-add", name: "" }));

    // Each kind of reference is accepted only when the student can read it.
    const choices = await hubChoices(asha);
    assert.ok(choices.materials.some(m => m.id === material) && choices.notices.some(n => n.id === mine) && choices.policies.some(p => p.id === forStudents));
    assert.ok(!choices.notices.some(n => n.id === elsewhere) && !choices.policies.some(p => p.id === forStaff));
    const refMaterial = await changeKnowledgeHub(asha, { operation: "reference-add", collection: signals, kind: "material", target: material, tags: "Exam prep, filters", note: "Read before the lab" });
    await assert.rejects(changeKnowledgeHub(asha, { operation: "reference-add", collection: signals, kind: "material", target: material }), /already in this collection/);
    const refNotice = await changeKnowledgeHub(asha, { operation: "reference-add", collection: admin2, kind: "notice", target: mine });
    await assert.rejects(changeKnowledgeHub(asha, { operation: "reference-add", collection: admin2, kind: "notice", target: elsewhere }), /published notice you can read/);
    const refPolicy = await changeKnowledgeHub(asha, { operation: "reference-add", collection: admin2, kind: "policy", target: forStudents, tags: "rules" });
    await assert.rejects(changeKnowledgeHub(asha, { operation: "reference-add", collection: admin2, kind: "policy", target: forStaff }), /published policy you can read/);
    await assert.rejects(changeKnowledgeHub(neel, { operation: "reference-add", collection: signals, kind: "material", target: material }), /unavailable|out of date|can do this/, "another student's collection");
    const neelBox = await changeKnowledgeHub(neel, { operation: "collection-add", name: "Mine" });
    await assert.rejects(changeKnowledgeHub(neel, { operation: "reference-add", collection: neelBox, kind: "material", target: material }), /course you are on/);
    await assert.rejects(changeKnowledgeHub(neel, { operation: "link-add", collection: signals, url: "https://example.org/a", title: "Into Asha's" }), /unavailable|out of date|can do this/);

    // Outside links: http or https only, kept as typed; tags are validated.
    const refLink = await changeKnowledgeHub(asha, { operation: "link-add", collection: signals, url: "https://example.org/fourier", title: "Fourier series primer", tags: "filters" });
    for (const url of ["javascript:alert(1)", "ftp://example.org/x", "not a link"])
      await assert.rejects(changeKnowledgeHub(asha, { operation: "link-add", collection: signals, url, title: "Bad" }));
    await assert.rejects(changeKnowledgeHub(asha, { operation: "link-add", collection: signals, url: "https://example.org/b", title: "Bad tag", tags: "#hash" }));
    await assert.rejects(changeKnowledgeHub(asha, { operation: "link-add", collection: signals, url: "https://example.org/c", title: "Many", tags: "a,b,c,d,e,f,g,h,i" }));

    let hub = (await knowledgeHub(asha))!;
    const bySignals = hub.collections.find(c => c.id === signals)!;
    assert.deepEqual(hub.collections.map(c => c.name), ["College admin", "Signals"]);
    assert.deepEqual(bySignals.references.map(r => [r.title, r.kind, r.tags]), [["Fourier series primer", "link", ["filters"]], [`Filter design ${tag}`, "material", ["exam prep", "filters"]]]);
    assert.equal(bySignals.references[0].detail, "Outside link · example.org");
    assert.equal(bySignals.references[1].detail, "Course material · Introduction to Programming");
    assert.deepEqual(hub.collections.find(c => c.id === admin2)!.references.map(r => r.title), [`Library rules ${tag}`, `Lab moved ${tag}`]);
    assert.deepEqual(hub.tags, ["exam prep", "filters", "rules"]);
    assert.equal((await knowledgeHub(neel))!.collections.flatMap(c => c.references).length, 0, "another student sees only their own hub");

    // Search over title, note and tags, and a tag filter.
    const titles = async (filter: { q?: string; tag?: string }) => (await knowledgeHub(asha, filter))!.collections.flatMap(c => c.references.map(r => r.title));
    assert.deepEqual(await titles({ q: "FOURIER" }), ["Fourier series primer"]);
    assert.deepEqual(await titles({ q: "before the lab" }), [`Filter design ${tag}`]);
    assert.deepEqual(await titles({ tag: "filters" }), ["Fourier series primer", `Filter design ${tag}`]);
    assert.deepEqual(await titles({ q: "library", tag: "rules" }), [`Library rules ${tag}`]);
    assert.deepEqual(await titles({ q: "nothing like this" }), []);

    // Edits by the owner only.
    await changeKnowledgeHub(asha, { operation: "reference-edit", reference: refLink, note: "Chapter 2", tags: "fourier" });
    await assert.rejects(changeKnowledgeHub(neel, { operation: "reference-edit", reference: refLink, note: "x" }), /unavailable|out of date|can do this/);
    assert.deepEqual(await titles({ tag: "fourier" }), ["Fourier series primer"]);
    assert.deepEqual(await titles({ tag: "filters" }), [`Filter design ${tag}`]);

    // Revoked access: a withdrawn material and an expired notice disappear and are counted.
    await withdrawResource(riya, material);
    await owner.query("UPDATE notice SET expires_on=current_date - 2 WHERE institution_id=$1 AND id=$2", [i, mine]);
    hub = (await knowledgeHub(asha))!;
    assert.deepEqual([hub.collections.find(c => c.id === signals)!.references.map(r => r.title), hub.collections.find(c => c.id === signals)!.hidden], [["Fourier series primer"], 1]);
    assert.deepEqual([hub.collections.find(c => c.id === admin2)!.references.map(r => r.title), hub.collections.find(c => c.id === admin2)!.hidden], [[`Library rules ${tag}`], 1]);
    assert.deepEqual(await titles({ q: "filter design" }), []);
    // Leaving the course hides its materials too.
    const other = await addResource(riya, { offering: temp.offering, title: `Neel lab ${tag}` }, { filename: "n.txt", mime: "text/plain", bytes: Buffer.from("y") });
    await changeKnowledgeHub(neel, { operation: "reference-add", collection: neelBox, kind: "material", target: other });
    assert.equal((await knowledgeHub(neel))!.collections[0].references.length, 1);
    await temp.end(neel.account);
    assert.deepEqual([(await knowledgeHub(neel))!.collections[0].references.length, (await knowledgeHub(neel))!.collections[0].hidden], [0, 1]);

    // Removal
    await changeKnowledgeHub(asha, { operation: "reference-remove", reference: refPolicy });
    await assert.rejects(changeKnowledgeHub(asha, { operation: "reference-remove", reference: refPolicy }), /unavailable|out of date|can do this/);
    await changeKnowledgeHub(asha, { operation: "collection-rename", collection: admin2, name: "Campus" });
    await changeKnowledgeHub(asha, { operation: "collection-remove", collection: signals });
    await assert.rejects(changeKnowledgeHub(asha, { operation: "link-add", collection: signals, url: "https://example.org/z", title: "Gone" }), /unavailable|out of date|can do this/);
    hub = (await knowledgeHub(asha))!;
    assert.deepEqual(hub.collections.map(c => c.name), ["Campus"]);
    assert.ok((await owner.query("SELECT 1 FROM knowledge_reference WHERE institution_id=$1 AND id=$2 AND removed_at IS NOT NULL", [i, refMaterial])).rowCount);

    assert.deepEqual(await auditActions(owner, [signals, admin2, refMaterial, refNotice, refPolicy, refLink]), ["knowledge.collection-add", "knowledge.collection-remove",
      "knowledge.collection-rename", "knowledge.link-add", "knowledge.reference-add", "knowledge.reference-edit", "knowledge.reference-remove"]);
  } finally {
    await Promise.all([clean(asha.account), clean(neel.account)]);
    await owner.query("DELETE FROM notice WHERE institution_id=$1 AND id IN ($2,$3)", [i, mine, elsewhere]);
    await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id IN ($2,$3)", [i, forStudents, forStaff]);
    await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id IN ($2,$3)", [i, forStudents, forStaff]);
    await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [i, material]);
    await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [i, material]);
    await temp.drop();
  }
});
