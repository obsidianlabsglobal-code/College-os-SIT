// covers: SP-002, SP-013, SP-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { saveSportProfile, sportProfiles, verifiedSportResults } from "../lib/sport-profiles";
import { decideSportTravel, moveKit, requestKit, requestSportTravel, sportOperations, squadSportTrips } from "../lib/sports-operations";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// Player-chosen profile audience and items, equipment windows that refuse overlaps, and competition trips that the office
// approves with one of the college's own vehicles. All data is fictional and removed afterwards.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), i = fixtures.institution;
const tag = randomUUID().slice(0, 7), sport = `People ops ${tag}`;
const id = { roomA: randomUUID(), roomB: randomUUID(), kit: randomUUID(), broken: randomUUID(), bus: randomUUID(), van: randomUUID(), parked: randomUUID(),
  coachB: randomUUID(), club: randomUUID(), event: randomUUID(), cup: randomUUID(), teamA: randomUUID(), teamB: randomUUID(), rival: randomUUID(),
  played: randomUUID(), unverified: randomUUID(), tripA: randomUUID(), tripB: randomUUID(), later: randomUUID() };
const people = { player: `sp-player-${tag}`, mate: `sp-mate-${tag}`, peer: `sp-peer-${tag}` };
let admin: Scope, coach: Scope, otherCoach: Scope, player: Scope, mate: Scope, peer: Scope, otherCollege: Scope;
const local = (hours: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
  .format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
async function actor(alias: string, role: Scope["role"]): Promise<Scope> {
  const { rows: [p] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
  return { institution: i, account: p.id, role };
}
const hoursFromNow = (h: number) => `now()+make_interval(hours=>${h})`;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  [admin, coach, otherCoach] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("replacement", "faculty")]);
  for (const [key, account] of Object.entries(people)) {
    await owner.query('INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)', [account, `Fictional ${key} ${tag}`, `${account}@example.invalid`]);
    await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, account]);
  }
  player = { institution: i, account: people.player, role: "student" };
  mate = { ...player, account: people.mate };
  peer = { ...player, account: people.peer };
  otherCollege = { ...admin, institution: fixtures.otherInstitution };
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional'),($1,$4,$5,'room','Fictional'),
    ($1,$6,$7,'equipment','Fictional'),($1,$8,$9,'equipment','Fictional')`,
  [i, id.roomA, `Ground A ${tag}`, id.roomB, `Ground B ${tag}`, id.kit, `Bibs ${tag}`, id.broken, `Cracked goal ${tag}`]);
  await owner.query("UPDATE campus_resource SET lifecycle='under_repair' WHERE institution_id=$1 AND id=$2", [i, id.broken]);
  await owner.query(`INSERT INTO transport_vehicle (institution_id,id,label,seat_capacity,permitted_capacity,active) VALUES
    ($1,$2,$3,40,40,true),($1,$4,$5,8,8,true),($1,$6,$7,40,40,false)`, [i, id.bus, `Team bus ${tag}`, id.van, `Small van ${tag}`, id.parked, `Parked bus ${tag}`]);
  await owner.query(`INSERT INTO sport_team (institution_id,id,name,sport,created_by,coach_id,external) VALUES
    ($1,$2,$3,$9,$8,$10,false),($1,$4,$5,$9,$8,$10,false),($1,$6,$7,$9,$8,NULL,true)`,
  [i, id.teamA, `Squad A ${tag}`, id.teamB, `Squad B ${tag}`, id.rival, `Visitors ${tag}`, admin.account, sport, coach.account]);
  await owner.query(`INSERT INTO team_player (institution_id,team_id,student_id,state,decided_by,decided_at) VALUES
    ($1,$2,$3,'selected',$5,now()),($1,$2,$4,'selected',$5,now())`, [i, id.teamA, people.player, people.mate, coach.account]);
  await owner.query(`INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by)
    VALUES ($1,$2,$3,$4,'intercollege',current_date-20,current_date+20,$5)`, [i, id.cup, `Cup ${tag}`, sport, admin.account]);
  const fixture = (fid: string, home: string, venue: string, from: number, state: "completed" | "scheduled") => owner.query(
    `INSERT INTO sport_fixture (institution_id,id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,created_by,state,home_score,away_score)
     VALUES ($1,$2,$3,$4,$5,$6,$7,tstzrange(${hoursFromNow(from)},${hoursFromNow(from + 1)}),$8,$9,$10,$11)`,
    [i, fid, id.cup, home, id.rival, venue, coach.account, admin.account, state, state === "completed" ? 3 : null, state === "completed" ? 1 : null]);
  await fixture(id.played, id.teamA, id.roomA, -48, "completed");
  await fixture(id.unverified, id.teamA, id.roomA, -24, "completed");
  await fixture(id.tripA, id.teamA, id.roomA, 60, "scheduled");
  await fixture(id.tripB, id.teamB, id.roomB, 60, "scheduled");
  await fixture(id.later, id.teamA, id.roomA, 120, "scheduled");
  await owner.query("INSERT INTO fixture_participant (institution_id,fixture_id,student_id,verified_by) VALUES ($1,$2,$3,$4)", [i, id.played, people.player, coach.account]);
  await owner.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
    VALUES ($1,$2,$3,'academic',$4,'Fictional drills','Fictional','open','campus','approved')`, [i, id.club, admin.account, `Drill club ${tag}`]);
  await owner.query("INSERT INTO club (institution_id,id,state) VALUES ($1,$2,'active')", [i, id.club]);
  await owner.query(`INSERT INTO club_event (institution_id,id,club_id,author_id,title,location,requirements,starts_at,ends_at,capacity,audience)
    VALUES ($1,$2,$3,$4,'Fictional club drill','Ground','Fictional.',${hoursFromNow(200)},${hoursFromNow(204)},20,'eligible')`, [i, id.event, id.club, coach.account]);
  await owner.query(`INSERT INTO resource_booking (institution_id,resource_id,event_id,requested_by,slot,state)
    VALUES ($1,$2,$3,$4,tstzrange(${hoursFromNow(200)},${hoursFromNow(204)}),'confirmed')`, [i, id.kit, id.event, coach.account]);
});

