// covers: FC-023
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { withdrawResource } from "../lib/course-delivery";
import { changeCollaboration, collaborationNetwork, collaboratorOptions, shareableItems, sharedItem, sharedMaterialFile, sharedWithMe, sharesAwaitingApproval,
  sharesByMe } from "../lib/faculty-collaboration";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, owner } from "./aura-catalog-support";

after(async () => { await Promise.all([owner.end(), db.end()]); });

test("a teacher shares one item with approved colleagues, who read only that item until it is revoked", async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  const [lead, peer, hod, office, student, tenant] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("hod", "hod"),
    actor("admin", "admin"), actor("student", "student"), actor("tenant", "faculty", f.otherInstitution)]);
  const tag = randomUUID().slice(0, 8);
  const [same, far, mechHead]: string[] = [randomUUID(), randomUUID(), randomUUID()];
  const colleague: Scope = { institution: f.institution, account: same, role: "faculty" };
  const outside: Scope = { institution: f.institution, account: far, role: "faculty" };
  const otherHead: Scope = { institution: f.institution, account: mechHead, role: "hod" };
  const [project, resource, question]: string[] = [randomUUID(), randomUUID(), randomUUID()];
  const temps = [same, far, mechHead];
  const shareProject = { operation: "share", kind: "project", item: project, collaborator: same, note: "Fictional early draft, please comment." };
  try {
    for (const [id, name] of [[same, "Fictional same-department colleague"], [far, "Fictional mechanics colleague"], [mechHead, "Fictional mechanics head"]]) {
      await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `${name} ${tag}`, `${id}@nexus.example.invalid`]);
    }
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'faculty'),($1,$3,'faculty')", [f.institution, same, far]);
    await owner.query("INSERT INTO membership(institution_id,account_id,role,department_id) VALUES($1,$2,'hod',$3)", [f.institution, mechHead, f.otherDepartment]);
    await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'faculty'),($1,$4,$5,'faculty')",
      [f.institution, f.otherOffering, same, f.otherDepartmentOffering, far]);
    await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state)
      VALUES($1,$2,$3,$4,$5,'Fictional antenna measurements summary','approved')`, [f.institution, project, f.department, lead.account, `Fictional antenna study ${tag}`]);
    await owner.query("INSERT INTO research_milestone(institution_id,project_id,title,due_on) VALUES($1,$2,'Fictional bench test','2027-01-15')", [f.institution, project]);
    await owner.query("INSERT INTO course_resource(institution_id,id,offering_id,title,created_by) VALUES($1,$2,$3,$4,$5)",
      [f.institution, resource, f.offering, `Fictional lab notes ${tag}`, lead.account]);
    await owner.query(`INSERT INTO course_resource_version(institution_id,resource_id,version,filename,mime,bytes,note,uploaded_by)
      VALUES($1,$2,1,'lab-notes.txt','text/plain',$3,'First fictional version',$4)`, [f.institution, resource, Buffer.from("Fictional lab notes"), lead.account]);
    await owner.query("INSERT INTO bank_question(institution_id,id,owner_id,department_id,topic) VALUES($1,$2,$3,$4,$5)",
      [f.institution, question, lead.account, f.department, `Fictional filters ${tag}`]);
    await owner.query("INSERT INTO bank_question_version(institution_id,question_id,version,prompt,marks) VALUES($1,$2,1,'Fictional: design a low-pass filter.',5)",
      [f.institution, question]);

    // Owner sees their own items; colleagues are other current faculty only.
    const items = (await shareableItems(lead)).filter(item => [project, resource, question].includes(item.id));
    assert.deepEqual(items.map(item => item.kind).sort(), ["material", "project", "question"]);
    assert.equal((await shareableItems(colleague)).some(item => [project, resource, question].includes(item.id)), false);
    const options = (await collaboratorOptions(lead)).map(person => person.id);
    assert.ok(options.includes(same) && options.includes(far) && !options.includes(lead.account) && !options.includes(mechHead));
    assert.deepEqual(await collaboratorOptions(student), []);

    // Wrong role, other tenant, other person's item, self and non-colleague collaborators.
    await assert.rejects(async () => changeCollaboration(student, shareProject), /unavailable/);
    await assert.rejects(async () => changeCollaboration(hod, shareProject), /unavailable/);
    await assert.rejects(async () => changeCollaboration(tenant, shareProject), /unavailable/);
    await assert.rejects(async () => changeCollaboration(colleague, { ...shareProject, collaborator: far }), /your own current items/);
    await assert.rejects(async () => changeCollaboration(lead, { ...shareProject, kind: "question" }), /your own current items/);
    await assert.rejects(async () => changeCollaboration(lead, { ...shareProject, item: randomUUID() }), /your own current items/);
    await assert.rejects(async () => changeCollaboration(lead, { ...shareProject, collaborator: lead.account }), /other than yourself/);
    await assert.rejects(async () => changeCollaboration(lead, { ...shareProject, collaborator: student.account }), /current faculty colleague/);
    await assert.rejects(async () => changeCollaboration(lead, { ...shareProject, collaborator: tenant.account }), /current faculty colleague/);
    await assert.rejects(async () => changeCollaboration(lead, { ...shareProject, kind: "notes" }), ZodError);
    await assert.rejects(async () => changeCollaboration(lead, { ...shareProject, item: "not-an-id" }), ZodError);
    await assert.rejects(async () => changeCollaboration(lead, { ...shareProject, note: "x".repeat(501) }), ZodError);

    // A same-department colleague gets access at once; repeating or racing the share keeps one open share.
    const shared = await changeCollaboration(lead, shareProject);
    assert.deepEqual([shared.state, shared.existing], ["active", false]);
    const again = await changeCollaboration(lead, shareProject);
    assert.deepEqual([again.share, again.existing], [shared.share, true]);
    const raced = await Promise.all([changeCollaboration(lead, { ...shareProject, kind: "question", item: question }),
      changeCollaboration(lead, { ...shareProject, kind: "question", item: question })]);
    assert.equal(raced[0].share, raced[1].share);
    assert.equal(raced.filter(result => !result.existing).length, 1);
    const view = await sharedItem(colleague, shared.share);
    assert.equal(view?.kind, "project");
    if (view?.kind === "project") {
      assert.equal(view.summary, "Fictional antenna measurements summary");
      assert.deepEqual(view.milestones, [{ title: "Fictional bench test", due_on: "2027-01-15", done: false }]);
    }
    assert.deepEqual((await sharedWithMe(colleague)).map(s => s.id).sort(), [shared.share, raced[0].share].sort());
    const link = async (who: Scope, other: string) => (await collaborationNetwork(who)).find(p => p.id === other);
    assert.deepEqual([(await link(lead, same))?.shared_by_me, (await link(lead, same))?.shared_with_me], [2, 0]);
    assert.deepEqual([(await link(colleague, lead.account))?.shared_by_me, (await link(colleague, lead.account))?.shared_with_me], [0, 2]);
    for (const reader of [hod, office, student, tenant]) assert.deepEqual(await collaborationNetwork(reader), []);
    assert.equal(await link(peer, lead.account), undefined);
    // No leakage: other people, the owner, other roles and tenants read nothing through the share.
    for (const reader of [peer, outside, lead, hod, office, student, tenant]) {
      assert.equal(await sharedItem(reader, shared.share), null);
      assert.equal((await sharedWithMe(reader)).some(s => s.id === shared.share), false);
    }
    assert.equal(await sharedMaterialFile(colleague, shared.share), null);
    assert.equal((await sharesByMe(colleague)).length, 0);

    // A colleague in another department waits for the owner's department head.
    const material = await changeCollaboration(lead, { operation: "share", kind: "material", item: resource, collaborator: far });
    assert.equal(material.state, "awaiting_approval");
    assert.equal(await sharedItem(outside, material.share), null);
    assert.equal(await sharedMaterialFile(outside, material.share), null);
    assert.ok((await sharesAwaitingApproval(hod)).some(s => s.id === material.share));
    assert.equal((await sharesAwaitingApproval(otherHead)).some(s => s.id === material.share), false);
    assert.deepEqual(await sharesAwaitingApproval(lead), []);
    const decide = { operation: "decide", share: material.share, decision: "approve", reason: "Fictional joint lab course" };
    await assert.rejects(async () => changeCollaboration(otherHead, decide), /unavailable/);
    await assert.rejects(async () => changeCollaboration(office, decide), /unavailable/);
    await assert.rejects(async () => changeCollaboration(lead, decide), /unavailable/);
    await assert.rejects(async () => changeCollaboration({ ...hod, institution: f.otherInstitution }, decide), /unavailable/);
    await assert.rejects(async () => changeCollaboration(hod, { ...decide, reason: " " }), ZodError);
    await assert.rejects(async () => changeCollaboration(hod, { ...decide, decision: "maybe" }), ZodError);
    assert.equal((await changeCollaboration(hod, decide)).state, "active");
    await assert.rejects(async () => changeCollaboration(hod, decide), /unavailable/);
    const file = await sharedMaterialFile(outside, material.share);
    assert.equal(file?.bytes.toString(), "Fictional lab notes");
    assert.equal((await sharedItem(outside, material.share))?.kind, "material");
    assert.equal(await sharedMaterialFile(colleague, material.share), null);

    // Declined shares give no access; a later request can be made and then withdrawn.
    const asked = await changeCollaboration(lead, { operation: "share", kind: "question", item: question, collaborator: far });
    assert.equal(asked.state, "awaiting_approval");
    await changeCollaboration(hod, { operation: "decide", share: asked.share, decision: "decline", reason: "Fictional exam paper still in use" });
    assert.equal(await sharedItem(outside, asked.share), null);
    const declined = (await sharesByMe(lead)).find(s => s.id === asked.share);
    assert.deepEqual([declined?.state, declined?.decision_reason], ["declined", "Fictional exam paper still in use"]);
    await assert.rejects(async () => changeCollaboration(lead, { operation: "revoke", share: asked.share }), /unavailable/);
    const retry = await changeCollaboration(lead, { operation: "share", kind: "question", item: question, collaborator: far });
    assert.deepEqual([retry.state, retry.existing], ["awaiting_approval", false]);
    await changeCollaboration(lead, { operation: "revoke", share: retry.share });
    assert.equal((await sharesAwaitingApproval(hod)).some(s => s.id === retry.share), false);
    await assert.rejects(async () => changeCollaboration(hod, { operation: "decide", share: retry.share, decision: "approve", reason: "Too late" }), /unavailable/);

    // Ended memberships close access at once, for the collaborator and for the owner's items.
    await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [f.institution, far]);
    assert.equal(await sharedMaterialFile(outside, material.share), null);
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, far]);
    assert.ok(await sharedMaterialFile(outside, material.share));
    const { rows: ended } = await owner.query<{ id: string }>(`UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2
      AND role='faculty' AND ended_at IS NULL RETURNING id`, [f.institution, lead.account]);
    try {
      assert.equal(await sharedItem(colleague, shared.share), null);
      await assert.rejects(async () => changeCollaboration(lead, { operation: "revoke", share: shared.share }), /unavailable/);
    } finally {
      await owner.query("UPDATE membership SET ended_at=NULL WHERE id=ANY($1)", [ended.map(row => row.id)]);
    }

    // Revocation is owner-only, takes effect on the next read and cannot be repeated.
    const revoke = { operation: "revoke", share: shared.share };
    await assert.rejects(async () => changeCollaboration(colleague, revoke), /unavailable/);
    await assert.rejects(async () => changeCollaboration(peer, revoke), /unavailable/);
    await assert.rejects(async () => changeCollaboration(hod, revoke), /unavailable/);
    await changeCollaboration(lead, revoke);
    assert.equal(await sharedItem(colleague, shared.share), null);
    assert.equal((await sharedWithMe(colleague)).some(s => s.id === shared.share), false);
    await assert.rejects(async () => changeCollaboration(lead, revoke), /unavailable/);
    assert.equal((await sharesByMe(lead)).find(s => s.id === shared.share)?.state, "revoked");
    assert.equal((await link(lead, same))?.shared_by_me, 1, "a revoked share leaves the network");

    // Withdrawn material is no longer readable through an approved share.
    await withdrawResource(lead, resource);
    assert.equal(await sharedMaterialFile(outside, material.share), null);
    assert.equal(await sharedItem(outside, material.share), null);

    // Audit holds metadata only.
    const { rows: audits } = await owner.query<{ action: string; subject_id: string }>(`SELECT action,subject_id FROM audit_event
      WHERE institution_id=$1 AND entity_id IN (SELECT id FROM collaboration_share WHERE institution_id=$1 AND owner_id=$2
        AND coalesce(project_id,resource_id,question_id)=ANY($3)) ORDER BY id`, [f.institution, lead.account, [project, resource, question]]);
    assert.deepEqual(audits.map(row => row.action), ["collaboration.shared", "collaboration.shared", "collaboration.approval_requested", "collaboration.approved",
      "collaboration.approval_requested", "collaboration.declined", "collaboration.approval_requested", "collaboration.revoked", "collaboration.revoked"]);
  } finally {
    await owner.query("DELETE FROM collaboration_share WHERE institution_id=$1 AND coalesce(project_id,resource_id,question_id)=ANY($2)", [f.institution, [project, resource, question]]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [f.institution, resource]);
    await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [f.institution, resource]);
    await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [f.institution, resource]);
    await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=$2", [f.institution, question]);
    await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=$2", [f.institution, question]);
    await owner.query("DELETE FROM research_milestone WHERE institution_id=$1 AND project_id=$2", [f.institution, project]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=$2", [f.institution, project]);
    await owner.query("DELETE FROM audit_event WHERE actor_id=ANY($1) OR subject_id=ANY($1)", [temps]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, temps]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, temps]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [temps]);
  }
});

test("shared material immediately follows department, suspension and source-teaching access",async()=>{
  const [lead,peer,hod,admin]=await Promise.all([actor("faculty","faculty"),actor("replacement","faculty"),actor("hod","hod"),actor("admin","admin")]);
  const resource=randomUUID(),suspension=randomUUID();let share="";
  try{
    await owner.query("INSERT INTO course_resource (institution_id,id,offering_id,title,created_by) VALUES ($1,$2,$3,'Fictional current access material',$4)",[f.institution,resource,f.offering,lead.account]);
    await owner.query("INSERT INTO course_resource_version (institution_id,resource_id,version,filename,mime,bytes,uploaded_by) VALUES ($1,$2,1,'fictional.txt','text/plain',$3,$4)",[f.institution,resource,Buffer.from('Fictional research'),lead.account]);
    const saved=await changeCollaboration(lead,{operation:"share",kind:"material",item:resource,collaborator:peer.account});share=saved.share;
    if(saved.state==='awaiting_approval')await changeCollaboration(hod,{operation:"decide",share,decision:"approve",reason:"Fictional collaboration"});
    assert.ok(await sharedMaterialFile(peer,share));
    await owner.query("INSERT INTO account_suspension (institution_id,id,account_id,reason,suspended_by) VALUES ($1,$2,$3,'Fictional suspension',$4)",[f.institution,suspension,peer.account,admin.account]);
    assert.equal(await sharedItem(peer,share),null);assert.equal(await sharedMaterialFile(peer,share),null);
    await owner.query("DELETE FROM account_suspension WHERE institution_id=$1 AND id=$2",[f.institution,suspension]);
    await owner.query("UPDATE department SET active=false WHERE institution_id=$1 AND id=$2",[f.institution,f.department]);
    try{assert.equal(await sharedItem(peer,share),null);assert.ok(!(await shareableItems(lead)).some(row=>row.id===resource));assert.ok(!(await sharesByMe(lead)).some(row=>row.id===share));}finally{await owner.query("UPDATE department SET active=true WHERE institution_id=$1 AND id=$2",[f.institution,f.department]);}
    await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[f.institution,f.offering,lead.account]);
    try{assert.equal(await sharedMaterialFile(peer,share),null);}finally{await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[f.institution,f.offering,lead.account]);}
    assert.ok(await sharedMaterialFile(peer,share));
  }finally{
    await owner.query("DELETE FROM account_suspension WHERE institution_id=$1 AND id=$2",[f.institution,suspension]);
    if(share)await owner.query("DELETE FROM collaboration_share WHERE institution_id=$1 AND id=$2",[f.institution,share]);
    await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2",[f.institution,resource]);
    await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2",[f.institution,resource]);
  }
});
