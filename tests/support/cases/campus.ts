// Refusal cases for sports, industry partners, alumni and employers.
import { randomUUID } from "node:crypto";
import { fixtures as f } from "../../../scripts/fixtures";
import { at, day, newest, on, type Case, type World } from "../action-cases";

const sport = on("actions/sports.ts#sportsAction"), travel = on("actions/sports-travel.ts#sportsTravelAction"), industry = on("actions/industry.ts#industryAction"), employer = on("actions/employers.ts#employerAction");
const stay = async () => undefined;
const sportOffice = (world: World, fields: Record<string, string>) => world.send("actions/sports.ts#sportsAction", "admin", "admin", fields);
/** Two teams in a cup, a ground, and faculty as the coach of the first. */
const cup = async (world: World) => {
  const { q, id, who } = world;
  for (const [key, name] of [["home", "Refusal Reds"], ["away", "Refusal Blues"]]) {
    await sportOffice(world, { operation: "team", sport: "Football", name });
    await newest("sport_team", key, `name='${name}'`)(world);
  }
  await q("UPDATE sport_team SET coach_id=$2 WHERE id=$1", [id.home, who.faculty.id]);
  await sportOffice(world, { operation: "tournament", name: "Refusal Shield", sport: "Football", level: "intramural", format: "league", starts_on: day(-1), ends_on: day(20) });
  await newest("sport_tournament", "shield", "name='Refusal Shield'")(world);
};