after(async () => {
  try {
    const events = `SELECT id FROM audit_event WHERE institution_id=$1 AND (actor_id=ANY($2)
      OR entity_id IN (SELECT id FROM sport_kit_reservation WHERE institution_id=$1 AND resource_id=$3)
      OR entity_id IN (SELECT id FROM sport_travel_request WHERE institution_id=$1 AND team_id IN ($4,$5)))`;
    const keys = [i, Object.values(people), id.kit, id.teamA, id.teamB];
    for (const table of ["notification", "job"]) await owner.query(`DELETE FROM ${table} WHERE event_id IN (${events})`, keys);
    await owner.query(`DELETE FROM audit_event WHERE id IN (${events})`, keys);
    await owner.query("DELETE FROM sport_profile_result WHERE institution_id=$1 AND student_id=ANY($2)", [i, Object.values(people)]);
    await owner.query("DELETE FROM sport_player_profile WHERE institution_id=$1 AND student_id=ANY($2)", [i, Object.values(people)]);
    await owner.query("DELETE FROM sport_trip_vehicle WHERE institution_id=$1 AND vehicle_id IN ($2,$3,$4)", [i, id.bus, id.van, id.parked]);
    await owner.query("DELETE FROM sport_travel_request WHERE institution_id=$1 AND team_id IN ($2,$3)", [i, id.teamA, id.teamB]);
    await owner.query("DELETE FROM sport_kit_reservation WHERE institution_id=$1 AND resource_id IN ($2,$3)", [i, id.kit, id.broken]);
    await owner.query("DELETE FROM custody_loan WHERE institution_id=$1 AND resource_id IN ($2,$3)", [i, id.kit, id.broken]);
    await owner.query("DELETE FROM resource_booking WHERE institution_id=$1 AND event_id=$2", [i, id.event]);
    await owner.query("DELETE FROM club_event WHERE institution_id=$1 AND id=$2", [i, id.event]);
    await owner.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [i, id.club]);
    await owner.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [i, id.club]);
    await owner.query("DELETE FROM fixture_participant WHERE institution_id=$1 AND fixture_id IN ($2,$3)", [i, id.played, id.unverified]);
    await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2", [i, id.cup]);
    await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [i, id.cup]);
    await owner.query("DELETE FROM team_player WHERE institution_id=$1 AND team_id=$2", [i, id.teamA]);
    await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3,$4)", [i, id.teamA, id.teamB, id.rival]);
    await owner.query("DELETE FROM transport_vehicle WHERE institution_id=$1 AND id IN ($2,$3,$4)", [i, id.bus, id.van, id.parked]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id IN ($2,$3,$4,$5)", [i, id.roomA, id.roomB, id.kit, id.broken]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [i, Object.values(people)]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [Object.values(people)]);
  } finally { await Promise.all([owner.end(), db.end()]); }
});

