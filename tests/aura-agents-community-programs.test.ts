// covers: AGCM-009, AGCM-010, AGCM-011, AGCM-012, AGCM-013, AGCM-014, AGCM-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { roundRobin, teamSize, blockMinutes, parseDays, milestones } from "../lib/aura/agents/community-programs";
import type { AgentPreview } from "../lib/aura/agents/types";
import { trackListing } from "../lib/careers";
import { linkClubDepartment } from "../lib/club-departments";
import { postClubNotice } from "../lib/club-notices";
import { addClubTask, completeClubTask, type ClubTask } from "../lib/club-tasks";
import { clubView } from "../lib/club-views";
import { changeClub } from "../lib/clubverse";
import { db } from "../lib/db";
import { changeOpportunity } from "../lib/opportunities";
import type { Scope } from "../lib/scope";
import { assignCoach, createTeam, createTournament, enterTeam } from "../lib/sports";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, cancel, confirm, owner, run } from "./aura-agents-support";

// Fictional records only. Every run this file creates is removed afterwards so the hourly agent budget is not used up.
const tag = randomUUID().slice(0, 8);
const i = fixtures.institution;
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" });
const runs: string[] = [];
const prepared = async (...args: Parameters<typeof run>) => { const result = await run(...args); runs.push(result.id); return result; };
const other = (scope: Scope): Scope => ({ ...scope, institution: fixtures.otherInstitution });
/** Everything the preview shows apart from links (which carry the workspace query). */
const shown = (preview: AgentPreview) => JSON.stringify(preview, (key, value) => (key === "href" ? undefined : value));
const plain = (preview: AgentPreview) => assert.doesNotMatch(shown(preview), /AG[A-Z]{2}-\d|[0-9a-f]{8}-[0-9a-f]{4}-|_id\b|\b[a-z]+_[a-z]+\b|aura\./);
const section = (preview: AgentPreview, heading: string | RegExp) => {
  const found = preview.sections.find(s => (typeof heading === "string" ? s.heading === heading : heading.test(s.heading)));
  assert.ok(found, `missing section ${heading}`);
  return found;
};

// The acting personas are fictional people created for this run, so the shared demo personas' hourly agent budget does
// not decide the outcome. Seeded personas are used only for refusals, which never reach the budget.
let student: Scope, neel: Scope, faculty: Scope, rohan: Scope, admin: Scope, hod: Scope;
const people = { student: `Kiran ${tag}`, faculty: `Tara ${tag}`, admin: `Office ${tag}` };
const created: string[] = [];
async function person(name: string, role: Scope["role"]): Promise<Scope> {
  const id = randomUUID();
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,false)`, [id, name, `aura-community-${id}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3)", [i, id, role]);
  created.push(id);
  return { institution: i, account: id, role };
}
const listings: string[] = [];
const sports = { sport: `Football ${tag}`, tournament: "", teams: [] as string[], venue: randomUUID() };
const club = { a: "", b: "", c: "" };

