// covers: FC-004, AGFT-007
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { changeClass, sessionDetail } from "../lib/academic-day";
import { classChangeRequests, decideClassChange, requestClassChange } from "../lib/class-change-requests";
import { classProposals, proposeClassChange } from "../lib/class-proposals";
import { db } from "../lib/db";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) {
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Use a local fictional test database.");
}
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
after(async () => { await Promise.all([owner.end(), db.end()]); });

// Fictional records only. A class-page time proposal (FC-004) lands in the office's one class-change queue (AGFT-007),
// blocks a second open request for the class, and is decided there; the retired proposal table takes no new rows.
test("a class-page time proposal is a request in the single office queue", async () => {
  const [faculty, admin] = await Promise.all(["faculty", "admin"].map(async name => {
    const { rows: [u] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(name)]);
    return { account: u.id, institution: f.institution, role: name } as Scope;
  }));
  const room = randomUUID();
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Single queue room','room','Fictional campus')", [f.institution, room]);
  const day = new Date(Date.now() + 24 * 86400000).toISOString().slice(0, 10), next = new Date(Date.now() + 25 * 86400000).toISOString().slice(0, 10);
  let session: string | undefined;
  try {
    session = await changeClass(admin, { operation: "draft", room, offering: f.offering, faculty: faculty.account, start: day + "T03:00", end: day + "T03:30", weeks: 1 });
    await changeClass(admin, { operation: "publish", session, revision: 0 });
    await assert.rejects(proposeClassChange(faculty, { session, revision: 1, start: day + "T23:30", end: next + "T00:30", reason: "Fictional" }),
      /Check the proposed time/, "a proposal across two days is refused");
    const id = await proposeClassChange(faculty, { session, revision: 1, start: day + "T04:00", end: day + "T04:30", reason: "Fictional single queue" });
    const listed = (await classChangeRequests(admin)).find(row => row.id === id);
    assert.equal(listed?.state, "pending", "the office sees the proposal in its one queue");
    assert.equal(listed?.requested_start, day + "T04:00");
    await assert.rejects(requestClassChange(faculty, { session, start: day + "T05:00", end: day + "T05:30", reason: "Fictional second" }), /already waiting/,
      "the assistant cannot open a second request for the same class");
    await assert.rejects(decideClassChange(faculty, { request: id, decision: "approved" }), /unavailable/);
    await decideClassChange(admin, { request: id, decision: "approved" });
    assert.equal((await classProposals(faculty, session))[0].status, "approved", "the teacher sees the decision on the class page");
    assert.equal((await sessionDetail(faculty, session))!.row.revision, 2, "approval moved the class");
    await assert.rejects(db.query(`INSERT INTO class_change_proposal (institution_id,session_id,session_revision,faculty_id,starts_at,ends_at,reason)
      VALUES ($1,$2,2,$3,$4::timestamp,$5::timestamp,'Fictional')`, [f.institution, session, faculty.account, day + "T06:00", day + "T06:30"]), /permission denied/,
    "the retired table refuses new rows");
  } finally {
    if (session) {
      await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (SELECT id FROM class_change_request WHERE institution_id=$1 AND session_id=$2)", [f.institution, session]);
      await owner.query("DELETE FROM class_change_request WHERE institution_id=$1 AND session_id=$2", [f.institution, session]);
      await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, session]);
    }
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
  }
});
