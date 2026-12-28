// covers: SP-008, SP-009, SP-012, SP-024
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addSportVenue, brackets, createTeam, createTournament, enterTeam, recordResult, scheduleBracketMatch, scheduleFixture, sportVenueAvailability, sportsOverview, startBracket } from "../lib/sports";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution, tag = randomUUID().slice(0, 7), sport = `Bracket sport ${tag}`;
const grounds: string[] = [], teams: string[] = [], tournaments: string[] = [];
let admin: Scope, teacher: Scope, student: Scope;
async function actor(alias: string, role: Scope["role"]): Promise<Scope> {
  const { rows: [p] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
  return { account: p.id, role, institution: i };
}
const date = (hours: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
  .format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL])
    assert.ok(url && ["127.0.0.1","localhost"].includes(new URL(url).hostname));
  [admin, teacher, student] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("student", "student")]);
});
after(async () => {
  try {
    await owner.query("DELETE FROM sport_bracket_match WHERE institution_id=$1 AND tournament_id=ANY($2)", [i,tournaments]);
    await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND tournament_id=ANY($2)", [i,tournaments]);
    await owner.query("DELETE FROM tournament_entry WHERE institution_id=$1 AND tournament_id=ANY($2)", [i,tournaments]);
    await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=ANY($2)", [i,tournaments]);
    await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id=ANY($2)", [i,teams]);
    await owner.query("DELETE FROM sport_venue WHERE institution_id=$1 AND resource_id=ANY($2)", [i,grounds]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i,grounds]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

// covers: SP-008, SP-009, SP-012, SP-024
test("a published knockout bracket advances verified winners, prevents conflicts, and only reveals times for an approved ground", async () => {
  const venueSpec = { name: `First field ${tag}`, location: "Fictional campus", type: "field" };
  await assert.rejects(() => addSportVenue(student, venueSpec), /unavailable|out of date|can do this/);
  const field = await addSportVenue(admin, venueSpec);
  grounds.push(field);
  await assert.rejects(() => addSportVenue(admin, venueSpec), /already listed/);
  const court = await addSportVenue(admin, { ...venueSpec, name: `Second court ${tag}`, type: "court" });
  grounds.push(court);
  const cup = await createTournament(admin, { name: `Cup ${tag}`, sport, level:"intramural", format:"knockout", starts_on: date(-240).slice(0,10), ends_on: date(240).slice(0,10) });
  tournaments.push(cup);
  for (const name of ["Alpha","Bravo","Charlie","Delta","Echo"]) teams.push(await createTeam(admin, { name:`${name} ${tag}`, sport, external:false }));
  const base = { tournament:cup, venue:field, official:teacher.account, minutes:60 };
  await assert.rejects(() => startBracket(student, cup), /unavailable|out of date|can do this/);
  await assert.rejects(() => startBracket(admin, cup), /Enter 2/);
  for (const team of teams.slice(0,4)) await enterTeam(admin, { tournament:cup, team });
  await startBracket(admin, cup);
  await assert.rejects(() => startBracket(admin, cup), /already published/);
  await assert.rejects(() => enterTeam(admin, { tournament:cup, team:teams[4] }), /Entries are closed/);
  await assert.rejects(() => scheduleFixture(admin,{ ...base, home:teams[0], away:teams[1],start:date(-9) }), /Use the tournament bracket/);
  const first = { ...base, round:1, position:1, start:date(-9) };
  const second = { ...base, round:1, position:2, start:date(-6) };
  const final = { ...base, round:2, position:1, start:date(-2) };
  assert.equal((await brackets(student)).find(x => x.tournament===cup && x.round===2)?.home, null);
  await assert.rejects(() => scheduleBracketMatch(admin,final), /both teams/);
  await assert.rejects(() => scheduleBracketMatch(teacher,first), /unavailable|out of date|can do this/);
  const match = await scheduleBracketMatch(admin,first);
  await assert.rejects(() => scheduleBracketMatch(admin,{...second, venue:court, start:first.start}), /match official/);
  const match2 = await scheduleBracketMatch(admin,second);
  await assert.rejects(() => recordResult(teacher,{fixture:match, home:1, away:1}), /need a winner/);
  await assert.rejects(() => recordResult(admin,{fixture:match, home:2, away:1}), /unavailable|out of date|can do this/);
  const studentRole = await owner.query<{id:string}>(`INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')
    ON CONFLICT DO NOTHING RETURNING id`, [i,teacher.account]);
  try {
    await assert.rejects(() => recordResult({ ...teacher, role:"student" },{fixture:match,home:2,away:1}), /unavailable|out of date|can do this/);
    const { rows: facultyRows } = await owner.query<{id:string}>(`UPDATE membership SET ended_at=clock_timestamp()
      WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL RETURNING id`, [i,teacher.account]);
    try {
      await assert.rejects(() => recordResult(teacher,{fixture:match,home:2,away:1}), /unavailable|out of date|can do this/);
      assert.equal((await brackets(student)).find(x=>x.fixture_id===match)?.winner,null);
    } finally {
      await owner.query("UPDATE membership SET ended_at=NULL WHERE id=ANY($1)",[facultyRows.map(x=>x.id)]);
    }
  } finally {
    await owner.query("DELETE FROM membership WHERE id=ANY($1)",[studentRole.rows.map(x=>x.id)]);
  }
  await recordResult(teacher,{fixture:match, home:2, away:1});
  assert.equal((await brackets(student)).find(x=>x.tournament===cup && x.round===2)?.home_id,teams[0]);
  await recordResult(teacher,{fixture:match2, home:0, away:2});
  await assert.rejects(() => scheduleBracketMatch(admin,{ ...final, start:second.start }), /after both earlier matches/);
  const match3 = await scheduleBracketMatch(admin,final);
  await assert.rejects(() => recordResult(teacher,{fixture:match, home:0, away:4, reason:"Changed score"}), /scheduled next match/);
  await recordResult(teacher,{fixture:match3, home:0, away:2});
  assert.equal((await brackets(student)).find(x=>x.tournament===cup && x.round===2)?.winner,`Delta ${tag}`);
  assert.equal((await sportsOverview(student)).standings.filter(x=>x.tournament_id===cup).length,0);
  const venue = await sportVenueAvailability(student, {venue:field, day:first.start.slice(0,10)});
  assert.ok(venue && venue.busy.length > 0 && venue.free.length > 0);
  assert.equal(venue.type,"field");
  assert.deepEqual(Object.keys(venue.busy[0]).sort(),["end","start"]);
  const other = {...student,institution:fixtures.otherInstitution};
  assert.equal(await sportVenueAvailability(other, {venue:field,day:first.start.slice(0,10)}),null);
  assert.deepEqual(await brackets(other),[]);
});