before(async () => {
  assertLocal();
  [neel, rohan, hod] = await Promise.all([actor("outsider", "student"), actor("replacement", "faculty"), actor("hod")]);
  student = await person(people.student, "student");
  faculty = await person(people.faculty, "faculty");
  admin = await person(people.admin, "admin");
});
after(async () => {
  await owner.query("DELETE FROM aura_agent_tool_call WHERE institution_id=$1 AND run_id=ANY($2)", [i, runs]);
  await owner.query("DELETE FROM aura_agent_approval WHERE institution_id=$1 AND run_id=ANY($2)", [i, runs]);
  await owner.query("DELETE FROM aura_agent_run WHERE institution_id=$1 AND id=ANY($2)", [i, runs]);
  for (const id of listings) await changeOpportunity(admin, { operation: "withdraw", id, reason: "Fictional test listing" }).catch(() => undefined);
  const teams = (await owner.query("SELECT id FROM sport_team WHERE institution_id=$1 AND sport=$2", [i, sports.sport])).rows.map(r => r.id);
  await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND (home_team_id=ANY($2) OR away_team_id=ANY($2))", [i, teams]);
  for (const table of ["team_training", "team_player", "tournament_entry"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND team_id=ANY($2)`, [i, teams]);
  await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id=ANY($2)", [i, teams]);
  await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND sport=$2", [i, sports.sport]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, sports.venue]);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=ANY($2) AND ended_at IS NULL", [i, created]);
  await Promise.all([owner.end(), db.end()]);
});

// ---------------------------------------------------------------------------------------------------------------------
test("AGCM-009 lists open competitions and hackathons with a checklist of what the team still lacks", async () => {
  const publish = async (kind: string, title: string, eligibility: string, deadline: string, department?: string) => {
    const id = randomUUID();
    await changeOpportunity(admin, { operation: "publish", id, kind, title, sponsor: "Example Society", eligibility, source: "https://example.org/contest",
      deadline, verified: "on", ...(department ? { department } : {}) });
    listings.push(id);
    return id;
  };
  const contest = await publish("competition", `Rover contest ${tag}`, "Teams of 2 to 4 students. Submit an abstract and a resume for each member.", "2099-12-01");
  await publish("hackathon", `Night hack ${tag}`, "Individual entry. Bring your college ID.", "2099-11-01", fixtures.otherDepartment);
  await trackListing(student, contest);

  const answer = await prepared(student, "aura.community.competition-checklist", { search: tag, team: "1", ready: "resume" });
  assert.equal(answer.state, "answered");
  assert.equal(answer.mode, "deterministic");
  assert.deepEqual(answer.tools, ["read_open_competitions", "read_open_hackathons", "read_my_applications", "check_entry_requirements"]);
  const p = answer.preview;
  assert.match(p.summary, /^2 open listings, nearest deadline 1 Nov 2099; 2 still have something missing\.$/);
  assert.deepEqual(p.sections.map(s => s.heading), [`Night hack ${tag} · Example Society (hackathon)`, `Rover contest ${tag} · Example Society (competition)`]);
  const [hack, rover] = p.sections;
  const detail = (s: typeof hack, title: string) => s.items.find(item => item.title === title)?.detail;
  assert.equal(detail(hack, "Team size"), "Needs individual entry; your team of 1 fits.");
  assert.equal(detail(hack, "Documents"), "Still needed: College ID card.");
  assert.match(detail(hack, "Who can enter")!, /Requires a current .* course/);
  assert.equal(detail(hack, "Your entry"), "Not saved yet. Save it in Careers to track your entry.");
  assert.equal(detail(rover, "Team size"), "Needs 2 to 4 people; your team has 1, so add 1 member.");
  assert.equal(detail(rover, "Documents"), "Still needed: Abstract or proposal. Ready: Resume or CV.");
  assert.equal(detail(rover, "Your entry"), "Saved, but no statement written yet.");
  assert.equal(detail(rover, "What is still missing"), "1 more member; abstract or proposal; an entry statement");
  assert.ok(rover.items.every(item => !item.href || item.href.startsWith("/careers?")));
  assert.deepEqual(p.sources, ["Verified opportunity listings", "Your saved applications", "Your current enrolment"]);
  plain(p);

  const office = await prepared(admin, "aura.community.competition-checklist", { kind: "competition", search: tag });
  assert.deepEqual(office.tools, ["read_open_competitions"], "the office sees listings without anyone's personal entries");
  assert.equal(office.preview.sections.length, 1);
  assert.equal(office.preview.sections[0].items.find(item => item.title === "Team size")?.detail, "Needs 2 to 4 people.");

  await assert.rejects(run(faculty, "aura.community.competition-checklist", {}), /unavailable/);
  await assert.rejects(run(other(student), "aura.community.competition-checklist", {}), /unavailable/);
  await assert.rejects(run(student, "aura.community.competition-checklist", { search: tag, role: "admin" }), /Unrecognized/);
  assert.deepEqual(teamSize("Up to 5 members per team"), { min: 1, max: 5 });
  assert.deepEqual(teamSize("Teams of 3"), { min: 3, max: 3 });
  assert.equal(teamSize("Open to all"), null);
});

// ---------------------------------------------------------------------------------------------------------------------
test("AGCM-010 prepares circle-method fixtures and shows standings from recorded results for organisers only", async () => {
  for (const teams of [["A", "B", "C", "D"], ["A", "B", "C", "D", "E"]]) {
    const rounds = roundRobin(teams);
    const pairs = rounds.flat().map(m => [m.home, m.away].sort().join("-"));
    assert.equal(new Set(pairs).size, (teams.length * (teams.length - 1)) / 2, "every pair meets exactly once");
    assert.equal(pairs.length, new Set(pairs).size);
    for (const round of rounds) assert.equal(new Set(round.flatMap(m => [m.home, m.away])).size, round.length * 2, "nobody plays twice in a round");
    assert.equal(rounds.length, teams.length % 2 ? teams.length : teams.length - 1);
  }
  assert.equal(roundRobin(["A", "B", "C", "D"], 2).flat().length, 12);

  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [i, sports.venue, `Ground ${tag}`]);
  sports.tournament = await createTournament(admin, { name: `League ${tag}`, sport: sports.sport, level: "intramural", starts_on: "2098-01-01", ends_on: "2098-12-31" });
  for (const name of ["Alpha", "Bravo", "Charlie"]) {
    const id = await createTeam(admin, { sport: sports.sport, name: `${name} ${tag}`, external: false });
    await enterTeam(admin, { tournament: sports.tournament, team: id });
    sports.teams.push(id);
  }
  await owner.query(`INSERT INTO sport_fixture (institution_id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,state,home_score,away_score,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,tstzrange('2098-03-01 10:00+05:30','2098-03-01 11:30+05:30'),'completed',2,1,$6)`,
  [i, sports.tournament, sports.teams[0], sports.teams[1], sports.venue, admin.account]);

  const answer = await prepared(admin, "aura.community.tournament-fixtures", { tournament: sports.tournament, start: "2098-04-06", gap: "7" });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_sports_records"]);
  const p = answer.preview;
  assert.equal(p.summary, `3 teams in League ${tag}: 3 rounds and 3 matches, with one team resting each round.`);
  assert.deepEqual(p.sections.map(s => s.heading), ["Round 1 · 6 Apr 2098", "Round 2 · 13 Apr 2098", "Round 3 · 20 Apr 2098", "Standings from recorded results"]);
  const played = p.sections.flatMap(s => s.items).find(item => item.title.includes(`Alpha ${tag}`) && item.title.includes(`Bravo ${tag}`));
  assert.equal(played?.detail, `played: Alpha ${tag} 2–1 Bravo ${tag}`);
  assert.equal(p.sections.slice(0, 3).flatMap(s => s.items).filter(item => item.title.endsWith("rests")).length, 3);
  assert.deepEqual(section(p, "Standings from recorded results").items.map(item => item.title),
    [`1. Alpha ${tag} · 3 points`, `2. Charlie ${tag} · 0 points`, `3. Bravo ${tag} · 0 points`]);
  assert.equal(section(p, "Standings from recorded results").items[2].detail, "Played 1: won 0, drawn 0, lost 1 · scored 1, conceded 2");
  plain(p);

  await assignCoach(admin, { team: sports.teams[0], coach: faculty.account });
  const typed = await prepared(faculty, "aura.community.tournament-fixtures", { teams: "Reds\nBlues\nGreens\nWhites", legs: "2" });
  assert.equal(typed.preview.summary, "4 teams in the typed teams: 6 rounds and 12 matches.");
  assert.deepEqual(typed.preview.sources, ["Teams you typed"]);
  assert.equal(typed.preview.sections.length, 6);
  assert.equal(typed.preview.sections[5].heading, "Rounds 6 to 6");

  await assert.rejects(run(student, "aura.community.tournament-fixtures", { teams: "A\nB" }), /unavailable/);
  await assert.rejects(run(rohan, "aura.community.tournament-fixtures", { teams: "A\nB" }), /sports office or a team coach/);
  await assert.rejects(run(hod, "aura.community.tournament-fixtures", { teams: "A\nB" }), /sports office or a team coach/);
  await assert.rejects(run(other(admin), "aura.community.tournament-fixtures", { teams: "A\nB" }), /unavailable/);
  await assert.rejects(run(admin, "aura.community.tournament-fixtures", { teams: "A\nB", tournament: sports.tournament }), /not both/);
  await assert.rejects(run(admin, "aura.community.tournament-fixtures", { teams: "A\nB", official: "x" }), /Unrecognized/);
});

// ---------------------------------------------------------------------------------------------------------------------
test("AGCM-011 plans a coach-reviewed training week with blocks, light days and calendar clashes", async () => {
  assert.deepEqual(blockMinutes(90, "intermediate"), { warmup: 15, skill: 35, conditioning: 25, cooldown: 15 });
  assert.deepEqual(blockMinutes(90, "light"), { warmup: 20, skill: 40, conditioning: 10, cooldown: 20 });
  assert.deepEqual(parseDays("Fri, mon wednesday"), [1, 3, 5]);
  assert.throws(() => parseDays("Mon Tue Wed Thu Fri Sat Sun"), /rest day/);
  const team = sports.teams[0]; // coached by the faculty persona since the previous test
  await owner.query("INSERT INTO team_training (institution_id,team_id,venue_id,slot,created_by) VALUES ($1,$2,$3,tstzrange('2098-06-04 17:00+05:30','2098-06-04 18:00+05:30'),$4)",
    [i, team, sports.venue, faculty.account]);
  await owner.query(`INSERT INTO sport_fixture (institution_id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,tstzrange('2098-06-07 10:00+05:30','2098-06-07 11:30+05:30'),$6)`, [i, sports.tournament, team, sports.teams[2], sports.venue, admin.account]);

  const answer = await prepared(faculty, "aura.community.training-plan", { team, level: "intermediate", days: "Mon, Tue, Wed, Fri", time: "16:30", minutes: "90", week: "2098-06-04" });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_sports_records"]);
  const p = answer.preview;
  assert.equal(p.summary, `For coach review: 4 sessions for Alpha ${tag} in the week of 2 Jun 2098, 360 minutes in all, 1 clash to check.`);
  const sessions = section(p, "Sessions for coach review").items;
  assert.deepEqual(sessions.map(s => s.title.split(" · ")[0]), ["Monday 2 Jun 2098", "Tuesday 3 Jun 2098", "Wednesday 4 Jun 2098", "Friday 6 Jun 2098"]);
  assert.match(sessions[0].detail, /^Warm-up 15 min: .* · Skill 35 min: Passing triangles and first touch · Conditioning 25 min: Shuttle runs · Cool-down 15 min/);
  assert.match(sessions[1].detail, /Warm-up 20 min.*Conditioning 10 min: Easy activation.*follows a training day, so kept light/);
  assert.match(sessions[2].detail, /overlaps a session already booked at Ground/);
  assert.equal(sessions[2].tone, "attention");
  assert.match(sessions[3].detail, /day before a match, so kept light/);
  assert.equal(section(p, "Already on the team calendar").items.length, 2);
  plain(p);

  await assert.rejects(run(rohan, "aura.community.training-plan", { team, days: "Mon", time: "16:30", week: "2098-06-04" }), /team's coach/);
  await assert.rejects(run(student, "aura.community.training-plan", { team, days: "Mon", time: "16:30", week: "2098-06-04" }), /unavailable/);
  await assert.rejects(run(other(faculty), "aura.community.training-plan", { team, days: "Mon", time: "16:30", week: "2098-06-04" }), /unavailable/);
  await assert.rejects(run(faculty, "aura.community.training-plan", { team, days: "Mon", time: "16:30", week: "2098-06-04", venue: "x" }), /Unrecognized/);
  await assert.rejects(run(faculty, "aura.community.training-plan", { team, days: "Someday", time: "16:30", week: "2098-06-04" }), /weekday names/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Club fixtures for AGCM-012 to AGCM-015: club A (a fictional faculty lead, a fictional student officer, Neel a plain member), club B and club C.
async function recognise(founder: Scope, name: string, purpose: string, category: string) {
  const id = await changeClub(founder, { operation: "draft", name, purpose, rules: "Meet every Friday. Respect the lab rules.", category, joining: "open", audience: "campus" });
  for (const [revision, next] of [[0, "submitted"], [1, "under_review"], [2, "approved"]] as const)
    await changeClub(next === "submitted" ? founder : admin, { operation: "proposal", id, revision, next });
  return id;
}

test("AGCM-012 groups club tasks into milestones: overdue, at risk, done, with next due dates", async () => {
  const words = `quasar${tag.replace(/-/g, "")} nebula${tag.replace(/-/g, "")}`;
  club.a = await recognise(faculty, `Rover lab ${tag}`, `Builds ${words} rovers.`, "technical");
  club.b = await recognise(rohan, `Drone works ${tag}`, `Flies ${words} drones.`, "technical");
  club.c = await recognise(rohan, `Poetry circle ${tag}`, "Reads verse aloud.", "creative");
  for (const id of [club.a, club.b]) await linkClubDepartment(admin, { club: id, department: fixtures.department });
  await changeClub(student, { operation: "join", club: club.a });
  await changeClub(neel, { operation: "join", club: club.a });
  await changeClub(faculty, { operation: "grant", club: club.a, person: student.account, kind: "officer" });
  const task = (decided: number, decision: string, due: number) => addClubTask(faculty, { club: club.a, decided: day(decided), decision, owner: student.account, due: day(due) });
  const wired = await task(-10, "Wire the motor driver", -8);
  await task(-10, "Order spare batteries", -1);
  await task(-3, "Print the chassis", 2);
  await task(-3, "Write the poster for open day", 20);
  const plan = await task(-20, "Agree the rover design", -15);
  for (const id of [wired, plan]) await completeClubTask(student, { club: club.a, task: id });

  const g = milestones([
    { decided_on: "2026-01-01", done: true, overdue: false, due_on: "2026-01-02" },
    { decided_on: "2026-01-05", done: false, overdue: true, due_on: "2026-01-06" },
  ] as ClubTask[], "2026-01-10", 7);
  assert.deepEqual(g.map(m => m.status), ["overdue", "done"]);

  const answer = await prepared(student, "aura.community.club-milestones", { club: club.a, within: "7" });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_officer_clubs", "read_club_tasks"]);
  const p = answer.preview;
  assert.equal(p.summary, `Rover lab ${tag}: 3 milestones, 1 done, 1 overdue and 1 at risk; 3 open tasks.`);
  const ms = section(p, "Milestones").items;
  assert.deepEqual(ms.map(m => m.title.split(" · ")[1]), ["overdue", "at risk", "done"]);
  assert.match(ms[0].detail, new RegExp(`^1 of 2 tasks done · 1 overdue · next: Order spare batteries \\(${people.student}, due `));
  assert.match(ms[1].detail, /^0 of 2 tasks done · 1 due soon · next: Print the chassis/);
  assert.deepEqual(section(p, "Overdue tasks").items.map(t => t.title), ["Order spare batteries"]);
  assert.match(section(p, "Overdue tasks").items[0].detail, /\(1 day late\)$/);
  assert.deepEqual(section(p, "Due in the next 7 days").items.map(t => t.title), ["Print the chassis"]);
  assert.deepEqual(section(p, "Open tasks by owner").items.map(t => [t.title, t.detail.split(",")[0]]), [[people.student, "3 open tasks"]]);
  assert.ok(ms.every(m => m.href?.startsWith(`/clubverse/${club.a}?`)));
  plain(p);
  const filtered = await prepared(student, "aura.community.club-milestones", { club: club.a, keyword: "poster" });
  assert.equal(filtered.preview.summary, `Rover lab ${tag}: 1 milestone, 0 done, 0 overdue and 0 at risk; 1 open task.`);

  await assert.rejects(run(neel, "aura.community.club-milestones", { club: club.a }), /lead or officer/);
  await assert.rejects(run(rohan, "aura.community.club-milestones", { club: club.a }), /lead or officer/);
  await assert.rejects(run(hod, "aura.community.club-milestones", { club: club.a }), /unavailable/);
  await assert.rejects(run(other(student), "aura.community.club-milestones", { club: club.a }), /unavailable/);
  await assert.rejects(run(student, "aura.community.club-milestones", { club: club.a, officer: true }), /Unrecognized/);
});

// ---------------------------------------------------------------------------------------------------------------------
test("AGCM-013 prepares an unverified evidence summary for staff from events, attendance, feedback and tasks", async () => {
  const event = async (title: string, offset: number, state: string) => (await owner.query<{ id: string }>(
    `INSERT INTO club_event (institution_id,club_id,author_id,title,location,requirements,starts_at,ends_at,capacity,audience,state,published_at)
     VALUES ($1,$2,$3,$4,'Lab 2','Fictional.',now()+make_interval(days=>$5),now()+make_interval(days=>$5,hours=>2),40,'eligible',$6,now()) RETURNING id`,
    [i, club.a, faculty.account, title, offset, state])).rows[0].id;
  const held = await event("Rover demo day", -5, "completed");
  await event("Soldering basics", -3, "cancelled");
  await event("Old workshop", -60, "completed");
  await owner.query("INSERT INTO club_registration (institution_id,event_id,account_id,verified_at,verified_by,evidence) VALUES ($1,$2,$3,now(),$4,'Signed in at the door'),($1,$2,$5,NULL,NULL,NULL)",
    [i, held, student.account, faculty.account, neel.account]);
  await owner.query("INSERT INTO club_event_feedback (institution_id,event_id,account_id,rating) VALUES ($1,$2,$3,4),($1,$2,$4,5)", [i, held, student.account, neel.account]);

  const answer = await prepared(student, "aura.community.club-evidence", { club: club.a, from: day(-30), to: day(0) });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_club", "read_club_tasks", "read_event_feedback"]);
  const p = answer.preview;
  assert.equal(p.summary, `Rover lab ${tag}: 1 event held with 2 registrations and 1 verified attendance, 2 tasks finished. Not verified: for staff review.`);
  assert.deepEqual(section(p, "Events held in the period").items.map(e => e.title), ["Rover demo day"]);
  assert.match(section(p, "Events held in the period").items[0].detail, /Lab 2 · 2 registered, 1 attendance verified by an officer · feedback 4.5 of 5 from 2 responses$/);
  assert.deepEqual(section(p, "Tasks finished in the last 30 days").items.map(t => t.title).sort(), ["Agree the rover design", "Wire the motor driver"]);
  assert.equal(section(p, "Verification").items[0].title, "Waiting for staff verification");
  assert.match(p.draft!.body, /NOT VERIFIED/);
  assert.match(p.draft!.body, /Events cancelled in the period: 1/);
  assert.match(p.draft!.body, /Active members: 3/);
  assert.doesNotMatch(p.draft!.body, /Old workshop/);
  plain(p);

  await assert.rejects(run(neel, "aura.community.club-evidence", { club: club.a, from: day(-30), to: day(0) }), /lead or officer/);
  await assert.rejects(run(admin, "aura.community.club-evidence", { club: club.a, from: day(-30), to: day(0) }), /unavailable/);
  await assert.rejects(run(other(faculty), "aura.community.club-evidence", { club: club.a, from: day(-30), to: day(0) }), /unavailable/);
  await assert.rejects(run(student, "aura.community.club-evidence", { club: club.a, from: day(0), to: day(-30) }), /on or after/);
  await assert.rejects(run(student, "aura.community.club-evidence", { club: club.a, from: day(-30), to: day(0), verified: true }), /Unrecognized/);
});

// ---------------------------------------------------------------------------------------------------------------------
test("AGCM-014 prepares handover notes for the incoming lead without moving any role", async () => {
  await owner.query(`INSERT INTO club_event (institution_id,club_id,author_id,title,location,requirements,starts_at,ends_at,capacity,audience,state)
    VALUES ($1,$2,$3,'Open day stall','Main hall','Fictional.',now()+interval '20 days',now()+interval '20 days 3 hours',60,'eligible','approved')`, [i, club.a, faculty.account]);
  await postClubNotice(faculty, { club: club.a, title: "Lab closed on Monday", body: "Fictional notice.", audience: "members", expires: day(30) });
  await changeClub(faculty, { operation: "handover", club: club.a, person: student.account, note: "Kiran takes over after the open day." });

  const answer = await prepared(faculty, "aura.community.leadership-handover", { club: club.a, incoming: people.student, notes: "Keys are with the lab assistant." });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_club", "read_club_tasks", "read_club_notices"]);
  const p = answer.preview;
  assert.equal(p.summary, `Handover notes for Rover lab ${tag}: 1 other role, 3 open tasks, 1 upcoming event and 1 current notice.`);
  assert.deepEqual(section(p, "Roles held now").items.map(r => [r.title, r.detail]), [[people.student, "officer"]]);
  assert.deepEqual(section(p, "Upcoming events").items.map(e => e.title), ["Open day stall"]);
  assert.match(section(p, "Upcoming events").items[0].detail, / · approved$/);
  assert.deepEqual(section(p, "Handover requests").items.map(h => h.title), [`Waiting for office approval: ${people.student}`]);
  const body = p.draft!.body;
  assert.match(body, new RegExp(`^Handover notes for Rover lab ${tag}, for ${people.student}`));
  assert.match(body, /Membership: 3 active, 0 waiting for a decision; anyone eligible can join; open to students and faculty\./);
  assert.match(body, new RegExp(`• Order spare batteries: ${people.student}, due .* \\(overdue\\)`));
  assert.match(body, /• Lab closed on Monday: shown until .* to members/);
  assert.match(body, /Keys are with the lab assistant\.$/);
  plain(p);
  assert.ok((await clubView(faculty, club.a))?.lead, "the outgoing lead still leads; nothing moved");

  await assert.rejects(run(student, "aura.community.leadership-handover", { club: club.a }), /current lead/);
  await assert.rejects(run(neel, "aura.community.leadership-handover", { club: club.a }), /current lead/);
  await assert.rejects(run(admin, "aura.community.leadership-handover", { club: club.a }), /unavailable/);
  await assert.rejects(run(other(faculty), "aura.community.leadership-handover", { club: club.a }), /unavailable/);
  await assert.rejects(run(faculty, "aura.community.leadership-handover", { club: club.a, grant: "lead" }), /Unrecognized/);
});

// ---------------------------------------------------------------------------------------------------------------------
test("AGCM-015 proposes a shared event with the closest club and saves one private draft only after confirmation", async () => {
  const when = day(40);
  await owner.query(`INSERT INTO club_event (institution_id,club_id,author_id,title,location,requirements,starts_at,ends_at,capacity,audience,state,published_at)
    VALUES ($1,$2,$3,'Drone race','Field','Fictional.',($4::date+time '15:00') AT TIME ZONE 'Asia/Kolkata',($4::date+time '17:00') AT TIME ZONE 'Asia/Kolkata',50,'eligible','registration_open',now())`,
  [i, club.b, rohan.account, when]);
  const title = `Rover and drone expo ${tag}`;
  const input = { club: club.a, title, location: "Main hall", starts: `${when}T10:00`, ends: `${when}T13:00`, capacity: "120" };
  const drafts = async (name: string) => Number((await owner.query("SELECT count(*) FROM club_event WHERE institution_id=$1 AND club_id=$2 AND title=$3", [i, club.a, name])).rows[0].count);

  const answer = await prepared(student, "aura.community.cross-club-collaboration", input);
  assert.equal(answer.state, "awaiting_approval");
  assert.equal(answer.action, "save_shared_event_draft");
  assert.deepEqual(answer.tools, ["read_club", "read_recognised_clubs", "read_recognised_clubs", "read_upcoming_events", "read_club_departments"]);
  const p = answer.preview;
  assert.match(p.summary, new RegExp(`^Proposed shared event with Drone works ${tag} on .*same category \\(Technical and engineering\\); both linked to Electronics and Communication Engineering; shared interests: quasar`));
  const overlap = section(p, "Clubs that overlap with yours").items;
  assert.equal(overlap[0].title, `Drone works ${tag} · proposed partner`);
  assert.match(overlap[0].detail, /1 published event of theirs within 7 days$/);
  assert.ok(!overlap.some(c => c.title.startsWith(`Poetry circle ${tag}`)), "an unrelated club is not proposed");
  const nearby = section(p, "Published events within 7 days").items.find(e => e.title === "Drone race");
  assert.equal(nearby?.tone, "attention", "an event on the same day is flagged");
  assert.match(p.draft!.body, /Status: draft proposal\. Not yet agreed/);
  assert.match(p.draft!.body, /Published events on the same day to check: Drone race/);
  // Other test files' clubs (some named with a random id) can appear in the overlap list; check this run's own text.
  plain({ ...p, sections: p.sections.map(s => ({ ...s, items: s.items.filter(item => item.title.includes(tag) || item.detail.includes(tag)) })) });
  assert.equal(await drafts(title), 0, "nothing is saved before confirmation");

  const ref = await confirm(student, answer.id);
  assert.ok(ref);
  assert.equal(await drafts(title), 1);
  const saved = (await clubView(faculty, club.a))!.events.find(e => e.id === ref);
  assert.equal(saved?.state, "draft");
  assert.equal(saved?.capacity, 120);
  assert.match(saved!.requirements, new RegExp(`Proposed shared event: Rover lab ${tag} with Drone works ${tag}`));
  assert.equal(await confirm(student, answer.id), ref, "a replayed confirmation returns the same draft");
  assert.equal(await drafts(title), 1);

  const chosen = await prepared(student, "aura.community.cross-club-collaboration", { ...input, title: `${title} B`, partner: club.c });
  assert.match(chosen.preview.summary, new RegExp(`^Proposed shared event with Poetry circle ${tag}`));
  await cancel(student, chosen.id);
  assert.equal(await drafts(`${title} B`), 0, "a cancelled preview saves nothing");

  await assert.rejects(run(neel, "aura.community.cross-club-collaboration", input), /lead or officer/);
  await assert.rejects(run(admin, "aura.community.cross-club-collaboration", input), /unavailable/);
  await assert.rejects(run(other(student), "aura.community.cross-club-collaboration", input), /unavailable/);
  await assert.rejects(run(student, "aura.community.cross-club-collaboration", { ...input, partner: randomUUID() }), /recognised club/);
  await assert.rejects(run(student, "aura.community.cross-club-collaboration", { ...input, starts: "2020-01-01T10:00", ends: "2020-01-01T12:00" }), /future start/);
  await assert.rejects(run(student, "aura.community.cross-club-collaboration", { ...input, publish: true }), /Unrecognized/);
});
