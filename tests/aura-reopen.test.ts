// covers: AI-009, AI-019, AGST-002
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { agentRun, agentRuns, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { askRun, askRuns, recordAsk } from "../lib/aura/ask";
import { db } from "../lib/db";
import { classroom, type Classroom } from "./aura-attendance-support";

// What a stored AURA answer shows when it is opened again: only what its owner may still read.
let room: Classroom;
before(async () => { room = await classroom([{ name: "Fictional Signals", present: 9, absent: 1, left: 5 }, { name: "Fictional Networks", present: 8, absent: 2, left: 5 }]); });
after(async () => { try { await room?.done(); } finally { await db.end(); } });

const leave = (o: number, ended: boolean, role = "student") => room.owner.query(`UPDATE roster SET ended_at=${ended ? "clock_timestamp()" : "NULL"} WHERE institution_id=$1 AND offering_id=$2 AND role=$3`,
  [room.institution, room.offerings[o], role]);

test("an agent answer copied from a course closes as soon as its owner leaves that course", async () => {
  const course = await runAgent(room.student, "learning-assistant", { course: room.offerings[0] }), day = await runAgent(room.student, "daily-planner", { day: "today" });
  assert.match(JSON.stringify((await agentRun(room.student, course))!.preview), /Fictional Signals/);
  assert.ok((await agentRun(room.student, day))!.preview);
  try {
    await leave(0, true);
    for (const id of [course, day]) {
      const run = (await agentRun(room.student, id))!;
      assert.deepEqual([run.preview, run.draft, run.expired], [null, null, true], "the copied records are gone, what ran is still listed");
    }
    assert.ok((await agentRuns(room.student)).every(run => run.preview === null));
    const fresh = await runAgent(room.student, "daily-planner", { day: "today" });
    assert.ok((await agentRun(room.student, fresh))!.preview, "an answer made after leaving is read from what is left, so it opens");
  } finally { await leave(0, false); }
  assert.ok((await agentRun(room.student, course))!.preview, "back on the course");
});

test("a teacher's agent answer closes the same way, and its draft can't be confirmed", async () => {
  const id = await runAgent(room.teacher, "faculty-reporting", {});
  assert.ok((await agentRun(room.teacher, id))!.preview);
  const draft = await runAgent(room.student, "student-services", { kind: "letter", details: "Fictional letter" });
  assert.equal((await agentRun(room.student, draft))!.state, "awaiting_confirmation");
  try {
    await leave(1, true, "faculty");
    assert.equal((await agentRun(room.teacher, id))!.preview, null);
    assert.ok((await agentRun(room.student, draft))!.draft, "someone else leaving changes nothing");
    await leave(1, true);
    await assert.rejects(() => decideAgentRun(room.student, draft, "confirmed"), /expired/);
    assert.equal((await room.owner.query("SELECT 1 FROM service_request WHERE institution_id=$1 AND student_id=$2", [room.institution, room.student.account])).rowCount, 0);
  } finally { await leave(1, false); await leave(1, false, "faculty"); }
});

test("one Ask AURA question is stored once, however often its form arrives, and only its owner opens it", async () => {
  const id = randomUUID(), question = "my attendance";
  const all = await Promise.all([1, 2, 3].map(() => recordAsk(room.student, question, "Asia/Kolkata", id)));
  assert.deepEqual(all.map(run => run.id), [id, id, id]);
  assert.equal((await askRuns(room.student)).filter(run => run.question === question).length, 1);
  assert.equal((await askRun(room.student, id))?.question, question);
  for (const other of [room.teacher, { ...room.student, role: "faculty" as const }]) assert.equal(await askRun(other, id), null);
  assert.equal(await askRun(room.student, "not-an-id"), null);
  await assert.rejects(() => recordAsk(room.teacher, "my timetable", "Asia/Kolkata", id), /unavailable/, "another person's question id is refused, not shown");
  assert.equal((await askRun(room.student, id))?.question, question);
});