const seen = async (viewer: Scope) => (await sportProfiles(viewer)).find(p => p.student_id === people.player);

// covers: SP-002
test("the player chooses who sees their profile and which verified items appear, and can withdraw it", async () => {
  await rejects(() => saveSportProfile(coach, { sport, position: "Striker", visible: true, audience: "team" }), /unavailable|out of date|can do this/);
  await rejects(() => saveSportProfile({ ...player, institution: fixtures.otherInstitution }, { sport, position: "Striker", visible: true }), /unavailable|out of date|can do this/);
  assert.deepEqual((await verifiedSportResults(player)).map(r => r.fixture_id), [id.played]);
  await rejects(() => saveSportProfile(player, { sport, position: "Striker", visible: true, audience: "team", showPosition: true, results: [id.unverified] }), /verified for you/);
  await rejects(() => saveSportProfile(mate, { sport, position: "Keeper", visible: true, results: [id.played] }), /verified for you/);

  // Team-mates and the coach only, with the position and one verified result.
  await saveSportProfile(player, { sport, position: "Striker", visible: true, audience: "team", showPosition: true, results: [id.played] });
  const row = await owner.query("SELECT audience,show_position FROM sport_player_profile WHERE institution_id=$1 AND student_id=$2", [i, people.player]);
  assert.deepEqual(row.rows[0], { audience: "team", show_position: true });
  const forMate = await seen(mate);
  assert.equal(forMate?.position, "Striker");
  assert.deepEqual(forMate?.results.map(r => [r.fixture_id, r.score]), [[id.played, "3–1"]]);
  assert.equal(forMate?.audience, null, "readers never receive the player's settings");
  assert.ok(await seen(coach), "the team's coach reads it");
  for (const viewer of [peer, otherCoach, admin, otherCollege, { ...mate, institution: fixtures.otherInstitution }])
    assert.equal(await seen(viewer), undefined, "nobody outside the chosen audience reads it");
  assert.equal((await seen(player))?.audience, "team");

  // Whole college, without the position or any result: readers get only name and sport.
  await saveSportProfile(player, { sport, position: "Striker", visible: true, audience: "college", showPosition: false, results: [] });
  for (const viewer of [peer, otherCoach, admin, mate]) {
    const p = await seen(viewer);
    assert.equal(p?.sport, sport);
    assert.equal(p?.position, null);
    assert.deepEqual(p?.results, []);
  }
  assert.equal((await seen(player))?.position, "Striker", "the player still sees what they keep private");
  assert.equal(await seen(otherCollege), undefined);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM sport_profile_result WHERE institution_id=$1 AND student_id=$2", [i, people.player])).rows[0].n, 0);

  // A save that leaves the choices out keeps them; a result whose verification is withdrawn disappears.
  await saveSportProfile(player, { sport, position: "Striker", visible: true, audience: "college", showPosition: true, results: [id.played] });
  await saveSportProfile(player, { sport, position: "Winger", visible: true });
  assert.deepEqual((await seen(peer))?.results.map(r => r.fixture_id), [id.played]);
  assert.equal((await seen(peer))?.position, "Winger");
  await owner.query("DELETE FROM fixture_participant WHERE institution_id=$1 AND fixture_id=$2 AND student_id=$3", [i, id.played, people.player]);
  assert.deepEqual((await seen(peer))?.results, []);
  await owner.query("INSERT INTO fixture_participant (institution_id,fixture_id,student_id,verified_by) VALUES ($1,$2,$3,$4)", [i, id.played, people.player, coach.account]);

  // Withdrawn: nobody else reads it; a former student's profile is never shown.
  await saveSportProfile(player, { sport, position: "Winger", visible: false });
  for (const viewer of [peer, mate, coach, admin]) assert.equal(await seen(viewer), undefined);
  assert.equal((await seen(player))?.visible, false);
  await saveSportProfile(player, { sport, position: "Winger", visible: true });
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, people.player]);
  try { assert.equal(await seen(peer), undefined); }
  finally { await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, people.player]); }
  const events = await owner.query("SELECT action,entity_id FROM audit_event WHERE institution_id=$1 AND actor_id=$2 ORDER BY occurred_at", [i, people.player]);
  assert.ok(["sport.profile_shared_team", "sport.profile_shared", "sport.profile_private"].every(a => events.rows.some(e => e.action === a)));
  assert.ok(events.rows.every(e => e.entity_id === i), "audit holds only the action, never the profile contents");
});

