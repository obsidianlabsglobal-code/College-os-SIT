// covers: SP-004, SP-014, AD-033
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { assignCoach, createTeam, createTournament, decideTrial, enterTeam, requestTrial, scheduleFixture, setTrials, sportsOverview } from "../lib/sports";
import { decideSportTravel, requestSportTravel, sportOperations, verifyExternalOpponent } from "../lib/sports-operations";
import { decideTravel, requestTravel, travelRequests, withdrawTravel } from "../lib/sports-travel";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// Integration of dot/sports onto the AD-033 base: the squad selection, the tournament trip (sport_travel) and the
// per-fixture trip (sport_travel_request) are separate records for the same team and must not read or move each other.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), i = fixtures.institution;
const tag = randomUUID().slice(0, 7), sport = `Coexist sport ${tag}`, room = randomUUID();
let admin: Scope, coach: Scope, student: Scope, hod: Scope, tenantAdmin: Scope, event: string, team: string, rival: string, fixture: string;
// A late-evening slot nine days out keeps the coach (also the official) clear of classes and other fixtures.
const evening = (time: string) => `${date(9 * 24).slice(0, 10)}T${time}`;
const date = (hours: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
  .format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");
const denied = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
async function actor(alias: string, role: Scope["role"]): Promise<Scope> {
  const { rows: [p] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
  return { institution: i, account: p.id, role };
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL])
    assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  [admin, coach, student, hod] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("student", "student"), actor("hod", "hod")]);
  tenantAdmin = { ...admin, institution: fixtures.otherInstitution };
  await owner.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, room, `Ground ${tag}`]);
  event = await createTournament(admin, { name: `Coexist cup ${tag}`, sport, level: "intercollege", starts_on: date(-48).slice(0, 10), ends_on: date(480).slice(0, 10) });
  team = await createTeam(admin, { name: `Coexist home ${tag}`, sport, external: false });
  rival = await createTeam(admin, { name: `Coexist away ${tag}`, sport, external: true });
  await verifyExternalOpponent(admin, { team: rival, institution: `Coexist College ${tag}`, contactRole: "Sports Officer", method: "federation_listing" });
  await assignCoach(admin, { team, coach: coach.account });
  for (const t of [team, rival]) await enterTeam(admin, { tournament: event, team: t });
  fixture = await scheduleFixture(admin, { tournament: event, home: team, away: rival, venue: room, official: coach.account, minutes: 60, start: evening("22:00") });
});
after(async () => {
  try {
    const trips = "SELECT id FROM sport_travel WHERE institution_id=$1 AND team_id=$2";
    const legs = "SELECT id FROM sport_travel_request WHERE institution_id=$1 AND team_id=$2";
    await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${trips}) OR entity_id IN (${legs}) OR entity_id=$2)`, [i, team]);
    await owner.query(`DELETE FROM sport_traveller WHERE institution_id=$1 AND travel_id IN (${trips})`, [i, team]);
    await owner.query("DELETE FROM sport_travel WHERE institution_id=$1 AND team_id=$2", [i, team]);
    await owner.query("DELETE FROM sport_travel_request WHERE institution_id=$1 AND team_id=$2", [i, team]);
    await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2", [i, event]);
    await owner.query("DELETE FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2", [i, event]);
    await owner.query("DELETE FROM team_player WHERE institution_id=$1 AND team_id=$2", [i, team]);
    await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [i, event]);
    await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)", [i, team, rival]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
  } finally { await Promise.all([owner.end(), db.end()]); }
});

test("squad selection, the AD-033 tournament trip and a per-fixture trip coexist for one team without interfering", async () => {
  // Squad approval: trials, the student's request and the coach's selection.
  await denied(() => setTrials(student, { team, open: true }));
  await setTrials(coach, { team, open: true });
  await requestTrial(student, team);
  await denied(() => decideTrial(hod, { team, student: student.account, decision: "selected", reason: "Not the coach" }));
  await denied(() => decideTrial(student, { team, student: student.account, decision: "selected", reason: "Self" }));
  await decideTrial(coach, { team, student: student.account, decision: "selected", reason: "Squad depth" });
  const squad = (await sportsOverview(coach)).teams.find(t => t.id === team)!;
  assert.deepEqual(squad.requests.filter(r => r.state === "selected").map(r => r.student_id), [student.account]);

  // AD-033: tournament trip for the selected squad.
  const trip = { team, tournament: event, destination: "Fictional zonal stadium", purpose: "Zonal round", departs: date(48), returns: date(72) };
  await denied(() => requestTravel(student, trip));
  await denied(() => requestTravel({ ...tenantAdmin, role: "faculty" }, trip));
  const tour = await requestTravel(coach, trip);

  // SP-014: a per-fixture trip for the same team and tournament.
  const leg = { team, fixture, destination: "Fictional away ground", seats: 14, start: evening("20:30"), end: evening("23:45") };
  await denied(() => requestSportTravel(student, leg));
  await denied(() => requestSportTravel(hod, leg));
  const fixtureTrip = await requestSportTravel(coach, leg);
  await denied(() => requestSportTravel(coach, leg), /one open request/);

  // Each decision only reaches its own record; the other module's id is not found.
  await denied(() => decideTravel(admin, { travel: fixtureTrip, decision: "approved", reason: "Wrong module" }));
  await denied(() => decideSportTravel(admin, { id: tour, state: "approved", note: "Wrong module" }));
  await denied(() => decideTravel(coach, { travel: tour, decision: "approved", reason: "Not the office" }));
  await denied(() => decideSportTravel(coach, { id: fixtureTrip, state: "approved", note: "Not the office" }));
  await denied(() => decideTravel(tenantAdmin, { travel: tour, decision: "approved", reason: "Other college" }));
  await denied(() => decideSportTravel(tenantAdmin, { id: fixtureTrip, state: "approved", note: "Other college" }));

  await decideTravel(admin, { travel: tour, decision: "approved", reason: "Coach and escort confirmed" });
  await decideSportTravel(admin, { id: fixtureTrip, state: "declined", note: "Use the tournament coach" });

  const tours = (await travelRequests(coach)).filter(t => t.team === `Coexist home ${tag}`);
  assert.deepEqual(tours.map(t => [t.id, t.state, t.squad]), [[tour, "approved", ["Asha Sen"]]], "the AD-033 trip keeps the selected squad and its approval");
  assert.ok((await travelRequests(student)).some(t => t.id === tour && t.state === "approved"), "the selected player sees the approved trip");
  const legs = (await sportOperations(coach)).travel.filter(t => t.id === fixtureTrip);
  assert.deepEqual(legs.map(t => [t.state, t.seats]), [["declined", 14]], "the fixture trip decision did not move the tournament trip");
  await denied(() => withdrawTravel(coach, tour), /no longer/);
  assert.deepEqual((await sportOperations(tenantAdmin)).travel, []);
  assert.ok(!(await travelRequests(tenantAdmin)).some(t => t.id === tour));

  // The squad is untouched by both trips, and a declined fixture trip frees the fixture for a new request.
  const still = (await sportsOverview(coach)).teams.find(t => t.id === team)!;
  assert.deepEqual(still.requests.filter(r => r.state === "selected").map(r => r.student_id), [student.account]);
  const again = await requestSportTravel(coach, leg);
  assert.notEqual(again, fixtureTrip);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM sport_travel WHERE institution_id=$1 AND team_id=$2", [i, team])).rows[0].n, 1);
});
