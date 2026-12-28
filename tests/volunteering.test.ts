// covers: SL-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { saveProfile } from "../lib/student-life";
import { closeActivity, logHours, publishActivity, reviewHours, verifiedService, volunteeringChoices, volunteeringView } from "../lib/volunteering";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const mate = randomUUID(), lead = randomUUID(), club = randomUUID();
const activities: string[] = [];
let admin: Scope, teacher: Scope, peer: Scope, asha: Scope, neel: Scope, tenant: Scope, mateScope: Scope, leadScope: Scope;
let day: (offset: number) => string;
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});
const actions = async (entity: string) => (await owner.query<{ action: string }>(
  "SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [f.institution, entity])).rows.map(row => row.action);
const plain = (value: string) => assert.doesNotMatch(value, /\b[a-z]+_[a-z_]+\b|undefined|null|NaN|[0-9a-f]{8}-[0-9a-f]{4}/);
const activity = (overrides: Record<string, unknown> = {}) => ({ title: `Fictional lake clean-up ${tag}`, description: "Collect litter along the fictional lake path.",
  location: "Fictional lake gate", starts: day(-3), ends: day(10), ...overrides });

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  [admin, teacher, peer, asha, neel, tenant] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("replacement", "faculty"),
    actor("student", "student"), actor("outsider", "student"), actor("tenant", "student", f.otherInstitution)]);
  const { rows: [{ today }] } = await owner.query<{ today: string }>("SELECT (clock_timestamp() AT TIME ZONE timezone)::date::text AS today FROM institution WHERE id=$1", [f.institution]);
  day = (offset: number) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
  for (const [id, name] of [[mate, "Fictional Volunteer"], [lead, "Fictional Club Lead"]]) {
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `${name} ${tag}`, `${id}@nexus.example.invalid`]);
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [f.institution, id]);
    await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [f.institution, f.offering, id]);
  }
  mateScope = { role: "student", institution: f.institution, account: mate };
  leadScope = { role: "student", institution: f.institution, account: lead };
  await owner.query(`INSERT INTO club_proposal(institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
    VALUES($1,$2,$3,'service',$4,'Fictional community service.','Be kind.','open','campus','approved')`, [f.institution, club, lead, `Fictional Service Circle ${tag}`]);
  await owner.query("INSERT INTO club(institution_id,id) VALUES($1,$2)", [f.institution, club]);
  for (const who of [lead, mate]) await owner.query("INSERT INTO club_member(institution_id,club_id,account_id,state) VALUES($1,$2,$3,'active')", [f.institution, club, who]);
  await owner.query("INSERT INTO club_grant(institution_id,club_id,account_id,kind) VALUES($1,$2,$3,'lead')", [f.institution, club, lead]);
});

after(async () => {
  const entries = (await owner.query<{ id: string }>("SELECT id FROM service_contribution WHERE institution_id=$1 AND activity_id=ANY($2)", [f.institution, activities])).rows.map(r => r.id);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, [...activities, ...entries]]);
  await owner.query("DELETE FROM service_contribution WHERE institution_id=$1 AND activity_id=ANY($2)", [f.institution, activities]);
  await owner.query("DELETE FROM service_activity WHERE institution_id=$1 AND (id=ANY($2) OR club_id=$3)", [f.institution, activities, club]);
  await owner.query("DELETE FROM club_grant WHERE institution_id=$1 AND club_id=$2", [f.institution, club]);
  await owner.query("DELETE FROM club_member WHERE institution_id=$1 AND club_id=$2", [f.institution, club]);
  await owner.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [f.institution, club]);
  await owner.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [f.institution, club]);
  await owner.query("DELETE FROM student_profile WHERE institution_id=$1 AND student_id=ANY($2)", [f.institution, [mate, lead]]);
  await owner.query("DELETE FROM audit_event WHERE actor_id=ANY($1)", [[mate, lead]]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, [mate, lead]]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, [mate, lead]]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [[mate, lead]]);
  await Promise.all([owner.end(), db.end()]);
});

