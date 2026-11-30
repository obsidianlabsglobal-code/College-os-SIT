// covers: AGFT-007
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { classChangeRequests, decideClassChange, requestClassChange } from "../lib/class-change-requests";
import { agentRun, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { isoDay } from "../lib/aura/catalog/format";
import { fixtures as f } from "../scripts/fixtures";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional records only. A teacher's class-change request goes to the office after confirmation; only the office's
// approval moves the class, through its own schedule checks.
after(async () => { await Promise.all([owner.end(), db.end()]); });

const i = f.institution, tz = "Asia/Kolkata";
const day = isoDay(new Date(Date.now() + 5 * 86_400_000), tz);

test("a teacher's class-change request reaches the office only on confirmation, and only office approval moves the class", async () => {
  const [faculty, replacement, admin, hod, tenantAdmin] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("admin", "admin"),
    actor("hod", "hod"), actor("admin", "admin", f.otherInstitution)]);
  await clearRuns([faculty]);
  const room = randomUUID(), session = randomUUID();
  const slot = async () => (await owner.query<{ start: string; revision: number }>(`SELECT to_char(lower(slot) AT TIME ZONE $3,'YYYY-MM-DD"T"HH24:MI') AS start,revision
    FROM class_session WHERE institution_id=$1 AND id=$2`, [i, session, tz])).rows[0];
  const requests = async () => (await owner.query("SELECT id,state FROM class_change_request WHERE institution_id=$1 AND session_id=$2 ORDER BY created_at", [i, session])).rows;
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Change request room','room','Fictional block')", [i, room]);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(($6||' 06:00')::timestamp AT TIME ZONE $7,($6||' 07:00')::timestamp AT TIME ZONE $7),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, session, f.offering, faculty.account, room, day, tz]);

    const input = { session, start: `${day}T20:00`, end: `${day}T21:00`, reason: "Fictional: lab equipment arrives late" };
    const run = await agentRun(faculty, await runAgent(faculty, "faculty-scheduling", input));
    assert.equal(run?.state, "awaiting_confirmation");
    assert.equal(run?.draft?.label, "Class-change request");
    assert.deepEqual(await requests(), [], "nothing is sent before confirmation");
    await assert.rejects(() => runAgent(replacement, "faculty-scheduling", input), /your own scheduled classes/, "another teacher's class cannot be named");
    await assert.rejects(() => runAgent(faculty, "faculty-scheduling", { ...input, end: `${day}T19:00` }), /later end/);

    const saved = await decideAgentRun(faculty, run!.id, "confirmed");
    assert.match(saved!.message, /stays where it is/);
    assert.deepEqual((await requests()).map(row => row.state), ["pending"]);
    assert.equal((await slot()).start, `${day}T06:00`, "the class does not move on request");
    await assert.rejects(() => requestClassChange(faculty, input), /already waiting/);
    await assert.rejects(() => requestClassChange(replacement, input), /your own upcoming/, "a teacher not on this class is refused");
    await assert.rejects(() => requestClassChange({ ...faculty, institution: f.otherInstitution }, input), /unavailable/, "another college is refused");
    await assert.rejects(() => requestClassChange(admin, input), /unavailable/, "the office does not request");

    const request = saved!.entity;
    assert.ok((await classChangeRequests(faculty)).some(row => row.id === request && row.state === "pending"), "the teacher sees their request");
    assert.ok(!(await classChangeRequests(replacement)).some(row => row.id === request), "another teacher does not");
    assert.ok((await classChangeRequests(admin)).some(row => row.id === request), "the office sees it");
    assert.deepEqual(await classChangeRequests(hod), []);
    assert.deepEqual(await classChangeRequests(tenantAdmin), []);

    for (const scope of [faculty, hod, tenantAdmin, { ...admin, role: "faculty" as const }])
      await assert.rejects(() => decideClassChange(scope, { request, decision: "approved" }), /unavailable/, `${scope.role} cannot decide`);
    await assert.rejects(() => decideClassChange(admin, { request, decision: "rejected" }), /reason/);
    await decideClassChange(admin, { request, decision: "rejected", reason: "Fictional: room needed for an exam" });
    assert.deepEqual((await requests()).map(row => row.state), ["rejected"]);
    assert.equal((await slot()).start, `${day}T06:00`, "a declined request changes nothing");
    await assert.rejects(() => decideClassChange(admin, { request, decision: "approved" }), /already been decided/);

    // A class the office changed after the request cannot be moved by approving the stale request.
    const stale = await requestClassChange(faculty, input);
    await owner.query("UPDATE class_session SET revision=revision+1 WHERE institution_id=$1 AND id=$2", [i, session]);
    await assert.rejects(() => decideClassChange(admin, { request: stale, decision: "approved" }), /changed/);
    assert.deepEqual((await requests()).map(row => row.state), ["rejected", "pending"], "a refused approval leaves the request waiting");
    await decideClassChange(admin, { request: stale, decision: "rejected", reason: "Fictional: please send it again" });

    const fresh = await requestClassChange(faculty, input);
    const before = await slot();
    await decideClassChange(admin, { request: fresh, decision: "approved" });
    const after = await slot();
    assert.equal(after.start, `${day}T20:00`, "approval moves the class");
    assert.equal(after.revision, before.revision + 1);
    assert.deepEqual((await requests()).map(row => row.state), ["rejected", "rejected", "approved"]);
    const { rows: events } = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2) ORDER BY id", [i, [request, stale, fresh, session]]);
    assert.ok(events.some(e => e.action === "class_change.requested" && e.actor_id === faculty.account));
    assert.ok(events.some(e => e.action === "class_change.approved" && e.actor_id === admin.account));
    assert.ok(events.some(e => e.action === "class.moved" && e.actor_id === admin.account));
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=$2 OR entity_id IN (SELECT id FROM class_change_request WHERE institution_id=$1 AND session_id=$2))", [i, session]);
    await owner.query("DELETE FROM class_change_request WHERE institution_id=$1 AND session_id=$2", [i, session]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, session]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
    await clearRuns([faculty]);
  }
});