// covers: SP-013
test("a coach reserves equipment for a future window that is free; overlaps with held times are refused", async () => {
  const window = { team: id.teamA, resource: id.kit, start: local(30), end: local(34) };
  await rejects(() => requestKit(otherCoach, window), /unavailable|out of date|can do this/);
  await rejects(() => requestKit(coach, { ...window, start: local(-3), end: local(-1) }), /future time/);
  await rejects(() => requestKit(coach, { ...window, resource: id.broken }), /out of service/);
  assert.ok(!(await sportOperations(coach)).equipment.some(e => e.id === id.broken));
  await rejects(() => requestKit(coach, { ...window, start: local(201), end: local(202) }), /confirmed campus booking/);

  const first = await requestKit(coach, window);
  const pending = await requestKit(coach, { ...window, start: local(32), end: local(36) }); // a request alone holds nothing
  await moveKit(admin, { id: first, state: "approved", note: "Bibs ready" });
  await rejects(() => requestKit(coach, { ...window, start: local(33), end: local(38) }), /reservation already holds/);
  await rejects(() => moveKit(admin, { id: pending, state: "approved", note: "Overlaps" }), /reservation already holds/);
  const later = await requestKit(coach, { ...window, start: local(34), end: local(38) }); // back-to-back is free
  await moveKit(admin, { id: later, state: "approved", note: "Back to back" });
  const held = (await sportOperations(coach)).held.filter(h => h.item === `Bibs ${tag}`);
  assert.equal(held.length, 3, "two approved reservations and the campus booking");
  assert.deepEqual((await sportOperations(peer)).held, []);
  assert.deepEqual((await sportOperations(otherCollege)).held.filter(h => h.item === `Bibs ${tag}`), []);
  const stored = await owner.query("SELECT state FROM sport_kit_reservation WHERE institution_id=$1 AND resource_id=$2 ORDER BY lower(slot)", [i, id.kit]);
  assert.deepEqual(stored.rows.map(r => r.state), ["approved", "requested", "approved"]);

  // Hand-out and return as before, during the window.
  await owner.query("UPDATE sport_kit_reservation SET slot=tstzrange(clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour') WHERE institution_id=$1 AND id=$2", [i, first]);
  await moveKit(admin, { id: first, state: "issued", note: "Handed to coach" });
  await moveKit(admin, { id: first, state: "returned", note: "All bibs back", condition: "good" });
  assert.equal((await sportOperations(coach)).kit.find(k => k.id === first)?.state, "returned");
});

