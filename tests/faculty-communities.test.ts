// covers: FC-024
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { changeFacultyGroup, groupDetail, groupDirectory, inviteOptions, myGroups } from "../lib/faculty-communities";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, owner } from "./aura-catalog-support";

after(async () => { await Promise.all([owner.end(), db.end()]); });

test("restricted faculty groups review drafts and release immutable numbered versions", async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  const [lead, peer, hod, office, student, tenant] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("hod", "hod"),
    actor("admin", "admin"), actor("student", "student"), actor("tenant", "faculty", f.otherInstitution)]);
  const tag = randomUUID().slice(0, 8);
  const temps = [randomUUID(), randomUUID(), randomUUID()];
  const [third, fourth, stranger]: Scope[] = temps.map(account => ({ institution: f.institution, account, role: "faculty" }));
  const name = `Fictional signal processing circle ${tag}`;
  let group = "";
  const drafts: string[] = [];
  try {
    for (const [n, id] of temps.entries()) {
      await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `Fictional colleague ${n + 1} ${tag}`, `${id}@nexus.example.invalid`]);
      await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'faculty')", [f.institution, id]);
    }
    const create = { operation: "create", name, purpose: "Fictional reading group for filter design drafts." };
    for (const scope of [student, hod, office, tenant]) await assert.rejects(async () => changeFacultyGroup(scope, create), /unavailable/);
    await assert.rejects(async () => changeFacultyGroup(lead, { ...create, name: " " }), ZodError);
    group = (await changeFacultyGroup(lead, create)).id;
    await assert.rejects(async () => changeFacultyGroup(peer, { ...create, name: name.toUpperCase() }), /already exists/);

    // Names are visible to department heads and the office; content only to members.
    assert.equal((await myGroups(lead)).find(g => g.id === group)?.mine, true);
    for (const scope of [hod, office]) {
      const listed = (await groupDirectory(scope)).find(g => g.id === group);
      assert.deepEqual([listed?.name, listed?.members, Object.keys(listed ?? {}).includes("purpose")], [name, 1, false]);
      assert.equal(await groupDetail(scope, group), null);
    }
    assert.deepEqual(await groupDirectory(lead), []);
    assert.deepEqual(await groupDirectory({ ...hod, institution: f.otherInstitution }), []);
    for (const scope of [peer, stranger, student, tenant, { ...tenant, institution: f.institution }]) assert.equal(await groupDetail(scope, group), null);

    // Invitations: owner only, current colleagues only, idempotent, and must be accepted before they expire.
    const invite = (invitee: string) => ({ operation: "invite", group, invitee });
    await assert.rejects(async () => changeFacultyGroup(peer, invite(third.account)), /unavailable/);
    await assert.rejects(async () => changeFacultyGroup(lead, invite(student.account)), /current faculty colleague/);
    await assert.rejects(async () => changeFacultyGroup(lead, invite(tenant.account)), /current faculty colleague/);
    await assert.rejects(async () => changeFacultyGroup(lead, invite(lead.account)), /already in this group/);
    assert.ok((await inviteOptions(lead, group)).some(p => p.id === peer.account));
    assert.deepEqual(await inviteOptions(peer, group), []);
    assert.equal((await changeFacultyGroup(lead, invite(peer.account))).existing, undefined);
    assert.equal((await changeFacultyGroup(lead, invite(peer.account))).existing, true);
    assert.equal((await inviteOptions(lead, group)).some(p => p.id === peer.account), false);
    assert.equal((await myGroups(peer)).find(g => g.id === group)?.state, "invited");
    assert.equal(await groupDetail(peer, group), null);
    await assert.rejects(async () => changeFacultyGroup(peer, { operation: "post", group, body: "Hello" }), /unavailable/);
    await assert.rejects(async () => changeFacultyGroup(stranger, { operation: "respond", group, decision: "accept" }), /expired or is no longer open/);
    await changeFacultyGroup(peer, { operation: "respond", group, decision: "accept" });
    await assert.rejects(async () => changeFacultyGroup(peer, { operation: "respond", group, decision: "accept" }), /no longer open/);
    await changeFacultyGroup(lead, invite(third.account));
    await owner.query("UPDATE faculty_group_member SET expires_at=now()-interval '1 minute' WHERE institution_id=$1 AND group_id=$2 AND account_id=$3",
      [f.institution, group, third.account]);
    assert.equal((await myGroups(third)).some(g => g.id === group), false);
    await assert.rejects(async () => changeFacultyGroup(third, { operation: "respond", group, decision: "accept" }), /expired/);
    await changeFacultyGroup(lead, invite(third.account));
    await changeFacultyGroup(third, { operation: "respond", group, decision: "accept" });
    await changeFacultyGroup(lead, invite(fourth.account));
    await changeFacultyGroup(fourth, { operation: "respond", group, decision: "decline" });
    assert.equal((await myGroups(fourth)).some(g => g.id === group), false);

    // Posts reach members only.
    await assert.rejects(async () => changeFacultyGroup(lead, { operation: "post", group, body: "x".repeat(2001) }), ZodError);
    await changeFacultyGroup(lead, { operation: "post", group, body: "Fictional reading for next week." });
    assert.equal((await groupDetail(peer, group))?.posts[0].body, "Fictional reading for next week.");
    assert.equal(await groupDetail(stranger, group), null);

    // Draft review and release rules.
    const draft = (await changeFacultyGroup(peer, { operation: "submit", group, title: "Fictional abstract", body: "First fictional abstract." })).id;
    drafts.push(draft);
    await assert.rejects(async () => changeFacultyGroup(stranger, { operation: "submit", group, title: "x", body: "y" }), /unavailable/);
    const review = (revision: number, decision: string, comment?: string) => ({ operation: "review", draft, revision, decision, comment });
    const release = (revision: number) => ({ operation: "release", draft, revision });
    await assert.rejects(async () => changeFacultyGroup(peer, review(1, "approve")), /another member/);
    await assert.rejects(async () => changeFacultyGroup(stranger, review(1, "approve")), /unavailable/);
    await assert.rejects(async () => changeFacultyGroup(third, review(1, "changes")), ZodError);
    await assert.rejects(async () => changeFacultyGroup(third, review(1, "veto", "No")), ZodError);
    await assert.rejects(async () => changeFacultyGroup(lead, release(1)), /needs an approval/);
    await changeFacultyGroup(lead, review(1, "approve"));
    await assert.rejects(async () => changeFacultyGroup(lead, release(1)), /other than the author and you/);
    await changeFacultyGroup(third, review(1, "comment", "Fictional note on the second paragraph."));
    await changeFacultyGroup(third, review(1, "changes", "Fictional: cite the measurement setup."));
    await assert.rejects(async () => changeFacultyGroup(lead, release(1)), /asked for changes/);
    await assert.rejects(async () => changeFacultyGroup(third, { operation: "revise", draft, body: "Not mine" }), /unavailable/);
    assert.equal((await changeFacultyGroup(peer, { operation: "revise", draft, body: "Second fictional abstract with setup." })).version, 2);
    await assert.rejects(async () => changeFacultyGroup(third, review(1, "approve")), /newer revision/);
    await changeFacultyGroup(third, review(2, "changes", "Still missing the setup."));
    await changeFacultyGroup(third, review(2, "approve"));
    await changeFacultyGroup(third, review(2, "approve"));
    await assert.rejects(async () => changeFacultyGroup(peer, release(2)), /unavailable/);
    await assert.rejects(async () => changeFacultyGroup(lead, release(1)), /newer revision/);
    assert.deepEqual(await changeFacultyGroup(lead, release(2)), { id: draft, version: 1 });
    assert.deepEqual(await changeFacultyGroup(lead, release(2)), { id: draft, version: 1, existing: true });
    const detail = await groupDetail(third, group);
    const shown = detail?.drafts.find(d => d.id === draft);
    assert.deepEqual(shown?.releases.map(r => [r.version, r.revision, r.body]), [[1, 2, "Second fictional abstract with setup."]]);
    assert.equal(shown?.reviews.filter(r => r.revision === 2 && r.kind !== "comment").length, 1);

    // Released versions and revisions are immutable.
    await assert.rejects(async () => owner.query("UPDATE faculty_group_release SET body='changed' WHERE institution_id=$1 AND draft_id=$2", [f.institution, draft]), /cannot be changed/);
    await assert.rejects(async () => owner.query("UPDATE faculty_group_draft_revision SET body='changed' WHERE institution_id=$1 AND draft_id=$2", [f.institution, draft]), /cannot be changed/);

    // A removed reviewer's approval stops counting, and they lose access at once.
    await changeFacultyGroup(peer, { operation: "revise", draft, body: "Third fictional abstract." });
    await changeFacultyGroup(third, review(3, "approve"));
    await assert.rejects(async () => changeFacultyGroup(peer, { operation: "remove", group, member: third.account }), /unavailable/);
    await changeFacultyGroup(lead, { operation: "remove", group, member: third.account });
    await assert.rejects(async () => changeFacultyGroup(lead, { operation: "remove", group, member: third.account }), /unavailable/);
    assert.equal(await groupDetail(third, group), null);
    await assert.rejects(async () => changeFacultyGroup(third, review(3, "comment", "Late")), /unavailable/);
    await assert.rejects(async () => changeFacultyGroup(lead, release(3)), /needs an approval/);
    await changeFacultyGroup(lead, invite(stranger.account));
    await changeFacultyGroup(stranger, { operation: "respond", group, decision: "accept" });
    await changeFacultyGroup(stranger, review(3, "approve"));
    const raced = await Promise.all([changeFacultyGroup(lead, release(3)), changeFacultyGroup(lead, release(3))]);
    assert.deepEqual(raced.map(r => r.version), [2, 2]);
    assert.equal(raced.filter(r => r.existing).length, 1);
    assert.deepEqual((await groupDetail(lead, group))?.drafts[0].releases.map(r => r.version), [2, 1]);

    // Ended faculty membership closes access; leaving works for members, never for the owner.
    await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [f.institution, stranger.account]);
    assert.equal(await groupDetail(stranger, group), null);
    await assert.rejects(async () => changeFacultyGroup(stranger, { operation: "post", group, body: "Hello" }), /unavailable/);
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, stranger.account]);
    assert.ok(await groupDetail(stranger, group));
    await assert.rejects(async () => changeFacultyGroup(lead, { operation: "leave", group }), /owner stays/);
    await assert.rejects(async () => changeFacultyGroup(lead, { operation: "remove", group, member: lead.account }), /owner stays/);
    await changeFacultyGroup(peer, { operation: "leave", group });
    assert.equal(await groupDetail(peer, group), null);
    assert.equal((await myGroups(peer)).some(g => g.id === group), false);
    assert.equal((await groupDirectory(hod)).find(g => g.id === group)?.members, 2);

    // Audit is metadata only: actions and identifiers, never post or draft text.
    const { rows } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2) ORDER BY id",
      [f.institution, [group, draft]]);
    const actions = rows.map(row => row.action);
    for (const action of ["faculty_group.created", "faculty_group.invited", "faculty_group.joined", "faculty_group.declined", "faculty_group.draft_submitted",
      "faculty_group.review_changes", "faculty_group.review_approve", "faculty_group.released", "faculty_group.removed", "faculty_group.left"]) assert.ok(actions.includes(action), action);
    assert.equal(actions.filter(action => action === "faculty_group.released").length, 2);
  } finally {
    if (group) {
      const args = [f.institution, group];
      await owner.query("DELETE FROM faculty_group_release WHERE institution_id=$1 AND draft_id IN (SELECT id FROM faculty_group_draft WHERE institution_id=$1 AND group_id=$2)", args);
      await owner.query("DELETE FROM faculty_group_review WHERE institution_id=$1 AND draft_id IN (SELECT id FROM faculty_group_draft WHERE institution_id=$1 AND group_id=$2)", args);
      await owner.query("DELETE FROM faculty_group_draft_revision WHERE institution_id=$1 AND draft_id IN (SELECT id FROM faculty_group_draft WHERE institution_id=$1 AND group_id=$2)", args);
      await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=$2 OR entity_id IN (SELECT id FROM faculty_group_draft WHERE institution_id=$1 AND group_id=$2)
        OR entity_id IN (SELECT id FROM faculty_group_post WHERE institution_id=$1 AND group_id=$2))`, args);
      await owner.query("DELETE FROM faculty_group_draft WHERE institution_id=$1 AND group_id=$2", args);
      await owner.query("DELETE FROM faculty_group_post WHERE institution_id=$1 AND group_id=$2", args);
      await owner.query("DELETE FROM faculty_group_member WHERE institution_id=$1 AND group_id=$2", args);
      await owner.query("DELETE FROM faculty_group WHERE institution_id=$1 AND id=$2", args);
    }
    await owner.query("DELETE FROM audit_event WHERE actor_id=ANY($1) OR subject_id=ANY($1)", [temps]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, temps]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [temps]);
  }
});
