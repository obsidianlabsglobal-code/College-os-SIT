// covers: AD-033
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { decideTravel, requestTravel, travelRequests, withdrawTravel } from "../lib/sports-travel";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const ids = { team: randomUUID(), empty: randomUUID(), cup: randomUUID(), other: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const local = (hours: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
  .format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const admin = as.get("admin")!.account, coach = as.get("faculty")!.account;
  await owner.query(`INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by) VALUES
    ($1,$2,$3,'Football','intercollege',current_date+10,current_date+12,$5),($1,$4,$6,'Football','intercollege',current_date+10,current_date+12,$5)`,
    [i, ids.cup, `Zonal cup ${tag}`, ids.other, admin, `Other cup ${tag}`]);
  await owner.query(`INSERT INTO sport_team (institution_id,id,sport,name,coach_id,created_by) VALUES ($1,$2,'Football',$3,$4,$5),($1,$6,'Football',$7,$4,$5)`,
    [i, ids.team, `EEE eleven ${tag}`, coach, admin, ids.empty, `Empty side ${tag}`]);
  await owner.query("INSERT INTO tournament_entry (institution_id,tournament_id,team_id) VALUES ($1,$2,$3),($1,$2,$4)", [i, ids.cup, ids.team, ids.empty]);
  await owner.query("INSERT INTO team_player (institution_id,team_id,student_id,state,reason,decided_by,decided_at) VALUES ($1,$2,$3,'selected','Fit',$4,now())",
    [i, ids.team, as.get("student")!.account, coach]);
});
after(async () => {
  const travel = "SELECT id FROM sport_travel WHERE institution_id=$1 AND team_id IN ($2,$3)";
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (${travel})`, [i, ids.team, ids.empty]);
  await owner.query(`DELETE FROM sport_traveller WHERE institution_id=$1 AND travel_id IN (${travel})`, [i, ids.team, ids.empty]);
  await owner.query("DELETE FROM sport_travel WHERE institution_id=$1 AND team_id IN ($2,$3)", [i, ids.team, ids.empty]);
  await owner.query("DELETE FROM team_player WHERE institution_id=$1 AND team_id IN ($2,$3)", [i, ids.team, ids.empty]);
  await owner.query("DELETE FROM tournament_entry WHERE institution_id=$1 AND team_id IN ($2,$3)", [i, ids.team, ids.empty]);
  await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)", [i, ids.team, ids.empty]);
  await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id IN ($2,$3)", [i, ids.cup, ids.other]);
  await Promise.all([db.end(), owner.end()]);
});

test("the coach asks to travel with the selected squad and the office approves with a reason", async () => {
  const coach = as.get("faculty")!, admin = as.get("admin")!, student = as.get("student")!;
  const trip = { team: ids.team, tournament: ids.cup, destination: "Fictional Stadium, Hassan", purpose: "Zonal quarter-final", departs: local(48), returns: local(60) };
  for (const alias of ["student", "admin", "principal", "replacement", "hod"]) await rejects(() => requestTravel(as.get(alias)!, trip));
  await rejects(() => requestTravel({ ...as.get("tenant")!, role: "faculty" }, trip));
  await rejects(() => requestTravel(coach, { ...trip, tournament: ids.other }), /not entered/);
  await rejects(() => requestTravel(coach, { ...trip, returns: local(40) }), /after the departure/);
  await rejects(() => requestTravel(coach, { ...trip, departs: local(-2), returns: local(5) }), /future/);
  await rejects(() => requestTravel(coach, { ...trip, team: ids.empty }), /Select players/);
  const id = await requestTravel(coach, trip);
  const seen = (await travelRequests(student)).find(t => t.id === id)!;
  assert.deepEqual([seen.state, seen.squad], ["requested", ["Asha Sen"]], "the travelling student sees the request");
  assert.equal(seen.departs.getTime() - Date.now() > 47 * 3600000, true);
  for (const alias of ["outsider", "replacement", "principal"]) assert.ok(!(await travelRequests(as.get(alias)!)).some(t => t.id === id));
  assert.ok(!(await travelRequests({ ...as.get("tenant")!, role: "admin" })).some(t => t.id === id));
  for (const alias of ["faculty", "hod", "student"]) await rejects(() => decideTravel(as.get(alias)!, { travel: id, decision: "approved", reason: "x" }));
  await rejects(() => decideTravel({ ...as.get("tenant")!, role: "admin" }, { travel: id, decision: "approved", reason: "x" }));
  await rejects(() => withdrawTravel(student, id));
  await decideTravel(admin, { travel: id, decision: "approved", reason: "Bus and staff escort confirmed" });
  await rejects(() => decideTravel(admin, { travel: id, decision: "declined", reason: "x" }), /already decided/);
  await rejects(() => withdrawTravel(coach, id), /no longer/);
  assert.deepEqual((await travelRequests(coach)).filter(t => t.id === id).map(t => [t.state, t.reason]), [["approved", "Bus and staff escort confirmed"]]);
  const second = await requestTravel(coach, { ...trip, purpose: "Zonal semi-final" });
  await withdrawTravel(coach, second);
  assert.ok(!(await travelRequests(student)).some(t => t.id === second), "withdrawn requests leave the student's list");
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3) ORDER BY id", [i, id, second]);
  assert.deepEqual(rows.map(r => r.action), ["sport.travel_requested", "sport.travel_approved", "sport.travel_requested", "sport.travel_withdrawn"]);
});