// covers: SP-014
test("the office approves a trip with a college vehicle that is free, big enough and in use; coach and squad see it", async () => {
  const trip = (team: string, fixture: string, from: number) => requestSportTravel(coach,
    { team, fixture, destination: `Fictional ground ${tag}`, seats: 20, start: local(from), end: local(from + 6) });
  const a = await trip(id.teamA, id.tripA, 57), b = await trip(id.teamB, id.tripB, 58), c = await trip(id.teamA, id.later, 117);

  await rejects(() => decideSportTravel(coach, { id: a, state: "approved", note: "Not the office", vehicle: id.bus }), /unavailable|out of date|can do this/);
  await rejects(() => decideSportTravel(otherCollege, { id: a, state: "approved", note: "Other college", vehicle: id.bus }), /unavailable|out of date|can do this/);
  await rejects(() => decideSportTravel(admin, { id: a, state: "approved", note: "No vehicle" }), /college vehicle/);
  await rejects(() => decideSportTravel(admin, { id: a, state: "approved", note: "Too small", vehicle: id.van }), /fewer seats/);
  await rejects(() => decideSportTravel(admin, { id: a, state: "approved", note: "Parked", vehicle: id.parked }), /active vehicle/);
  await rejects(() => decideSportTravel(admin, { id: a, state: "approved", note: "Not ours", vehicle: randomUUID() }), /active vehicle/);
  assert.equal((await owner.query("SELECT state FROM sport_travel_request WHERE institution_id=$1 AND id=$2", [i, a])).rows[0].state, "requested", "refusals change nothing");

  await decideSportTravel(admin, { id: a, state: "approved", note: "Approved with the team bus", vehicle: id.bus });
  await rejects(() => decideSportTravel(admin, { id: b, state: "approved", note: "Same bus, same time", vehicle: id.bus }), /already assigned to another approved sports trip/);
  assert.equal((await owner.query("SELECT state FROM sport_travel_request WHERE institution_id=$1 AND id=$2", [i, b])).rows[0].state, "requested");
  await decideSportTravel(admin, { id: c, state: "approved", note: "Later trip, same bus", vehicle: id.bus });
  await decideSportTravel(admin, { id: b, state: "declined", note: "No other vehicle free" });
  const assigned = await owner.query("SELECT travel_id,vehicle_id FROM sport_trip_vehicle WHERE institution_id=$1 AND vehicle_id=$2 ORDER BY lower(journey)", [i, id.bus]);
  assert.deepEqual(assigned.rows.map(r => r.travel_id), [a, c]);

  const coachView = (await sportOperations(coach)).travel;
  assert.equal(coachView.find(t => t.id === a)?.vehicle, `Team bus ${tag}`);
  assert.equal(coachView.find(t => t.id === b)?.vehicle, null);
  assert.ok((await sportOperations(admin)).vehicles.some(v => v.id === id.bus) && !(await sportOperations(admin)).vehicles.some(v => v.id === id.parked));
  assert.deepEqual((await sportOperations(coach)).vehicles, [], "only the office picks vehicles");
  for (const member of [player, mate]) assert.deepEqual((await squadSportTrips(member)).filter(t => [a, b, c].includes(t.id)).map(t => [t.id, t.vehicle]),
    [[a, `Team bus ${tag}`], [c, `Team bus ${tag}`]]);
  assert.deepEqual((await squadSportTrips(peer)).filter(t => [a, b, c].includes(t.id)), []);
  assert.deepEqual(await squadSportTrips(coach), []);
  assert.deepEqual((await squadSportTrips({ ...player, institution: fixtures.otherInstitution })), []);
  const audit = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, a]);
  assert.deepEqual(audit.rows.map(r => r.action), ["sport.travel_requested", "sport.travel_approved"], "refused approvals leave no audit event");
});