test("the office publishes an activity; students log hours; the coordinator verifies or declines; verified hours follow profile visibility", async () => {
  // Publishing: only the office names a current teacher; bad input and wrong roles are refused.
  await assert.rejects(publishActivity(admin, activity({ ends: day(-5), coordinator: teacher.account })), /last day must be on or after/);
  await assert.rejects(publishActivity(admin, activity({ starts: day(-9), ends: day(-1), coordinator: teacher.account })), /already passed/);
  await assert.rejects(publishActivity(admin, activity({ title: "" })));
  await assert.rejects(publishActivity(admin, activity({ starts: day(-3), ends: day(400), coordinator: teacher.account })), /at most a year/);
  await assert.rejects(publishActivity(admin, activity()), /Choose the teacher/);
  await assert.rejects(publishActivity(admin, activity({ coordinator: asha.account })), /current teacher/);
  await assert.rejects(publishActivity(admin, activity({ coordinator: admin.account })), /other than yourself/);
  await assert.rejects(publishActivity({ ...admin, institution: f.otherInstitution }, activity({ coordinator: teacher.account })), /current teacher/);
  await assert.rejects(publishActivity(teacher, activity()), /Choose one of your clubs/);
  await assert.rejects(publishActivity(asha, activity({ club })), /current officer/);
  await assert.rejects(publishActivity({ ...admin, role: "principal" }, activity({ coordinator: teacher.account })), /unavailable/);
  assert.ok((await volunteeringChoices(admin)).teachers.some(t => t.id === teacher.account));
  const id = await publishActivity(admin, activity({ coordinator: teacher.account }));
  activities.push(id);
  assert.deepEqual(await actions(id), ["volunteering.activity_published"]);

  // Discovery: current students of this college only.
  const listed = (await volunteeringView(mateScope)).activities.find(a => a.id === id)!;
  assert.equal(listed.coordinator, "Riya Rao");
  assert.equal(listed.started, true);
  assert.equal(listed.last_day, day(0));
  plain(`${listed.starts_on} to ${listed.ends_on}`);
  assert.deepEqual((await volunteeringView(tenant)).activities, []);
  assert.deepEqual((await volunteeringView({ ...asha, institution: f.otherInstitution })).activities, []);
  assert.deepEqual((await volunteeringView(teacher)).activities, [], "teachers coordinate rather than discover");

  // Logging hours: a day in the window up to today, half-hour steps, once a day.
  const log = (who: Scope, served: string, hours: unknown = 2.5) => logHours(who, { activity: id, served, hours, summary: "Bagged fictional litter near the gate." });
  await assert.rejects(log(mateScope, day(1)), /passed or is today/);
  await assert.rejects(log(mateScope, day(-4)), /activity was running/);
  await assert.rejects(log(mateScope, day(0), 0.25), /half-hour steps|too small/i);
  await assert.rejects(log(mateScope, day(0), 13));
  await assert.rejects(log(mateScope, day(0), "lots"));
  for (const who of [teacher, admin, tenant]) await assert.rejects(log(who, day(0)), /unavailable/);
  const mine = await log(mateScope, day(0));
  await assert.rejects(log(mateScope, day(0)), /already logged hours for this day/);
  const other = await log(mateScope, day(-1), "1");
  const ashas = await log(asha, day(0), 1);
  assert.deepEqual(await actions(mine), ["volunteering.hours_logged"]);

  // Students read only their own entries; unverified hours are not on anyone's profile.
  assert.deepEqual((await volunteeringView(asha)).mine.map(e => e.id), [ashas]);
  assert.deepEqual((await volunteeringView(mateScope)).mine.map(e => [e.id, e.state, e.hours]), [[mine, "submitted", 2.5], [other, "submitted", 1]]);
  assert.equal(await verifiedService(asha, mate), null, "a private profile shows nothing to classmates");
  assert.deepEqual((await verifiedService(mateScope, mate))!.entries, [], "nothing shows before verification");

  // Only this activity's coordinator reviews, once, with a reason to decline.
  const managed = (await volunteeringView(teacher)).coordinating.find(a => a.id === id)!;
  assert.deepEqual([managed.pending, managed.entries[0].state], [3, "submitted"]);
  assert.deepEqual((await volunteeringView(peer)).coordinating, []);
  for (const who of [peer, asha, admin, tenant, { ...teacher, role: "hod" as const }])
    await assert.rejects(reviewHours(who, { entry: mine, decision: "verify", note: "" }), /not waiting for your review|unavailable/);
  await assert.rejects(reviewHours(mateScope, { entry: mine, decision: "verify", note: "" }), /Someone else must verify your own/);
  await assert.rejects(reviewHours(teacher, { entry: ashas, decision: "decline", note: "  " }), /reason for declining/);
  await reviewHours(teacher, { entry: mine, decision: "verify", note: "" });
  await assert.rejects(reviewHours(teacher, { entry: mine, decision: "decline", note: "Changed my mind" }), /not waiting for your review/, "no repeated transition");
  await reviewHours(teacher, { entry: ashas, decision: "decline", note: "You were not on the sign-in sheet." });
  assert.deepEqual(await actions(mine), ["volunteering.hours_logged", "volunteering.hours_verified"]);
  assert.deepEqual(await actions(ashas), ["volunteering.hours_logged", "volunteering.hours_declined"]);
  const { rows: [subject] } = await owner.query("SELECT subject_id FROM audit_event WHERE entity_id=$1 AND action='volunteering.hours_verified'", [mine]);
  assert.equal(subject.subject_id, mate);
  const declined = (await volunteeringView(asha)).mine[0];
  assert.deepEqual([declined.state, declined.review_note, declined.reviewer], ["declined", "You were not on the sign-in sheet.", "Riya Rao"]);
  const again = await log(asha, day(0), 1);
  assert.notEqual(again, ashas, "a declined day can be logged again");

  // Verified hours: on the student's own profile, and for others only through the profile's visibility.
  const own = (await verifiedService(mateScope, mate))!;
  assert.equal(own.hours, 2.5);
  assert.equal(own.entries.length, 1);
  assert.match(own.entries[0].title, /^Volunteering: Fictional lake clean-up/);
  assert.match(own.entries[0].detail, /^2\.5 hours on \d{2} \w{3} \d{4} · verified by Riya Rao$/);
  plain(own.entries[0].detail);
  for (const who of [asha, teacher, neel, tenant]) assert.equal(await verifiedService(who, mate), null);
  assert.equal(await verifiedService({ ...mateScope, role: "faculty" }, mate), null);
  await saveProfile(mateScope, { bio: "", interests: "", visibility: "teachers" });
  assert.equal((await verifiedService(teacher, mate))!.hours, 2.5, "a current teacher of a shared course");
  assert.equal(await verifiedService(asha, mate), null, "not classmates yet");
  await saveProfile(mateScope, { bio: "", interests: "", visibility: "classmates" });
  assert.equal((await verifiedService(asha, mate))!.entries[0].source_id, mine);
  assert.equal(await verifiedService(neel, mate), null, "no shared course");
  assert.equal(await verifiedService({ ...asha, institution: f.otherInstitution }, mate), null);
  await saveProfile(mateScope, { bio: "", interests: "", visibility: "private" });
  assert.equal(await verifiedService(asha, mate), null, "sharing is revocable");

  // Closing: the office or the coordinator, once; then no new hours, but waiting hours can still be reviewed.
  await assert.rejects(closeActivity(peer, { activity: id }), /not yours to close/);
  await assert.rejects(closeActivity(asha, { activity: id }), /not yours to close/);
  await closeActivity(teacher, { activity: id });
  await assert.rejects(closeActivity(admin, { activity: id }), /not open/);
  assert.ok(!(await volunteeringView(asha)).activities.some(a => a.id === id));
  await assert.rejects(log(neel, day(0)), /unavailable/);
  await reviewHours(teacher, { entry: other, decision: "verify", note: "" });
  assert.equal((await verifiedService(mateScope, mate))!.hours, 3.5);
  const office = (await volunteeringView(admin)).office.find(a => a.id === id)!;
  assert.deepEqual([office.state, office.pending, office.verified_hours], ["closed", 1, 3.5]);
  assert.deepEqual(await actions(id), ["volunteering.activity_published", "volunteering.activity_closed"]);
});

