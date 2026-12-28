// covers: SL-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeDiscussion, courseDiscussion } from "../lib/discussions";
import { changeCommunityDiscussion as change, communityDiscussion, moderationQueue, myReports } from "../lib/community-discussions";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "replacement", "admin", "hod", "principal", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

const i = f.institution;
async function cleanup(posts: string[], courses: string[] = []) {
  const all = [...posts, ...courses];
  const reports = (await owner.query("SELECT id FROM discussion_report WHERE institution_id=$1 AND coalesce(course_post_id,community_post_id)=ANY($2::uuid[])", [i, all])).rows.map(r => r.id);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, [...all, ...reports]]);
  await owner.query("DELETE FROM discussion_report WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, reports]);
  await owner.query("DELETE FROM community_discussion WHERE institution_id=$1 AND thread_id=ANY($2::uuid[])", [i, posts]);
  await owner.query("DELETE FROM community_discussion WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, posts]);
  await owner.query("DELETE FROM course_discussion WHERE institution_id=$1 AND thread_id=ANY($2::uuid[])", [i, courses]);
  await owner.query("DELETE FROM course_discussion WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, courses]);
}

test("campus discussions: current students, teachers and the office post; a student reports and the office hides with a reason", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), riya = as("faculty", "faculty"), admin = as("admin", "admin");
  const posts: string[] = [];
  try {
    for (const who of [as("hod", "hod"), as("principal", "principal"), as("student", "student", f.otherInstitution), as("student", "faculty")])
      await assert.rejects(change(who, { operation: "start", title: "Not allowed", body: "Hi" }), /unavailable|out of date|can do this/);
    await assert.rejects(change(asha, { operation: "start", title: " ", body: "Hi" }));
    const thread = await change(riya, { operation: "start", title: "Fest volunteers", body: "Who can help with the stage lights?" });
    posts.push(thread);
    const reply = await change(neel, { operation: "reply", thread, body: "Selling old exam answers, DM me" });
    posts.push(reply);
    posts.push(await change(admin, { operation: "reply", thread, body: "Sign-up sheet is at the office." }));
    await assert.rejects(change(asha, { operation: "reply", thread: reply, body: "Nested" }), /unavailable|out of date|can do this/, "replies are one level deep");
    assert.equal((await communityDiscussion(asha, null))!.threads.find(t => t.id === thread)?.replies.length, 2);
    assert.equal((await communityDiscussion(as("tenant", "student", f.otherInstitution), null))!.threads.some(t => t.id === thread), false);
    assert.equal(await communityDiscussion(as("hod", "hod"), null), null);

    // Reporting: students only, posts they did not write, once while open.
    for (const who of [riya, admin, as("hod", "hod")]) await assert.rejects(change(who, { operation: "report", kind: "community", post: reply, reason: "Spam" }), /unavailable|out of date|can do this/);
    await assert.rejects(change(neel, { operation: "report", kind: "community", post: reply, reason: "Mine" }), /unavailable|out of date|can do this/);
    await assert.rejects(change(as("tenant", "student", f.otherInstitution), { operation: "report", kind: "community", post: reply, reason: "Spam" }), /unavailable|out of date|can do this/);
    const report = await change(asha, { operation: "report", kind: "community", post: reply, reason: "Offering to sell exam answers" });
    await assert.rejects(change(asha, { operation: "report", kind: "community", post: reply, reason: "Again" }), /already reported/);
    assert.equal((await communityDiscussion(asha, null))!.threads.find(t => t.id === thread)!.replies[0].reported, true);

    const queue = await moderationQueue(admin);
    assert.deepEqual(queue.filter(r => r.id === report).map(r => [r.place, r.author, r.reporter, r.reason]), [["Campus discussion", "Neel Das", "Asha Sen", "Offering to sell exam answers"]]);
    for (const who of [riya, asha, neel]) assert.equal((await moderationQueue(who)).some(r => r.id === report), false);
    for (const who of [riya, asha, as("admin", "admin", f.otherInstitution)])
      await assert.rejects(change(who, { operation: "resolve", report, outcome: "hidden", note: "Academic dishonesty" }), /unavailable|resolved|out of date|can do this/);
    await assert.rejects(change(riya, { operation: "hide", post: reply, reason: "No" }), /unavailable|out of date|can do this/, "only the office moderates campus posts");

    await change(admin, { operation: "resolve", report, outcome: "hidden", note: "Offers to sell exam answers" });
    await assert.rejects(change(admin, { operation: "resolve", report, outcome: "kept", note: "Again" }), /already been resolved/);
    const seen = (await communityDiscussion(asha, null))!.threads.find(t => t.id === thread)!.replies[0];
    assert.deepEqual([seen.hidden, seen.body, seen.hidden_reason], [true, null, null]);
    const office = (await communityDiscussion(admin, null))!.threads.find(t => t.id === thread)!.replies[0];
    assert.deepEqual([office.body, office.hidden_reason], ["Selling old exam answers, DM me", "Offers to sell exam answers"]);
    assert.equal((await myReports(asha)).find(r => r.id === report)?.outcome, "hidden");
    await assert.rejects(change(asha, { operation: "report", kind: "community", post: reply, reason: "Hidden already" }), /unavailable|out of date|can do this/);
    const audits = await owner.query("SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]) ORDER BY occurred_at", [i, [reply, report]]);
    assert.deepEqual(audits.rows.map(r => r.action), ["discussion.reply", "discussion.report", "discussion.hide", "discussion.resolve"]);
    assert.equal(audits.rows.at(-1).subject_id, neel.account);
  } finally {
    await cleanup(posts);
  }
});

