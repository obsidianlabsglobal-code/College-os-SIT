// covers: SP-008, SP-009, SP-012, SP-021, SP-022, SP-024
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { assignCoach, brackets, createTeam, createTournament, decideTrial, draftKnockoutDraw, draftSportPlan, draftTrainingPlan, drawFirstRound, enterTeam,
  recordResult, requestTrial, scheduleBracketMatch, scheduleFixture, setEntrySeed, setTiebreakRule, setTrials, sportsOverview, sportVenueAvailability, startBracket,
  type DrawEntry } from "../lib/sports";
import { externalOpponents, verifyExternalOpponent } from "../lib/sports-operations";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution, tag = randomUUID().slice(0, 7), sport = `Competition sport ${tag}`;
const rooms = { field: randomUUID(), hall: randomUUID(), ground: randomUUID() };
const exams: string[] = [];
let admin: Scope, teacher: Scope, hod: Scope, student: Scope, otherOffice: Scope;
const rejects = (run: () => Promise<unknown>, pattern: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && pattern.test((e as Error).message));
async function actor(alias: string, role: Scope["role"]): Promise<Scope> {
  const { rows: [p] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
  return { account: p.id, role, institution: i };
}
const local = (hours: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
  .format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");
const day = (offset: number) => local(offset * 24).slice(0, 10);
const ist = (d: string, time: string) => new Date(`${d}T${time}:00+05:30`);
const overlaps = (a: { start: Date; end: Date }, from: Date, to: Date) => a.start < to && a.end > from;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  [admin, teacher, hod, student] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("hod", "hod"), actor("student", "student")]);
  otherOffice = { ...admin, institution: fixtures.otherInstitution };
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES ($1,$2,'admin') ON CONFLICT DO NOTHING", [otherOffice.institution, otherOffice.account]);
  for (const [id, name] of [[rooms.field, `Field ${tag}`], [rooms.hall, `Hall ${tag}`], [rooms.ground, `Ground ${tag}`]])
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, id, name]);
});
after(async () => {
  try {
    const { rows } = await owner.query<{ id: string }>("SELECT id FROM sport_tournament WHERE institution_id=$1 AND sport=$2", [i, sport]);
    const events = rows.map(r => r.id);
    const teams = (await owner.query<{ id: string }>("SELECT id FROM sport_team WHERE institution_id=$1 AND sport=$2", [i, sport])).rows.map(r => r.id);
    await owner.query("DELETE FROM sport_bracket_match WHERE institution_id=$1 AND tournament_id=ANY($2)", [i, events]);
    await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND tournament_id=ANY($2)", [i, events]);
    await owner.query("DELETE FROM tournament_entry WHERE institution_id=$1 AND tournament_id=ANY($2)", [i, events]);
    await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=ANY($2)", [i, events]);
    await owner.query("DELETE FROM team_training WHERE institution_id=$1 AND team_id=ANY($2)", [i, teams]);
    await owner.query("DELETE FROM team_player WHERE institution_id=$1 AND team_id=ANY($2)", [i, teams]);
    await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id=ANY($2)", [i, teams]);
    await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=ANY($2)", [i, exams]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(rooms)]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [otherOffice.institution, otherOffice.account]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

// covers: SP-008
test("any field of 2 to 32 is drawn into a bracket: seeds are placed apart and the top seeds get byes", () => {
  const field = (names: string, seeds: Record<string, number> = {}): DrawEntry[] => names.split("")
    .map(n => ({ id: n, name: n, seed: seeds[n] ?? null })).sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99) || a.name.localeCompare(b.name));
  const shape = (entries: DrawEntry[]) => drawFirstRound(entries)?.pairs.map(p => `${p.home.id}${p.away?.id ?? "-"}`).join(" ");
  assert.equal(drawFirstRound(field("A")), null);
  assert.equal(drawFirstRound(Array.from({ length: 33 }, (_, n) => ({ id: `${n}`, name: `${n}`, seed: null }))), null);
  assert.equal(shape(field("AB")), "AB");
  assert.equal(shape(field("ABCD")), "AB CD", "an unseeded full field keeps the alphabetical pairing");
  assert.equal(shape(field("ABCD", { D: 1 })), "DC AB", "seed 1 meets the lowest rank");
  assert.equal(shape(field("ABC")), "A- BC");
  assert.equal(shape(field("ABCDEF", { F: 1, E: 2 })), "F- BC E- AD", "the top two seeds get the two byes, in separate halves");
  const big = drawFirstRound(Array.from({ length: 17 }, (_, n) => ({ id: `${n + 1}`, name: `${n + 1}`, seed: n + 1 })))!;
  assert.equal(big.size, 32);
  assert.equal(big.pairs.filter(p => !p.away).length, 15);
  assert.deepEqual(big.pairs.filter(p => p.away).map(p => [p.home.seed, p.away!.seed]), [[16, 17]]);
});

// covers: SP-008, SP-022, SP-024
test("the office seeds a five-team knockout, previews the draw, byes advance, and a level score advances only the verified tie-break winner", async () => {
  const cup = await createTournament(admin, { name: `Seeded cup ${tag}`, sport, level: "intramural", format: "knockout", starts_on: day(-10), ends_on: day(20) });
  const league = await createTournament(admin, { name: `Plain league ${tag}`, sport, level: "intramural", starts_on: day(-10), ends_on: day(20) });
  await rejects(() => createTournament(admin, { name: `Bad league ${tag}`, sport, level: "intramural", tiebreak: "penalties", starts_on: day(-1), ends_on: day(2) }), /Only knockout/);
  const team: Record<string, string> = {};
  for (const n of ["Alpha", "Bravo", "Charlie", "Delta", "Echo"]) team[n] = await createTeam(admin, { name: `${n} ${tag}`, sport, external: false });
  await rejects(() => enterTeam(admin, { tournament: league, team: team.Alpha, seed: 1 }), /knockout tournaments only/);
  await enterTeam(admin, { tournament: cup, team: team.Echo, seed: 1 });
  await rejects(() => enterTeam(admin, { tournament: cup, team: team.Delta, seed: 1 }), /Seed 1 is already given/);
  await enterTeam(admin, { tournament: cup, team: team.Delta, seed: 3 });
  for (const n of ["Alpha", "Bravo", "Charlie"]) await enterTeam(admin, { tournament: cup, team: team[n] });
  await rejects(() => setEntrySeed(student, { tournament: cup, team: team.Delta, seed: 2 }), /unavailable|out of date|can do this/);
  await rejects(() => setEntrySeed(otherOffice, { tournament: cup, team: team.Delta, seed: 2 }), /unavailable|out of date|can do this/);
  await setEntrySeed(admin, { tournament: cup, team: team.Delta, seed: 2 });
  assert.equal((await owner.query("SELECT seed FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2 AND team_id=$3", [i, cup, team.Delta])).rows[0].seed, 2);

  // SP-022: the draft draw is read-only and office-only.
  assert.equal(await draftKnockoutDraw(student, cup), null);
  assert.equal(await draftKnockoutDraw(otherOffice, cup), null);
  const draft = await draftKnockoutDraw(admin, cup);
  assert.equal(draft?.size, 8);
  assert.deepEqual(draft!.pairs.map(p => [p.home.name, p.away?.name ?? null]),
    [[`Echo ${tag}`, null], [`Bravo ${tag}`, `Charlie ${tag}`], [`Delta ${tag}`, null], [`Alpha ${tag}`, null]]);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM sport_bracket_match WHERE institution_id=$1 AND tournament_id=$2", [i, cup])).rows[0].n, 0);

  await startBracket(admin, cup);
  assert.equal(await draftKnockoutDraw(admin, cup), null, "no draft once published");
  await rejects(() => setEntrySeed(admin, { tournament: cup, team: team.Alpha, seed: 3 }), /fixed once the bracket is published/);
  const view = (await brackets(student)).filter(b => b.tournament === cup);
  assert.equal(view.length, 7);
  assert.deepEqual(view.filter(b => b.round === 1 && b.bye).map(b => b.winner).sort(), [`Alpha ${tag}`, `Delta ${tag}`, `Echo ${tag}`]);
  const semi = (position: number) => view.find(b => b.round === 2 && b.position === position)!;
  assert.deepEqual([semi(1).home_id, semi(1).away_id], [team.Echo, null], "the bye winner waits for the Bravo v Charlie winner");
  assert.deepEqual([semi(2).home_id, semi(2).away_id], [team.Delta, team.Alpha], "two byes meet without either playing");
  const base = { tournament: cup, venue: rooms.ground, official: teacher.account, minutes: 60 };
  await rejects(() => scheduleBracketMatch(admin, { ...base, round: 1, position: 1, start: local(-40) }), /has a bye/);
  await assert.rejects(owner.query("UPDATE sport_bracket_match SET fixture_id=$3 WHERE institution_id=$1 AND tournament_id=$2 AND round=1 AND position=1",
    [i, cup, randomUUID()]), /sport_bracket_bye_unplayed/, "a bye can never hold a fixture");
  const opener = await scheduleBracketMatch(admin, { ...base, round: 1, position: 2, start: local(-40) });
  await scheduleBracketMatch(admin, { ...base, round: 2, position: 2, start: local(-38) });

  // SP-024: no rule, no winner from a level score.
  await rejects(() => recordResult(teacher, { fixture: opener, home: 1, away: 1 }), /need a winner.*tie-break rule/);
  await rejects(() => setTiebreakRule(student, { tournament: cup, rule: "penalties" }), /unavailable|out of date|can do this/);
  await rejects(() => setTiebreakRule(otherOffice, { tournament: cup, rule: "penalties" }), /unavailable|out of date|can do this/);
  await rejects(() => setTiebreakRule(admin, { tournament: league, rule: "penalties" }), /Only knockout/);
  await setTiebreakRule(admin, { tournament: cup, rule: "penalties" });
  await rejects(() => recordResult(teacher, { fixture: opener, home: 1, away: 1 }), /penalty shootout score as well/);
  await rejects(() => recordResult(teacher, { fixture: opener, home: 1, away: 1, tiebreakHome: 3, tiebreakAway: 3 }), /must have a winner/);
  await rejects(() => recordResult(teacher, { fixture: opener, home: 2, away: 1, tiebreakHome: 3, tiebreakAway: 4 }), /only when the match ends level/);
  await rejects(() => recordResult(admin, { fixture: opener, home: 1, away: 1, tiebreakHome: 3, tiebreakAway: 4 }), /unavailable|out of date|can do this/);
  await rejects(() => recordResult(hod, { fixture: opener, home: 1, away: 1, tiebreakHome: 3, tiebreakAway: 4 }), /unavailable|out of date|can do this/);
  assert.equal((await owner.query("SELECT state FROM sport_fixture WHERE institution_id=$1 AND id=$2", [i, opener])).rows[0].state, "scheduled");
  await recordResult(teacher, { fixture: opener, home: 1, away: 1, tiebreakHome: 3, tiebreakAway: 4 });
  assert.deepEqual((await owner.query("SELECT home_score,away_score,tiebreak_home,tiebreak_away FROM sport_fixture WHERE institution_id=$1 AND id=$2", [i, opener])).rows[0],
    { home_score: 1, away_score: 1, tiebreak_home: 3, tiebreak_away: 4 });
  const after1 = (await brackets(student)).filter(b => b.tournament === cup);
  assert.equal(after1.find(b => b.fixture_id === opener)?.winner, `Charlie ${tag}`);
  assert.equal(after1.find(b => b.round === 2 && b.position === 1)?.away_id, team.Charlie, "the tie-break winner advances");
  const shown = (await sportsOverview(student)).fixtures.find(f => f.id === opener)!;
  assert.deepEqual([shown.tiebreak_rule, shown.tiebreak_home, shown.tiebreak_away], ["penalties", 3, 4]);
  await rejects(() => setTiebreakRule(admin, { tournament: cup, rule: "extra_time" }), /cannot change/);

  // Downstream protection: once the next match is scheduled, a revision cannot swap the team that advanced.
  await scheduleBracketMatch(admin, { ...base, round: 2, position: 1, start: local(-36) });
  await rejects(() => recordResult(teacher, { fixture: opener, home: 1, away: 1, tiebreakHome: 5, tiebreakAway: 4, reason: "Shootout recount" }), /scheduled next match/);
  await rejects(() => recordResult(teacher, { fixture: opener, home: 2, away: 1, reason: "Late goal" }), /scheduled next match/);
  await recordResult(teacher, { fixture: opener, home: 0, away: 1, reason: "Disallowed equaliser" });
  assert.deepEqual((await owner.query("SELECT tiebreak_home,tiebreak_away,revision FROM sport_fixture WHERE institution_id=$1 AND id=$2", [i, opener])).rows[0],
    { tiebreak_home: null, tiebreak_away: null, revision: 2 }, "a decided score clears the tie-break");
  assert.equal((await brackets(student)).find(b => b.tournament === cup && b.round === 2 && b.position === 1)?.away_id, team.Charlie);
  assert.deepEqual(await brackets({ ...student, institution: fixtures.otherInstitution }), []);
  const actions = (await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3,$4)", [i, cup, team.Delta, opener])).rows.map(r => r.action);
  for (const action of ["sport.tiebreak_rule_set", "sport.entry_seeded", "sport.result_recorded", "sport.result_revised"]) assert.ok(actions.includes(action), action);
});

// covers: SP-021
test("only an external opponent the office has verified can be scheduled, and its record stays with this college", async () => {
  const cup = await createTournament(admin, { name: `Invitation cup ${tag}`, sport, level: "intercollege", starts_on: day(-10), ends_on: day(20) });
  const home = await createTeam(admin, { name: `College side ${tag}`, sport, external: false });
  const visitor = await createTeam(admin, { name: `Visiting side ${tag}`, sport, external: true });
  for (const t of [home, visitor]) await enterTeam(admin, { tournament: cup, team: t });
  const fixture = { tournament: cup, home, away: visitor, venue: rooms.ground, official: teacher.account, minutes: 60, start: local(-30) };
  await rejects(() => scheduleFixture(admin, fixture), /verified this external opponent/);
  assert.deepEqual(await draftSportPlan(admin, { tournament: cup, home, away: visitor, venue: rooms.ground, official: teacher.account, day: day(3) }), []);
  const record = { team: visitor, institution: `Fictional Institute ${tag}`, contactRole: "Physical Education Director", method: "official_letter" };
  await rejects(() => verifyExternalOpponent(teacher, record), /unavailable|out of date|can do this/);
  await rejects(() => verifyExternalOpponent(student, record), /unavailable|out of date|can do this/);
  await rejects(() => verifyExternalOpponent(otherOffice, record), /unavailable|out of date|can do this/);
  await rejects(() => verifyExternalOpponent(admin, { ...record, team: home }), /Only external opponents/);
  await rejects(() => verifyExternalOpponent(admin, { ...record, contactRole: "coach@example.invalid" }), /role/);
  await rejects(() => verifyExternalOpponent(admin, { ...record, contactRole: "+91 98765 43210" }), /role/);
  await rejects(() => verifyExternalOpponent(admin, { ...record, method: "word_of_mouth" }), /./);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM sport_external_opponent WHERE institution_id=$1 AND team_id=$2", [i, visitor])).rows[0].n, 0);
  await verifyExternalOpponent(admin, record);
  await rejects(() => verifyExternalOpponent(admin, record), /already verified/);
  const listed = (await externalOpponents(admin)).find(o => o.id === visitor);
  assert.deepEqual([listed?.institution_name, listed?.contact_role, listed?.method, listed?.verified_by], [record.institution, record.contactRole, "official_letter", "Mira Bose"]);
  assert.deepEqual(await externalOpponents(teacher), []);
  assert.deepEqual(await externalOpponents(otherOffice), []);
  assert.ok((await draftSportPlan(admin, { tournament: cup, home, away: visitor, venue: rooms.ground, official: teacher.account, day: day(3) }))!.length > 0);
  const played = await scheduleFixture(admin, fixture);
  await recordResult(teacher, { fixture: played, home: 3, away: 2 });
  // Results against the opponent stay inside this college: nothing is shared without the other office's invitation.
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM sport_shared_result WHERE fixture_id=$1", [played])).rows[0].n, 0);
  assert.ok(!(await sportsOverview(otherOffice)).fixtures.some(f => f.id === played));
  const { rows: [event] } = await owner.query("SELECT actor_id,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='sport.opponent_verified'", [i, visitor]);
  assert.deepEqual(event, { actor_id: admin.account, subject_id: null });
});

// covers: SP-009, SP-012, SP-022
test("published exams count as academic, venue and official conflicts, and drafts avoid them", async () => {
  const league = await createTournament(admin, { name: `Exam league ${tag}`, sport, level: "intramural", starts_on: day(-10), ends_on: day(30) });
  const t: Record<string, string> = {};
  for (const n of ["Squad", "Rivals", "Third", "Fourth"]) { t[n] = await createTeam(admin, { name: `${n} ${tag}`, sport, external: false }); await enterTeam(admin, { tournament: league, team: t[n] }); }
  await assignCoach(admin, { team: t.Squad, coach: teacher.account });
  await setTrials(teacher, { team: t.Squad, open: true });
  await requestTrial(student, t.Squad);
  await decideTrial(teacher, { team: t.Squad, student: student.account, decision: "selected", reason: "Steady keeper" });
  const [d1, d2, d3] = [day(12), day(13), day(14)];
  const exam = async (d: string, from: string, to: string, room: string, invigilator: string) => {
    const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
      SELECT $1,o.id,o.section_id,'internal',$2,tstzrange($3,$4),$5,$6,'published',$7,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$8 RETURNING id`,
    [i, `Test ${tag}`, ist(d, from), ist(d, to), room, invigilator, admin.account, fixtures.offering]);
    exams.push(row.id);
  };
  await exam(d1, "06:00", "12:00", rooms.hall, hod.account);   // the selected player sits this exam elsewhere
  await exam(d2, "06:00", "12:00", rooms.field, hod.account);  // an exam held in the sports venue
  await exam(d3, "06:00", "08:00", rooms.hall, teacher.account); // the official invigilates
  const base = { tournament: league, venue: rooms.field, official: hod.account, minutes: 60 };
  await rejects(() => scheduleFixture(admin, { ...base, home: t.Squad, away: t.Rivals, start: `${d1}T10:30` }), /1 selected player has an exam/);
  await rejects(() => scheduleFixture(admin, { ...base, home: t.Third, away: t.Fourth, start: `${d2}T09:00` }), /venue is already in use/);
  await rejects(() => scheduleFixture(admin, { ...base, official: teacher.account, home: t.Third, away: t.Fourth, start: `${d3}T06:30` }), /exam duty/);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2", [i, league])).rows[0].n, 0);

  // SP-012: the exam shows as busy, without its details.
  const free = await sportVenueAvailability(student, { venue: rooms.field, day: d2 });
  assert.ok(free!.busy.some(b => b.start.getTime() === ist(d2, "06:00").getTime() && b.end.getTime() === ist(d2, "12:00").getTime()));
  assert.ok(!free!.free.some(f => overlaps(f, ist(d2, "06:00"), ist(d2, "12:00"))));
  assert.deepEqual(Object.keys(free!.busy[0]).sort(), ["end", "start"]);

  // SP-022: the fixture draft skips the squad's exam.
  const fixtureDraft = await draftSportPlan(admin, { tournament: league, home: t.Squad, away: t.Rivals, venue: rooms.field, official: hod.account, day: d1 });
  assert.equal(fixtureDraft?.[0].start.getTime(), ist(d1, "12:00").getTime());

  // SP-022: the training plan is read-only and only for the team's coach or the office.
  const plan = { team: t.Squad, venue: rooms.field, from: d1, days: 3, minutes: 90, sessions: 3 };
  assert.equal(await draftTrainingPlan(student, plan), null);
  assert.equal(await draftTrainingPlan(hod, plan), null, "a teacher who does not coach the team gets nothing");
  assert.equal(await draftTrainingPlan({ ...teacher, institution: fixtures.otherInstitution }, plan), null);
  assert.equal(await draftTrainingPlan(teacher, { ...plan, team: t.Rivals }), null);
  const before = (await owner.query("SELECT count(*)::int AS n FROM team_training WHERE institution_id=$1 AND team_id=$2", [i, t.Squad])).rows[0].n;
  const sessions = await draftTrainingPlan(teacher, plan);
  assert.deepEqual(sessions!.map(s => s.start.getTime()), [ist(d1, "12:00"), ist(d2, "12:00"), ist(d3, "08:00")].map(x => x.getTime()),
    "day one avoids the player's exam, day two the exam in the venue, day three the exam the coach invigilates");
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM team_training WHERE institution_id=$1 AND team_id=$2", [i, t.Squad])).rows[0].n, before);
  assert.equal((await draftTrainingPlan(admin, { ...plan, team: t.Third }))?.length, 3);
});