test("a club officer publishes and coordinates, never verifying their own hours; ended grants and suspended clubs lose access", async () => {
  await assert.rejects(publishActivity(mateScope, activity({ club })), /current officer/, "a member without a grant");
  await assert.rejects(publishActivity(leadScope, activity({ club, coordinator: teacher.account })), /You coordinate activities you publish/);
  await assert.rejects(publishActivity({ ...leadScope, institution: f.otherInstitution }, activity({ club })), /current officer/);
  assert.deepEqual((await volunteeringChoices(leadScope)).clubs.map(c => c.id), [club]);
  assert.deepEqual((await volunteeringChoices(mateScope)).clubs, []);
  const id = await publishActivity(leadScope, activity({ club, title: `Fictional reading hour ${tag}` }));
  activities.push(id);
  const listed = (await volunteeringView(asha)).activities.find(a => a.id === id)!;
  assert.deepEqual([listed.club, listed.coordinator], [`Fictional Service Circle ${tag}`, `Fictional Club Lead ${tag}`]);

  const log = (who: Scope, served: string) => logHours(who, { activity: id, served, hours: 2, summary: "Read fictional stories to children." });
  const leadsOwn = await log(leadScope, day(0));
  const matesFirst = await log(mateScope, day(0));
  const matesSecond = await log(mateScope, day(-1));
  await assert.rejects(reviewHours(leadScope, { entry: leadsOwn, decision: "verify", note: "" }), /Someone else must verify your own/);
  await assert.rejects(reviewHours(admin, { entry: matesFirst, decision: "verify", note: "" }), /not waiting for your review/, "the office reviews only coordinators' own hours");
  await assert.rejects(reviewHours(teacher, { entry: matesFirst, decision: "verify", note: "" }), /not waiting for your review/);
  const coordinating = (await volunteeringView(leadScope)).coordinating.find(a => a.id === id)!;
  assert.equal(coordinating.entries.find(e => e.id === leadsOwn)!.mine, true);
  await reviewHours(leadScope, { entry: matesFirst, decision: "verify", note: "" });
  assert.ok((await volunteeringView(admin)).ownQueue.some(e => e.id === leadsOwn));
  await reviewHours(admin, { entry: leadsOwn, decision: "verify", note: "" });
  assert.equal((await verifiedService(leadScope, lead))!.hours, 2);
  assert.deepEqual(await actions(leadsOwn), ["volunteering.hours_logged", "volunteering.hours_verified"]);

  // The grant ends: no more coordinating.
  await owner.query("UPDATE club_grant SET ended_at=now() WHERE institution_id=$1 AND club_id=$2 AND account_id=$3", [f.institution, club, lead]);
  await assert.rejects(reviewHours(leadScope, { entry: matesSecond, decision: "verify", note: "" }), /not waiting for your review/);
  await assert.rejects(closeActivity(leadScope, { activity: id }), /not yours to close/);
  assert.deepEqual((await volunteeringView(leadScope)).coordinating, []);
  await owner.query("UPDATE club_grant SET ended_at=NULL WHERE institution_id=$1 AND club_id=$2 AND account_id=$3", [f.institution, club, lead]);

  // A suspended club's activities leave discovery and take no new hours.
  await owner.query("UPDATE club SET state='suspended' WHERE institution_id=$1 AND id=$2", [f.institution, club]);
  assert.ok(!(await volunteeringView(asha)).activities.some(a => a.id === id));
  await assert.rejects(log(asha, day(0)), /unavailable/);
  await assert.rejects(reviewHours(leadScope, { entry: matesSecond, decision: "verify", note: "" }), /not waiting for your review/);
  await owner.query("UPDATE club SET state='active' WHERE institution_id=$1 AND id=$2", [f.institution, club]);

  // A student who leaves the college keeps nothing visible and can log nothing.
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [f.institution, mate]);
  await assert.rejects(log(mateScope, day(-2)), /unavailable/);
  assert.deepEqual((await volunteeringView(mateScope)).mine, []);
  await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, mate]);
});

