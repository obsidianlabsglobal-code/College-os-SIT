// covers: FC-030
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeClass } from "../lib/academic-day";
import { excusedAbsences } from "../lib/attendance-exceptions";
import { busDelayReview, decideBusDelay } from "../lib/bus-delay-decisions";
import { attendanceEligibility } from "../lib/policies";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { busDelayFixture } from "./bus-delay-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
after(async () => { await owner.end(); await db.end(); });
const user = async (alias: string) => (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;

test("a covered bus delay counts only once the teacher or office accepts it, for the exact mark, like an approved exception", async () => {
  const fx = await busDelayFixture(owner, "2026-11-11");
  const sessions = [fx.ids.first, fx.ids.second];
  try {
    await fx.historicalTrip();
    await fx.boardAt(`${fx.day}T04:10:00+05:30`);
    await fx.disrupt();
    await owner.query("UPDATE transport_disruption SET created_at=$3 WHERE institution_id=$1 AND trip_id=$2", [f.institution, fx.trip, `${fx.day}T04:40:00+05:30`]);
    const admin: Scope = { institution: f.institution, role: "admin", account: await user("admin") };
    const others: Scope[] = [fx.student, { ...fx.faculty, role: "hod", account: await user("hod") }, { ...fx.faculty, account: await user("replacement") },
      { ...fx.faculty, institution: f.otherInstitution }, { ...admin, institution: f.otherInstitution }];
    const { rows: roster } = await owner.query<{ student: string }>(`SELECT r.account_id AS student FROM roster r JOIN membership m USING(institution_id,account_id,role)
      WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL`, [f.institution, f.offering]);
    let revision = 0;
    const mark = async (status: string) => {
      await changeClass(fx.faculty, { operation: "attendance", session: fx.ids.first, revision, reason: revision ? "Teacher checked the register" : "",
        marks: roster.map(r => ({ student: r.student, status: r.student === fx.student.account ? status : "present" })) });
      revision = (await owner.query<{ revision: number }>("SELECT revision FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, fx.ids.first])).rows[0].revision;
    };
    const decide = (who: Scope, outcome: string, session = fx.ids.first, student = fx.student.account) =>
      decideBusDelay(who, { session, student, outcome, reason: "Bus breakdown confirmed by the office" });
    const excused = async () => (await excusedAbsences(fx.student)).get(f.offering) ?? 0;

    await assert.rejects(decide(fx.faculty, "excused_absence"), /unavailable/, "nothing to decide before attendance is recorded");
    await mark("absent");
    const base = await excused();
    const [review] = await busDelayReview(fx.faculty, fx.ids.first);
    assert.deepEqual([review.student_id, review.mark, review.accepted], [fx.student.account, "absent", null], "covered, but nothing applied automatically");
    assert.deepEqual((await busDelayReview(admin, fx.ids.first)).map(r => r.student_id), [fx.student.account], "the office sees the same review");
    for (const who of others) assert.deepEqual(await busDelayReview(who, fx.ids.first), []);

    // Denials: wrong role, another teacher, another college, a later class, a student the delay does not cover, a mismatched outcome.
    for (const who of others) await assert.rejects(decide(who, "excused_absence"), /unavailable/);
    await assert.rejects(decide(fx.faculty, "excused_absence", fx.ids.second), /unavailable/);
    await assert.rejects(decide(fx.faculty, "excused_absence", fx.ids.first, await user("outsider")), /unavailable/);
    await assert.rejects(decide(fx.faculty, "excused_late"), /Only a late arrival/);
    await assert.rejects(decide(fx.faculty, "withdrawn"), /already recorded/);
    await assert.rejects(decideBusDelay(fx.faculty, { session: fx.ids.first, student: fx.student.account, outcome: "excused_absence", reason: " " }));
    assert.equal(await excused(), base);

    await decide(fx.faculty, "excused_absence");
    assert.equal(await excused(), base + 1, "the accepted absence is left out of the classes counted");
    const eligibility = await attendanceEligibility(fx.student);
    if (eligibility) assert.equal(eligibility.rows.find(r => r.offering_id === f.offering)?.excused, base + 1);
    assert.equal((await busDelayReview(fx.faculty, fx.ids.first))[0].accepted, "excused_absence");
    await assert.rejects(decide(admin, "excused_absence"), /already recorded/);
    await decide(admin, "withdrawn");
    assert.equal(await excused(), base, "the office withdrew it");
    await decide(admin, "excused_absence");
    assert.equal(await excused(), base + 1);

    // A teacher's correction is a new observation: the earlier acceptance no longer applies to it.
    await mark("late");
    assert.equal(await excused(), base);
    assert.deepEqual(((r) => [r.mark, r.accepted])((await busDelayReview(fx.faculty, fx.ids.first))[0]), ["late", null]);
    await assert.rejects(decide(fx.faculty, "excused_absence"), /Only an absence/);
    await decide(fx.faculty, "excused_late");
    assert.equal((await busDelayReview(admin, fx.ids.first))[0].accepted, "excused_late");
    assert.equal(await excused(), base, "a late arrival is already counted present");
    await mark("late-manual");
    await assert.rejects(decide(admin, "excused_late"), /teacher counted this arrival as late/);

    const marks = (await owner.query<{ revision: number; status: string }>(`SELECT revision,status FROM class_attendance_mark
      WHERE institution_id=$1 AND session_id=$2 AND student_id=$3 ORDER BY revision`, [f.institution, fx.ids.first, fx.student.account])).rows;
    assert.deepEqual(marks.map(m => m.status), ["absent", "present", "present"], "every original mark is kept");
    const { rows: history } = await owner.query<{ outcome: string; decided_role: string; mark_revision: number }>(`SELECT outcome,decided_role,mark_revision
      FROM class_bus_delay_decision WHERE institution_id=$1 AND session_id=$2 ORDER BY decided_at`, [f.institution, fx.ids.first]);
    assert.deepEqual(history.map(h => `${h.decided_role}:${h.outcome}:${h.mark_revision}`),
      ["faculty:excused_absence:1", "admin:withdrawn:1", "admin:excused_absence:1", "faculty:excused_late:2"]);
    const { rows: events } = await owner.query<{ action: string; subject_id: string; revision: number }>(`SELECT action,subject_id,revision FROM audit_event
      WHERE institution_id=$1 AND entity_id=$2 AND action LIKE 'attendance.bus_delay_%' AND action<>'attendance.bus_delay_excused' ORDER BY occurred_at`,
    [f.institution, fx.ids.first]);
    assert.deepEqual(events.map(e => `${e.action}:${e.revision}`), ["attendance.bus_delay_excused_absence:1", "attendance.bus_delay_withdrawn:1",
      "attendance.bus_delay_excused_absence:1", "attendance.bus_delay_excused_late:2"]);
    assert.ok(events.every(e => e.subject_id === fx.student.account));
  } finally {
    await owner.query("DELETE FROM class_bus_delay_decision WHERE institution_id=$1 AND session_id=ANY($2)", [f.institution, sessions]);
    await fx.clear();
  }
});