test("club discussions are for active members; club officers moderate under a current grant", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), admin = as("admin", "admin"), riya = as("faculty", "faculty");
  const club = randomUUID(), posts: string[] = [];
  try {
    await owner.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
      VALUES ($1,$2,$3,'technical',$4,'Fictional','Fictional','open','campus','approved')`, [i, club, admin.account, `Robotics ${club.slice(0, 6)}`]);
    await owner.query("INSERT INTO club (institution_id,id) VALUES ($1,$2)", [i, club]);
    await owner.query("INSERT INTO club_member (institution_id,club_id,account_id,state) VALUES ($1,$2,$3,'active'),($1,$2,$4,'active')", [i, club, asha.account, neel.account]);
    await owner.query("INSERT INTO club_grant (institution_id,club_id,account_id,kind) VALUES ($1,$2,$3,'officer')", [i, club, neel.account]);

    for (const who of [riya, as("tenant", "student", f.otherInstitution), as("principal", "principal")])
      await assert.rejects(change(who, { operation: "start", club, title: "Hi", body: "Hi" }), /unavailable|out of date|can do this/);
    assert.equal(await communityDiscussion(riya, club), null, "not a member");
    const thread = await change(asha, { operation: "start", club, title: "Line follower build", body: "Parts list attached in the next post." });
    posts.push(thread);
    const reply = await change(asha, { operation: "reply", thread, body: "Off-topic advert" });
    posts.push(reply);
    assert.equal((await communityDiscussion(neel, club))!.moderate, true);
    assert.equal((await communityDiscussion(asha, club))!.moderate, false);
    assert.equal((await communityDiscussion(admin, club))!.moderate, true);
    assert.equal((await communityDiscussion(asha, null))!.threads.some(t => t.id === thread), false, "club posts stay out of the campus space");

    await assert.rejects(change(asha, { operation: "hide", post: reply, reason: "x" }), /unavailable|out of date|can do this/);
    const report = await change(neel, { operation: "report", kind: "community", post: reply, reason: "Advert" });
    assert.equal((await moderationQueue(neel)).some(r => r.id === report), true, "the officer sees reports in the club");
    // An ended grant removes moderation at once.
    await owner.query("UPDATE club_grant SET ended_at=now() WHERE institution_id=$1 AND club_id=$2 AND account_id=$3", [i, club, neel.account]);
    assert.equal((await moderationQueue(neel)).some(r => r.id === report), false);
    await assert.rejects(change(neel, { operation: "resolve", report, outcome: "kept", note: "Fine" }), /unavailable|out of date|can do this/);
    await owner.query("UPDATE club_grant SET ended_at=NULL WHERE institution_id=$1 AND club_id=$2 AND account_id=$3", [i, club, neel.account]);
    await change(neel, { operation: "resolve", report, outcome: "kept", note: "Relevant to the build" });
    assert.equal((await communityDiscussion(asha, club))!.threads[0].replies[0].hidden, false);
    await change(admin, { operation: "hide", post: reply, reason: "Advert" });

    // Leaving the club closes reading and posting.
    await owner.query("UPDATE club_member SET state='ended' WHERE institution_id=$1 AND club_id=$2 AND account_id=$3", [i, club, asha.account]);
    assert.equal(await communityDiscussion(asha, club), null);
    await assert.rejects(change(asha, { operation: "reply", thread, body: "Still here?" }), /unavailable|out of date|can do this/);
  } finally {
    await cleanup(posts);
    await owner.query("DELETE FROM club_grant WHERE institution_id=$1 AND club_id=$2", [i, club]);
    await owner.query("DELETE FROM club_member WHERE institution_id=$1 AND club_id=$2", [i, club]);
    await owner.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [i, club]);
    await owner.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [i, club]);
  }
});

test("a student on the course reports a course post; a teacher on the course resolves it", async () => {
  const asha = as("student", "student"), riya = as("faculty", "faculty"), admin = as("admin", "admin");
  const courses: string[] = [];
  try {
    const thread = await changeDiscussion(riya, { operation: "start", offering: f.offering, title: "Lab rules", body: "Bring your own probes." });
    courses.push(thread);
    await assert.rejects(change(as("outsider", "student"), { operation: "report", kind: "course", post: thread, reason: "Spam" }), /unavailable|out of date|can do this/, "not on the roster");
    const report = await change(asha, { operation: "report", kind: "course", post: thread, reason: "Contradicts the lab manual" });
    assert.deepEqual((await moderationQueue(riya)).filter(r => r.id === report).map(r => r.place.startsWith("Course: ")), [true]);
    for (const who of [admin, as("replacement", "faculty")]) {
      assert.equal((await moderationQueue(who)).some(r => r.id === report), false);
      await assert.rejects(change(who, { operation: "resolve", report, outcome: "hidden", note: "x" }), /unavailable|out of date|can do this/);
    }
    await change(riya, { operation: "resolve", report, outcome: "hidden", note: "Superseded by the manual" });
    const post = (await courseDiscussion(asha, f.offering))!.find(t => t.id === thread)!;
    assert.deepEqual([post.hidden, post.body], [true, null]);
    assert.equal((await courseDiscussion(riya, f.offering))!.find(t => t.id === thread)!.hidden_reason, "Superseded by the manual");
  } finally {
    await cleanup([], courses);
  }
});