test("a coordinator sees the entries of the activity itself, nothing else", async () => {
  const mineId = await publishActivity(admin, activity({ title: `Fictional tree count ${tag}`, coordinator: teacher.account }));
  const otherId = await publishActivity(admin, activity({ title: `Fictional reading hour ${tag}`, coordinator: peer.account }));
  activities.push(mineId, otherId);
  const log = (who: Scope, id: string) => logHours(who, { activity: id, served: day(-1), hours: 1, summary: "Counted fictional trees." });
  const here = await log(mateScope, mineId), there = await log(asha, otherId), far = randomUUID();
  try {
    await owner.query(`INSERT INTO service_activity (institution_id,id,title,description,location,coordinator_id,coordinator_role,starts_on,ends_on,published_by)
      VALUES ($1,$2,$3,'Fictional','Fictional gate',$4,'faculty',$5,$6,$4)`, [f.otherInstitution, far, `Fictional far away ${tag}`, tenant.account, day(-3), day(3)]);
    await owner.query("INSERT INTO service_contribution (institution_id,activity_id,student_id,served_on,hours,summary) VALUES ($1,$2,$3,$4,1,'Another college')", [f.otherInstitution, far, mate, day(-1)]);
    const seen = async (who: Scope) => (await volunteeringView(who)).coordinating.find(a => a.id === (who === teacher ? mineId : otherId))!.entries.map(e => e.id);
    assert.deepEqual(await seen(teacher), [here]);
    assert.deepEqual(await seen(peer), [there]);
  } finally {
    await owner.query("DELETE FROM service_contribution WHERE institution_id=$1 AND activity_id=$2", [f.otherInstitution, far]);
    await owner.query("DELETE FROM service_activity WHERE institution_id=$1 AND id=$2", [f.otherInstitution, far]);
  }
});