export const campusCases: Case[] = [
  // Sports
  sport("coach", "admin", ({ id, who }) => ({ team: id.away, coach: who.faculty2.id }), { first: cup }),
  sport("venue", "admin", { name: "Refusal Ground", location: "North side", type: "field" }, { makes: true, keep: newest("campus_resource", "ground", "name='Refusal Ground'") }),
  sport("trials", "faculty", ({ id }) => ({ team: id.home, open: "true" }), { also: ["admin"], others: ["faculty2"], keep: stay }),
  sport("trial", "student", ({ id }) => ({ team: id.home }), { keep: stay }),
  sport("decide", "faculty", ({ id, who }) => ({ team: id.home, student: who.student.id, decision: "selected", reason: "Fast" }), { also: ["admin"], others: ["faculty2"], keep: stay }),
  sport("eligibility", "admin", ({ id }) => ({ team: id.home, needs_enrolment: "on" })),
  sport("training", "faculty", ({ id }) => ({ team: id.home, venue: id.ground, start: at(6, "06:30"), minutes: "60" }), { also: ["admin"], others: ["faculty2"] }),
  sport("announce", "faculty", ({ id }) => ({ team: id.home, body: "Practice at six" }), { also: ["admin"], others: ["faculty2"] }),
  sport("enter", "admin", ({ id }) => ({ tournament: id.shield, team: id.home }), { also: ["faculty"], others: ["faculty2"], keep: async world => { await sportOffice(world, { operation: "enter", tournament: world.id.shield, team: world.id.away }); } }),
  sport("sportdate", "admin", ({ id }) => ({ tournament: id.shield, title: "Opening", day: day(2) }), { keep: newest("sport_calendar_date", "sportDate") }),
  sport("dropdate", "admin", ({ id }) => ({ date: id.sportDate })),
  sport("fixture", "admin", ({ id, who }) => ({ tournament: id.shield, home: id.home, away: id.away, venue: id.ground, official: who.hod2.id, start: at(3, "16:00"), minutes: "90" }), { keep: async world => {
    await newest("sport_fixture", "match")(world);
    await world.q("UPDATE sport_fixture SET slot=tstzrange(now()-interval '3 hours',now()-interval '1 hour') WHERE id=$1", [world.id.match]);
  } }),
  sport("result", "hod2", ({ id }) => ({ fixture: id.match, home: "2", away: "1", reason: "" }), { also: ["admin"], others: ["hod", "faculty"], keep: stay }),
  sport("participation", "hod2", ({ id, who }) => ({ fixture: id.match, students: [who.student.id] }), { others: ["hod"], keep: stay }),
  sport("achievement", "student", ({ id }) => ({ fixture: id.match, include: "true" }), { others: ["student2"] }),
  sport("profile", "student", { sport: "Football", position: "Wing", visible: "on", audience: "team" }, { makes: true }),
  sport("invite", "admin", {}, { makes: true, keep: stay }),
  sport("share", "admin", ({ id }) => ({ fixture: id.cupMatch, code: id.shareCode }), { first: async world => {
    const { q, id, who } = world;
    for (const key of ["visitors", "cupMatch", "bigCup"]) id[key] = randomUUID();
    await q("INSERT INTO sport_team (institution_id,id,sport,name,external,created_by) VALUES ($1,$2,'Football','Refusal Guests',true,$3)", [f.institution, id.visitors, who.admin.id]);
    await q("INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by) VALUES ($1,$2,'Refusal Big Cup','Football','intercollege',$3,$4,$5)", [f.institution, id.bigCup, day(-9), day(9), who.admin.id]);
    await q("INSERT INTO sport_fixture (institution_id,id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,created_by,state,home_score,away_score,result_by,result_at) VALUES ($1,$2,$3,$4,$5,$6,$7,tstzrange(now()-interval '30 hours',now()-interval '28 hours'),$8,'completed',2,1,$7,now())",
      [f.institution, id.cupMatch, id.bigCup, id.home, id.visitors, id.ground, who.hod2.id, who.admin.id]);
    const made = await world.send("actions/sports.ts#sportsAction", "rival", "admin", { institution: f.otherInstitution, operation: "invite" });
    world.id.shareCode = /invitation: ([A-Za-z0-9_-]{32})/.exec(String(made.message))?.[1] ?? "";
  }, keep: async ({ q, id }) => { id.sharedResult = (await q<{ id: string }>("SELECT id FROM sport_shared_result WHERE fixture_id=$1", [id.cupMatch]))[0].id; } }),
  // Both colleges may end the sharing, so the other college's form is not a stranger's here.
  sport("revoke", "admin", ({ id }) => ({ id: id.sharedResult }), { makes: true }),
  sport("opponent", "admin", ({ id }) => ({ team: id.outside, opponent_college: "Fictional College", contact_role: "Sports director", method: "official_letter" }), { first: async world => {
    await sportOffice(world, { operation: "team", sport: "Football", name: "Refusal Visitors", external: "on" });
    await newest("sport_team", "outside", "name='Refusal Visitors'")(world);
  } }),
  sport("seed", "admin", ({ id }) => ({ tournament: id.knockout, team: id.home, seed: "3" }), { first: async world => {
    await sportOffice(world, { operation: "tournament", name: "Refusal Knockout", sport: "Football", level: "intramural", format: "knockout", starts_on: day(1), ends_on: day(20) });
    await newest("sport_tournament", "knockout", "name='Refusal Knockout'")(world);
    for (const [team, seed] of [["home", "1"], ["away", "2"]]) await sportOffice(world, { operation: "enter", tournament: world.id.knockout, team: world.id[team], seed });
  } }),
    sport("tiebreak", "admin", ({ id }) => ({ tournament: id.knockout, rule: "penalties" })),
  sport("bracket", "admin", ({ id }) => ({ tournament: id.knockout }), { keep: stay }),
  sport("bracketfixture", "admin", ({ id, who }) => ({ tournament: id.knockout, round: "1", position: "1", venue: id.ground, official: who.hod2.id, start: at(4, "16:00"), minutes: "90" })),
  sport("kit", "faculty", ({ id }) => ({ team: id.home, resource: id.kitBag, start: at(5, "09:00"), end: at(5, "12:00") }), { others: ["faculty2"], first: async world => {
    await world.send("clubverse/booking/actions.ts#resourceAction", "admin", "admin", { operation: "create", name: "Refusal kit bag", kind: "equipment", location: "Store", capacity: "1", instructions: "Ask" });
    await newest("campus_resource", "kitBag", "name='Refusal kit bag'")(world);
  }, keep: newest("sport_kit_reservation", "kitAsk") }),
  sport("kitmove", "admin", ({ id }) => ({ id: id.kitAsk, state: "approved", note: "Take care" })),
  sport("travel", "faculty", ({ id }) => ({ team: id.home, fixture: id.awayMatch, destination: "Fictional City", seats: "12", start: at(9, "08:00"), end: at(9, "18:00") }), { others: ["faculty2"], first: async ({ q, id, who }) => {
    id.awayMatch = randomUUID();
    await q("INSERT INTO sport_fixture (institution_id,id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,tstzrange($8::timestamptz,$8::timestamptz+interval '90 minutes'),$9)",
      [f.institution, id.awayMatch, id.shield, id.away, id.home, id.ground, who.hod2.id, `${at(9, "11:00")}+05:30`, who.admin.id]);
  }, keep: newest("sport_travel_request", "busAsk") }),
  sport("traveldecide", "admin", ({ id }) => ({ id: id.busAsk, state: "declined", note: "No bus that day" }), { also: ["transport"] }),
  travel("decide", "admin", ({ id }) => ({ travel: id.cupTravel, decision: "approved", reason: "Safe plan" }), { first: async world => {
    await world.send("actions/sports-travel.ts#sportsTravelAction", "faculty", "faculty", { operation: "request", entry: `${world.id.team}|${world.id.tournament}`, destination: "Fictional City", purpose: "Cup", departs: at(14), returns: at(19) });
    await newest("sport_travel", "cupTravel")(world);
  } }),
  travel("withdraw", "faculty", ({ id }) => ({ travel: id.cupTravel }), { others: ["faculty2"] }),
  // Employers
  employer("link", "admin", ({ id }) => ({ employer: id.employer, listing: id.placement }), { first: async world => {
    await world.send("actions/employers.ts#employerAction", "admin", "admin", { operation: "create", name: "Refusal Motors", sector: "Cars", contactName: "A. Contact", contactEmail: "hr@example.com", contactPhone: "" });
    await newest("placement_employer", "employer", "name='Refusal Motors'")(world);
    world.id.placement = randomUUID();
    await world.send("opportunities/actions.ts#opportunityAction", "admin", "admin", { operation: "publish", id: world.id.placement, kind: "placement", title: "Junior engineer", sponsor: "Refusal Motors", source: "https://example.com/job", deadline: day(20), eligibility: "Any year", verified: "on" });
  } }),
  employer("update", "admin", ({ id }) => ({ employer: id.employer, sector: "Buses", contactName: "A. Contact", contactEmail: "hr@example.com", contactPhone: "" })),
  employer("archive", "admin", ({ id }) => ({ employer: id.employer })),
  { ...on("actions/careers.ts#careersAction")("outcome", "admin", ({ id, who }) => ({ listing: id.placement, student: who.student.id, outcome: "shortlisted", note: "Meet us" })), first: async ({ q, id, who }) => {
    await q("INSERT INTO opportunity_application (institution_id,listing_id,student_id,state,statement,submitted_at) VALUES ($1,$2,$3,'submitted','Hello',now())", [f.institution, id.placement, who.student.id]);
  } },
  // Challenges from partners
  industry("challenge-create", "admin", ({ id }) => ({ partner: id.partner, title: "Quiet fan", brief: "Make it quiet", department: "", deadline: day(30), teamLimit: "3" }), { first: async world => {
    await world.send("actions/industry.ts#industryAction", "admin", "admin", { operation: "partner-add", name: "Refusal Fans", note: "" });
    await newest("industry_partner", "partner", "name='Refusal Fans'")(world);
  }, keep: newest("industry_challenge", "challenge") }),
  industry("challenge-publish", "admin", ({ id }) => ({ challenge: id.challenge }), { keep: stay }),
  industry("proposal-start", "student", ({ id }) => ({ challenge: id.challenge, title: "Slow blades" }), { keep: newest("challenge_proposal", "proposal") }),
  industry("proposal-join", "student2", ({ id }) => ({ code: id.joinCode }), { first: async ({ q, id }) => { id.joinCode = (await q<{ join_code: string }>("SELECT join_code FROM challenge_proposal WHERE id=$1", [id.proposal]))[0].join_code; }, keep: stay }),
  industry("proposal-leave", "student2", ({ id }) => ({ proposal: id.proposal }), { others: ["student3"], keep: stay }),
  industry("proposal-save", "student", ({ id }) => ({ proposal: id.proposal, title: "Slow blades", summary: "Bigger blades turn slowly" }), { others: ["student3"] }),
  industry("proposal-submit", "student", ({ id }) => ({ proposal: id.proposal, title: "Slow blades", summary: "Bigger blades turn slowly" }), { others: ["student3"], keep: stay }),
  industry("proposal-withdraw", "student", ({ id }) => ({ proposal: id.proposal }), { others: ["student3"] }),
  industry("challenge-close", "admin", ({ id }) => ({ challenge: id.challenge }), { keep: stay }),
  industry("proposal-decide", "admin", ({ id }) => ({ proposal: id.proposal, decision: "shortlisted", note: "Good idea" }), { keep: async ({ q, id }) => { await q("UPDATE challenge_proposal SET state='selected' WHERE id=$1", [id.proposal]); } }),
  // Working with a partner
  industry("collab-propose", "admin", ({ id }) => ({ partner: id.partner, title: "Joint project", scope: "Fans", kinds: ["project_summary"], endsOn: day(90) }), { keep: newest("industry_collaboration", "collab") }),
  industry("collab-decide", "principal", ({ id }) => ({ collaboration: id.collab, decision: "approved", note: "Fine" }), { keep: stay }),
  industry("participant-invite", "admin", ({ id }) => ({ collaboration: id.collab, email: "student@nexus.example.invalid" }), { keep: stay }),
  industry("participant-respond", "student", ({ id }) => ({ collaboration: id.collab, consent: "yes" }), { others: ["student2"], keep: stay }),
  industry("share", "admin", ({ id }) => ({ collaboration: id.collab, kind: "project_summary", student: "", proposal: "", summary: "What we built" })),
  industry("participant-withdraw", "student", ({ id }) => ({ collaboration: id.collab }), { others: ["student2"] }),
  industry("collab-close", "admin", ({ id }) => ({ collaboration: id.collab })),
  // Alumni
  industry("alumni-add", "admin", { name: "Old Student", batch: "2015", areas: "Power", email: "old@example.com", consentContact: "on", consentShareEmail: "on", consentOn: day(-3) }, { makes: true, keep: newest("alumni_record", "alumni") }),
  industry("offer-create", "admin", ({ id }) => ({ alumni: id.alumni, kind: "mentoring", title: "Career talk", summary: "One hour", capacity: "3" }), { keep: newest("alumni_offer", "offer") }),
  industry("offer-approve", "admin", ({ id }) => ({ offer: id.offer }), { keep: stay }),
  industry("alumni-request", "student", ({ id }) => ({ offer: id.offer, note: "I would like advice" }), { keep: stay }),
  industry("request-decide", "admin", ({ id, who }) => ({ offer: id.offer, student: who.student.id, decision: "approved", note: "Enjoy" })),
  industry("alumni-request-withdraw", "student", ({ id }) => ({ offer: id.offer }), { others: ["student2"] }),
  industry("offer-close", "admin", ({ id }) => ({ offer: id.offer })),
  industry("alumni-withdraw-consent", "admin", ({ id }) => ({ alumni: id.alumni })),
];
