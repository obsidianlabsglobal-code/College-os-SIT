// covers: FC-030
// covers: TO-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db, transaction } from "../lib/db";
import { changeClass, timetable } from "../lib/academic-day";
import { applyBusDelayExcuses } from "../lib/bus-delay-excuse";
import { fixtures as f } from "../scripts/fixtures";
import { busDelayFixture } from "./bus-delay-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
after(async () => { await owner.end(); await db.end(); });
type Fx = Awaited<ReturnType<typeof busDelayFixture>>;

async function save(fx: Fx, session: string, status: string, revision = 0) {
  const { rows } = await owner.query<{ student: string }>(`SELECT m.account_id AS student FROM roster m
    JOIN membership sm USING(institution_id,account_id,role)
    WHERE m.institution_id=$1 AND m.offering_id=$2 AND m.role='student' AND m.ended_at IS NULL AND sm.ended_at IS NULL`, [f.institution, f.offering]);
  return changeClass(fx.faculty, { operation: "attendance", session, revision, reason: revision ? "Teacher verified arrival" : "",
    marks: rows.map(row => ({ student: row.student, status: row.student === fx.student.account ? status : "present" })) });
}
const excuseCount = (fx: Fx) => owner.query<{ n: number }>("SELECT count(*)::int AS n FROM class_bus_delay_excuse WHERE institution_id=$1 AND trip_id=$2", [f.institution, fx.trip]).then(r => r.rows[0].n);
const studentStatus = (fx: Fx, id: string) => timetable(fx.student, fx.day, 1).then(rows => rows.find(s => s.id === id)?.attendance);

test("documented first-period late arrival is excused once; later periods and manual teacher corrections remain independent", async () => {
  const fx = await busDelayFixture(owner, "2026-11-25");
  try {
    await fx.historicalTrip();
    await fx.boardAt(`${fx.day}T04:10:00+05:30`);
    const incident = await fx.disrupt();
    await fx.noticeAt(`${fx.day}T05:10:00+05:30`);
    assert.equal(await excuseCount(fx), 0, "unrecorded attendance must not be touched");
    await save(fx, fx.ids.first, "late");
    await save(fx, fx.ids.second, "late");
    assert.equal(await studentStatus(fx, fx.ids.first), "bus delay excuse");
    assert.equal(await studentStatus(fx, fx.ids.second), "late");
    for (const scope of [fx.office, fx.student, { ...fx.office, institution: f.otherInstitution }]) {
      await transaction(c => applyBusDelayExcuses(c, scope, { incident }));
    }
    assert.equal(await excuseCount(fx), 1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2
      AND action='attendance.bus_delay_excused'`, [f.institution, fx.ids.first])).rows[0].n, 1);
    await save(fx, fx.ids.first, "late-manual", 1);
    await assert.rejects(save(fx, fx.ids.first, "late", 1), /changed/);
    await transaction(c => applyBusDelayExcuses(c, fx.office, { incident }));
    assert.equal(await studentStatus(fx, fx.ids.first), "late", "the automatic policy never supersedes a current manual decision");
    await save(fx, fx.ids.first, "late", 2);
    assert.equal(await studentStatus(fx, fx.ids.first), "bus delay excuse", "teacher can restore automatic policy");
    await save(fx, fx.ids.first, "absent", 3);
    assert.equal(await studentStatus(fx, fx.ids.first), "absent");
    assert.equal((await owner.query(`SELECT status, observed_late FROM class_attendance_mark
      WHERE institution_id=$1 AND session_id=$2 AND revision=1 AND student_id=$3`, [f.institution, fx.ids.first, fx.student.account])).rows[0].status, "present");
  } finally { await fx.clear(); }
});

test("later impact evidence reconciles an existing late mark; wrong trip, college, role and local day never qualify", async () => {
  const fx = await busDelayFixture(owner, "2026-11-18");
  try {
    await fx.historicalTrip();
    await fx.boardAt(`${fx.day}T04:10:00+05:30`);
    await save(fx, fx.ids.first, "late");
    const incident = await fx.disrupt();
    await fx.noticeAt(`${fx.day}T05:10:00+05:30`);
    await transaction(c => applyBusDelayExcuses(c, fx.student, { incident }));
    await transaction(c => applyBusDelayExcuses(c, { ...fx.office, institution: f.otherInstitution }, { incident }));
    await transaction(c => applyBusDelayExcuses(c, fx.office, { incident: randomUUID() }));
    assert.equal(await excuseCount(fx), 0);
    await owner.query("UPDATE transport_trip SET service_on=service_on-1 WHERE institution_id=$1 AND id=$2", [f.institution, fx.trip]);
    await transaction(c => applyBusDelayExcuses(c, fx.office, { incident }));
    assert.equal(await excuseCount(fx), 0);
    await owner.query("UPDATE transport_trip SET service_on=service_on+1 WHERE institution_id=$1 AND id=$2", [f.institution, fx.trip]);
    await owner.query("UPDATE transport_disruption_receipt SET audience='waiting' WHERE institution_id=$1 AND disruption_id=$2", [f.institution, incident]);
    await transaction(c => applyBusDelayExcuses(c, fx.office, { incident }));
    assert.equal(await excuseCount(fx), 0, "the rider must have been aboard, not just waiting");
    await owner.query("UPDATE transport_disruption_receipt SET audience='aboard' WHERE institution_id=$1 AND disruption_id=$2", [f.institution, incident]);
    await owner.query("UPDATE transport_disruption_notice SET published_at=$3,delayed_eta=$4 WHERE institution_id=$1 AND disruption_id=$2",
      [f.institution, incident, `${fx.day}T04:30:00+05:30`, `${fx.day}T04:59:00+05:30`]);
    await transaction(c => applyBusDelayExcuses(c, fx.office, { incident }));
    assert.equal(await excuseCount(fx), 0, "a late bus still expected before class does not excuse unrelated lateness");
    await owner.query("UPDATE transport_disruption_notice SET delayed_eta=$3 WHERE institution_id=$1 AND disruption_id=$2",
      [f.institution, incident, `${fx.day}T05:15:00+05:30`]);
    await fx.campusArrival(`${fx.day}T04:58:00+05:30`);
    await transaction(c => applyBusDelayExcuses(c, fx.office, { incident }));
    assert.equal(await excuseCount(fx), 0, "a confirmed on-time campus arrival outranks a late prediction");
    await fx.campusArrival(`${fx.day}T05:20:00+05:30`);
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=scheduled_departure_at+interval '2 hours' WHERE institution_id=$1 AND id=$2", [f.institution, fx.trip]);
    await transaction(c => applyBusDelayExcuses(c, fx.office, { incident }));
    assert.equal(await excuseCount(fx), 0, "the planned arrival must have made the class possible without the incident");
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=scheduled_departure_at-interval '2 hours' WHERE institution_id=$1 AND id=$2", [f.institution, fx.trip]);
    await transaction(c => applyBusDelayExcuses(c, fx.office, { incident }));
    assert.equal(await studentStatus(fx, fx.ids.first), "bus delay excuse");
    await fx.campusArrival(`${fx.day}T04:58:00+05:30`);
    assert.equal(await studentStatus(fx, fx.ids.first), "late", "authoritative early arrival supersedes the provisional display");
    assert.equal(await excuseCount(fx), 1, "provisional evidence is preserved for audit");
  } finally { await fx.clear(); }
});
