// covers: SL-002
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { assignCoach, createTeam, decideTrial, requestTrial, saveSportProfile, setTrials } from "../lib/sports";
import { mySportsSpecialization } from "../lib/sport-specialization";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const sport = `Kabaddi ${tag}`;
const mate = randomUUID(), lone = randomUUID();
const team = { dept: "", open: "", rival: "", other: "" };
let admin: Scope, coach: Scope, asha: Scope, tenant: Scope, mateScope: Scope, loneScope: Scope;
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  [admin, coach, asha, tenant] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("student", "student"), actor("tenant", "student", f.otherInstitution)]);
  for (const [id, name] of [[mate, "Fictional Raider"], [lone, "Fictional Newcomer"]]) {
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `${name} ${tag}`, `${id}@nexus.example.invalid`]);
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [f.institution, id]);
  }
  // Only the first student has a current course in the team's department; the second has no enrolment at all.
  await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [f.institution, f.offering, mate]);
  mateScope = { role: "student", institution: f.institution, account: mate };
  loneScope = { role: "student", institution: f.institution, account: lone };
  team.dept = await createTeam(admin, { sport, name: `Department seven ${tag}`, department: f.department, external: false });
  team.open = await createTeam(admin, { sport, name: `College seven ${tag}`, external: false });
  team.rival = await createTeam(admin, { sport, name: `Visiting seven ${tag}`, external: true });
  team.other = await createTeam(admin, { sport: `Chess ${tag}`, name: `Chess club board ${tag}`, external: false });
});

after(async () => {
  const teams = Object.values(team).filter(Boolean);
  await owner.query("DELETE FROM team_player WHERE institution_id=$1 AND team_id=ANY($2)", [f.institution, teams]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=ANY($2) OR actor_id=ANY($3))", [f.institution, teams, [mate, lone]]);
  await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id=ANY($2)", [f.institution, teams]);
  await owner.query("DELETE FROM sport_player_profile WHERE student_id=ANY($1)", [[mate, lone]]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, [mate, lone]]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, [mate, lone]]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [[mate, lone]]);
  await Promise.all([owner.end(), db.end()]);
});

test("a student sees their own sport and position with the matching teams, eligibility and trial state", async () => {
  assert.deepEqual(await mySportsSpecialization(mateScope), { profile: null, teams: [] }, "no profile yet");

  // The specialization matches the team's sport ignoring case and spacing, leaves out external opponents and other sports.
  await saveSportProfile(mateScope, { sport: `  kabaddi ${tag} `, position: "Raider", visible: false });
  const first = (await mySportsSpecialization(mateScope))!;
  assert.deepEqual(first.profile, { sport: `kabaddi ${tag}`, position: "Raider", visible: false }, "private profiles are still the student's own to see");
  assert.deepEqual(first.teams.map(t => t.id).sort(), [team.dept, team.open].sort());
  const dept = first.teams.find(t => t.id === team.dept)!;
  assert.deepEqual([dept.department, dept.eligible, dept.trials_open, dept.my_state], ["Electronics and Communication Engineering", true, false, null]);

  // Without a course in the department the same team shows as not eligible; the open team stays eligible.
  await saveSportProfile(loneScope, { sport, position: "Defender", visible: true });
  const lonely = (await mySportsSpecialization(loneScope))!;
  assert.deepEqual(lonely.teams.map(t => [t.id, t.eligible]).sort(), [[team.dept, false], [team.open, true]].sort());

  // Trial requests and the coach's decision show through.
  await assignCoach(admin, { team: team.dept, coach: coach.account });
  await setTrials(coach, { team: team.dept, open: true });
  assert.equal((await mySportsSpecialization(mateScope))!.teams.find(t => t.id === team.dept)!.trials_open, true);
  await requestTrial(mateScope, team.dept);
  assert.equal((await mySportsSpecialization(mateScope))!.teams.find(t => t.id === team.dept)!.my_state, "requested");
  await decideTrial(coach, { team: team.dept, student: mate, decision: "selected", reason: "Strong raids in the fictional trial." });
  const selected = (await mySportsSpecialization(mateScope))!.teams.find(t => t.id === team.dept)!;
  assert.deepEqual([selected.my_state, selected.my_reason, selected.coach], ["selected", "Strong raids in the fictional trial.", "Riya Rao"]);

  // Sharing is the student's choice and shows on their own view.
  await saveSportProfile(mateScope, { sport, position: "All-rounder", visible: true });
  assert.deepEqual((await mySportsSpecialization(mateScope))!.profile, { sport, position: "All-rounder", visible: true });
});

test("only a current student sees a specialization, and only their own in their own college", async () => {
  for (const who of [admin, coach, { ...admin, role: "principal" as const }, { ...mateScope, role: "faculty" as const }])
    assert.equal(await mySportsSpecialization(who), null);
  assert.equal(await mySportsSpecialization({ ...mateScope, institution: f.otherInstitution }), null, "no membership in the other college");
  const other = await mySportsSpecialization(tenant);
  assert.ok(other && !other.teams.some(t => Object.values(team).includes(t.id)), "another college's student never sees these teams");
  assert.ok(other.profile === null || !other.profile.sport.includes(tag));
  const ashas = await mySportsSpecialization(asha);
  assert.ok(ashas && ashas.profile?.position !== "All-rounder", "another student's profile is never returned as one's own");

  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [f.institution, mate]);
  assert.equal(await mySportsSpecialization(mateScope), null, "a former student sees nothing");
  await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, mate]);
});
