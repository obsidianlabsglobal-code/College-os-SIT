// covers: SL-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeDiscussion, courseDiscussion } from "../lib/discussions";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = fixtures.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "replacement", "admin", "tenant", "hod"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

const offering = fixtures.offering;
async function cleanup(posts: string[]) {
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [fixtures.institution, posts]);
  await owner.query("DELETE FROM course_discussion WHERE institution_id=$1 AND thread_id=ANY($2::uuid[])", [fixtures.institution, posts]);
  await owner.query("DELETE FROM course_discussion WHERE institution_id=$1 AND id=ANY($2::uuid[])", [fixtures.institution, posts]);
}

test("people on the course roster start threads and reply; nobody else can read or write", async () => {
  const asha = as("student", "student"), riya = as("faculty", "faculty"), neel = as("outsider", "student");
  const posts: string[] = [];
  try {
    for (const who of [neel, as("replacement", "faculty"), as("admin", "admin"), as("hod", "hod"), as("tenant", "student"),
      as("faculty", "faculty", fixtures.otherInstitution), { ...asha, role: "faculty" as const }])
      await assert.rejects(changeDiscussion(who, { operation: "start", offering, title: "Not allowed", body: "Hello" }), /unavailable|out of date|can do this/);
    await assert.rejects(changeDiscussion(asha, { operation: "start", offering, title: " ", body: "Hello" }));
    await assert.rejects(changeDiscussion(asha, { operation: "start", offering, title: "Too long", body: "x".repeat(4001) }));

    const thread = await changeDiscussion(asha, { operation: "start", offering, title: "Lab 3 phasor diagram", body: "Is the current leading or lagging in part (b)?" });
    posts.push(thread);
    posts.push(await changeDiscussion(riya, { operation: "reply", thread, body: "Lagging: the load is inductive." }));
    posts.push(await changeDiscussion(asha, { operation: "reply", thread, body: "Thanks, that fixes my diagram." }));
    await assert.rejects(changeDiscussion(neel, { operation: "reply", thread, body: "Me too" }), /unavailable|out of date|can do this/);
    await assert.rejects(changeDiscussion(asha, { operation: "reply", thread: posts[1], body: "Nested" }), /unavailable|out of date|can do this/, "replies are one level deep");

    const view = await courseDiscussion(asha, offering);
    const mine = view!.find(row => row.id === thread)!;
    assert.equal(mine.title, "Lab 3 phasor diagram");
    assert.equal(mine.mine, true);
    assert.deepEqual(mine.replies.map(r => [r.author_role, r.body]), [["faculty", "Lagging: the load is inductive."], ["student", "Thanks, that fixes my diagram."]]);
    assert.deepEqual(await courseDiscussion(neel, offering), []);
    assert.deepEqual(await courseDiscussion(as("admin", "admin"), offering), null);
    assert.deepEqual(await courseDiscussion(as("faculty", "faculty", fixtures.otherInstitution), offering), []);
    assert.equal((await courseDiscussion(asha, fixtures.otherOffering))!.some(row => row.id === thread), false);

    // An ended roster entry closes reading and writing.
    await owner.query("UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student' AND ended_at IS NULL",
      [fixtures.institution, offering, asha.account]);
    try {
      await assert.rejects(changeDiscussion(asha, { operation: "reply", thread, body: "Still here?" }), /unavailable|out of date|can do this/);
      assert.deepEqual(await courseDiscussion(asha, offering), []);
    } finally {
      await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'",
        [fixtures.institution, offering, asha.account]);
    }
    const audits = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [fixtures.institution, thread]);
    assert.deepEqual(audits.rows, [{ action: "discussion.start", actor_id: asha.account }]);
  } finally {
    await cleanup(posts);
  }
});

test("only a teacher on the course hides a post; students then see it as removed, the teacher keeps text and reason", async () => {
  const asha = as("student", "student"), riya = as("faculty", "faculty");
  const posts: string[] = [];
  try {
    const thread = await changeDiscussion(asha, { operation: "start", offering, title: "Exam answers", body: "Sharing the answers here." });
    posts.push(thread);
    const reply = await changeDiscussion(asha, { operation: "reply", thread, body: "Off-topic remark." });
    posts.push(reply);
    for (const who of [asha, as("outsider", "student"), as("replacement", "faculty"), as("admin", "admin"), as("faculty", "faculty", fixtures.otherInstitution)])
      await assert.rejects(changeDiscussion(who, { operation: "hide", post: reply, reason: "Off topic" }), /unavailable|out of date|can do this/);
    await assert.rejects(changeDiscussion(riya, { operation: "hide", post: reply, reason: "" }));
    await changeDiscussion(riya, { operation: "hide", post: reply, reason: "Off topic for this course." });
    await assert.rejects(changeDiscussion(riya, { operation: "hide", post: reply, reason: "Again" }), /unavailable|out of date|can do this/);
    await changeDiscussion(riya, { operation: "hide", post: thread, reason: "Shares assessment answers." });
    await assert.rejects(changeDiscussion(asha, { operation: "reply", thread, body: "Why?" }), /unavailable|out of date|can do this/, "a hidden thread takes no replies");

    const student = (await courseDiscussion(asha, offering))!.find(row => row.id === thread)!;
    assert.deepEqual([student.hidden, student.title, student.body, student.hidden_reason], [true, null, null, null]);
    assert.deepEqual(student.replies.map(r => [r.hidden, r.body]), [[true, null]]);
    const teacher = (await courseDiscussion(riya, offering))!.find(row => row.id === thread)!;
    assert.deepEqual([teacher.title, teacher.body, teacher.hidden_reason], ["Exam answers", "Sharing the answers here.", "Shares assessment answers."]);

    const audits = await owner.query("SELECT action,actor_id,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [fixtures.institution, reply]);
    assert.deepEqual(audits.rows.map(r => [r.action, r.actor_id, r.subject_id]),
      [["discussion.reply", asha.account, null], ["discussion.hide", riya.account, asha.account]]);
  } finally {
    await cleanup(posts);
  }
});
