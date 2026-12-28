// Refusal cases for clubs, their events, money, elections, projects and records. They go on with the club of the main table.
import { randomUUID } from "node:crypto";
import { fixtures as f } from "../../../scripts/fixtures";
import { at, day, newest, on, people, type Case, type World } from "../action-cases";

const club = on("actions/clubverse.ts#clubAction"), event = on("actions/club-events.ts#clubEventAction"), money = on("actions/club-finance.ts#clubFinanceAction"),
  rules = on("actions/club-governance.ts#clubGovernanceAction"), project = on("actions/club-projects.ts#clubProjectAction"), records = on("actions/club-records.ts#clubRecordAction"),
  office = on("actions/club-records.ts#affiliateOfficeAction"), department = on("actions/department-oversight.ts#departmentClubAction"), hours = on("actions/volunteering.ts#volunteeringAction"),
  room = on("clubverse/booking/actions.ts#resourceAction");
const stay = async () => undefined;
const set = (text: string, ...keys: string[]) => ({ q, id }: World) => q(text, keys.map(k => id[k]));
/** The local time some hours from now. */
const soon = (hours: number) => new Date(Date.now() + 5.5 * 3600_000 + hours * 3600_000).toISOString().slice(0, 16);

export const clubCases: Case[] = [
  // The club: student leads it, student2 is a member, student3 is not.
  club("revise", "student", ({ id }) => ({ id: id.draftClub, revision: "0", name: "Refusal Chess", purpose: "Play chess weekly", rules: "Be kind", category: "technical", joining: "open", audience: "campus" }),
    { others: ["student2"], first: async ({ q, id, who }) => { id.draftClub = randomUUID(); await q("INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience) VALUES ($1,$2,$3,'technical','Refusal Chess','Play','Kind','open','campus')", [f.institution, id.draftClub, who.student.id]); } }),
  club("join", "student2", ({ id }) => ({ club: id.club }), { also: ["faculty"], keep: stay }),
  club("membership", "student", ({ id, who }) => ({ club: id.club, person: who.student2.id, next: "ended" }), { others: ["student3"] }),
  club("grant", "student", ({ id, who }) => ({ club: id.club, person: who.student2.id, kind: "officer" }), { others: ["student2", "student3"], keep: newest("club_grant", "clubGrant", "kind='officer'") }),
  club("revoke", "student", ({ id }) => ({ club: id.club, grant: id.clubGrant }), { others: ["student2", "student3"], keep: stay }),
  club("handover", "student", ({ id, who }) => ({ club: id.club, person: who.student2.id, note: "Keys are in the cupboard." }), { others: ["student2", "student3"], keep: newest("club_handover", "handover") }),
  club("cancel-handover", "student", ({ id }) => ({ club: id.club, id: id.handover }), { also: ["admin"], others: ["student2", "student3"] }),
  club("approve-handover", "admin", ({ id }) => ({ club: id.club, id: id.handover })),
  // An event from its draft to what is written after it
  club("event-state", "student", ({ id }) => ({ club: id.club, id: id.show, revision: "0", next: "pending_approval" }), { others: ["student2", "student3"], first: async ({ q, id, who }) => {
    for (const [key, state, from, to] of [["show", "draft", "5 days", "6 days"], ["fair", "registration_open", "3 days", "4 days"], ["past", "completed", "-3 days", "-2 days"]]) {
      id[key] = randomUUID();
      await q(`INSERT INTO club_event (institution_id,id,club_id,author_id,title,location,requirements,starts_at,ends_at,capacity,audience,activity_kind,state,published_at)
        VALUES ($1,$2,$3,$4,'Refusal ' || $5,'Hall','None',now()+$6::interval,now()+$7::interval,1,'eligible','general',$8,CASE WHEN $8<>'draft' THEN now()-interval '9 days' END)`, [f.institution, id[key], id.club, who.student.id, key, from, to, state]);
    }
    await q("INSERT INTO club_registration (institution_id,event_id,account_id) VALUES ($1,$2,$3)", [f.institution, id.past, who.student2.id]);
  } }),
  club("register", "student2", ({ id }) => ({ club: id.club, id: id.fair }), { keep: stay }),
  event("waitlist", "student3", ({ id }) => ({ club: id.club, event: id.fair }), { keep: stay }),
  event("withdraw", "student3", ({ id }) => ({ club: id.club, event: id.fair }), {}),
  club("verify", "student", ({ id, who }) => ({ club: id.club, id: id.past, person: who.student2.id, note: "Was there" }), { others: ["student2", "student3"], keep: stay }),
  event("feedback", "student2", ({ id }) => ({ club: id.club, event: id.past, rating: "4", comment: "Good" }), { others: ["student3"] }),
  event("volunteer-shift", "student", ({ id, who }) => ({ club: id.club, event: id.fair, volunteer: who.student2.id, duty: "Doors", starts: soon(74), ends: soon(76) }), { others: ["student2", "student3"], keep: newest("club_volunteer_shift", "shift") }),
  event("cancel-shift", "student", ({ id }) => ({ club: id.club, event: id.fair, id: id.shift }), { others: ["student2", "student3"] }),
  event("event-material", "student", ({ id }) => ({ club: id.club, event: id.fair, title: "Poster", order: "Meet at the hall", promotion: "Come along" }), { others: ["student2", "student3"], keep: newest("club_event_material", "material") }),
  event("review-material", "admin", ({ id }) => ({ club: id.club, event: id.fair, id: id.material, decision: "approved", reason: "Fine" })),
  event("outcome", "student", ({ id }) => ({ club: id.club, event: id.past, summary: "Forty people came." }), { others: ["student2", "student3"] }),
  event("notice-withdraw", "student", ({ id }) => ({ club: id.club, notice: id.clubNotice }), { others: ["student2", "student3"], first: async world => {
    await world.send("actions/club-events.ts#clubEventAction", "student", "student", { operation: "notice", club: world.id.club, title: "Meet", body: "At five", audience: "members", expires: day(9) });
    await newest("club_notice", "clubNotice")(world);
  } }),
  event("task", "student", ({ id, who }) => ({ club: id.club, decided: day(0), decision: "Buy tape", owner: who.student2.id, due: day(5) }), { others: ["student2", "student3"], keep: newest("club_task", "clubTask") }),
  event("task-done", "student2", ({ id }) => ({ club: id.club, task: id.clubTask }), { others: ["student", "student3"] }),
  event("department", "admin", ({ id }) => ({ club: id.club, department: f.otherDepartment })),
  // The department's side
  department("coordinator", "hod", ({ id, who }) => ({ club: id.club, teacher: who.faculty.id }), { others: ["hod2"] }),
  department("endorse", "hod", ({ id }) => ({ club: id.club, event: id.fair, decision: "endorsed", reason: "Good plan" }), { others: ["hod2"] }),
  department("reply", "student", ({ id }) => ({ club: id.club, note: id.clubNote, body: "Thank you" }), { others: ["student2", "student3"], first: async world => {
    await world.send("actions/department-oversight.ts#departmentClubAction", "hod", "hod", { operation: "note", club: world.id.club, kind: "note", body: "Please send the plan" });
    await newest("club_department_note", "clubNote")(world);
  } }),
  // Money and equipment
  money("sponsor-sent", "student", ({ id }) => ({ club: id.club, id: id.sponsor }), { others: ["student2", "student3"], first: async world => {
    await world.send("actions/club-finance.ts#clubFinanceAction", "student", "student", { operation: "finance-request", club: world.id.club, kind: "sponsorship", title: "Shirts", purpose: "Team shirts", amount: "900", sponsor: "Fictional Works", message: "Would you help?" });
    await newest("club_finance_request", "sponsor", "kind='sponsorship'")(world);
    await world.send("actions/club-finance.ts#clubFinanceAction", "admin", "admin", { operation: "finance-review", club: world.id.club, id: world.id.sponsor, decision: "approved", reason: "Fine" });
    await world.send("actions/club-finance.ts#clubFinanceAction", "admin", "admin", { operation: "finance-review", club: world.id.club, id: world.id.clubMoney, decision: "approved", reason: "Fine" });
  } }),
  money("finance-evidence", "admin", ({ id }) => ({ club: id.club, id: id.clubMoney, amount: "300", reference: "Bill 4", summary: "Two motors" })),
  room("request", "student", ({ id }) => ({ event: id.fair, resource: id.room, note: "Chairs please" }), { others: ["student2", "student3"], keep: newest("resource_booking", "eventRoom") }),
  room("grant", "admin", ({ id, who }) => ({ resource: id.room, account: who.faculty.id, days: "30" }), { keep: newest("resource_custodian", "roomGrant", "account_id<>''") }),
  room("confirm", "faculty", ({ id }) => ({ booking: id.eventRoom, revision: "0" }), { others: ["faculty2"] }),
  room("decline", "faculty", ({ id }) => ({ booking: id.eventRoom, revision: "0", reason: "Exam that day" }), { others: ["faculty2"] }),
  room("cancel", "student", ({ id }) => ({ booking: id.eventRoom, revision: "0", reason: "Moved" }), { also: ["faculty"], others: ["faculty2", "student2", "student3"] }),
  room("revoke", "admin", ({ id }) => ({ grant: id.roomGrant })),
  money("equipment-checkout", "faculty", ({ id }) => ({ booking: id.scopeBooking, note: "Works" }), { first: async ({ q, id, who }) => {
    id.scopeBooking = randomUUID();
    await q("INSERT INTO resource_booking (institution_id,id,event_id,resource_id,requested_by,state,slot) VALUES ($1,$2,$3,$4,$5,'confirmed',tstzrange(now()-interval '1 hour',now()+interval '2 hours'))", [f.institution, id.scopeBooking, id.event, id.scope, who.student.id]);
    await q("INSERT INTO resource_custodian (institution_id,resource_id,account_id,ends_at) VALUES ($1,$2,$3,now()+interval '9 days')", [f.institution, id.scope, who.faculty.id]);
  }, keep: stay }),
  money("equipment-return", "faculty", ({ id }) => ({ booking: id.scopeBooking, note: "Loose cable", condition: "inspection" }), { keep: stay }),
  money("equipment-clear", "faculty", ({ id }) => ({ booking: id.scopeBooking }), { others: ["faculty2"] }),
  // Founders and elections
  rules("invite-founder", "student", ({ id }) => ({ proposal: id.draftClub, email: people.student2, initial: "officer" }), { others: ["student2", "student3"], keep: stay }),
  rules("accept-founder", "student2", ({ id }) => ({ proposal: id.draftClub }), { others: ["student3"] }),
  rules("withdraw-founder", "student", ({ id, who }) => ({ proposal: id.draftClub, person: who.student2.id }), { others: ["student3"] }),
  rules("propose-election", "student", ({ id, who }) => ({ club: id.club, title: "Next lead", opens: soon(1), closes: soon(30), first: who.student.id, second: who.student2.id }), { others: ["student2", "student3"],
    first: async world => { await world.send("actions/club-governance.ts#clubGovernanceAction", "admin", "admin", { operation: "recognition-policy", requirements: "Two founders", minimum: "1", elections: "yes" }); }, keep: newest("club_election", "election") }),
  rules("approve-election", "admin", ({ id }) => ({ club: id.club, election: id.election }), { keep: set("UPDATE club_election SET opens_at=now()-interval '2 hours' WHERE id=$1", "election") }),
  rules("vote-election", "student2", ({ id, who }) => ({ club: id.club, election: id.election, candidate: who.student2.id }), { others: ["student3"], keep: set("UPDATE club_election SET closes_at=now()-interval '1 hour' WHERE id=$1", "election") }),
  rules("close-election", "admin", ({ id }) => ({ club: id.club, election: id.election })),
  // Projects
  project("project-member", "student", ({ id }) => ({ club: id.club, project: id.clubProject, email: people.student2 }), { others: ["student2", "student3"], first: async world => {
    await world.send("actions/club-projects.ts#clubProjectAction", "student", "student", { operation: "project-create", club: world.id.club, kind: "project", title: "Arm", purpose: "Lift", ends: day(40) });
    await newest("club_project", "clubProject")(world);
  }, keep: stay }),
  project("project-milestone", "student", ({ id }) => ({ club: id.club, project: id.clubProject, title: "First lift", due: day(20) }), { others: ["student3"], keep: newest("club_project_milestone", "clubMilestone") }),
  project("project-milestone-done", "student", ({ id }) => ({ club: id.club, project: id.clubProject, id: id.clubMilestone }), { others: ["student3"] }),
  project("research-submit", "student2", ({ id }) => ({ club: id.club, project: id.study, title: "Draft", manuscript: "Findings" }), { also: ["faculty"], others: ["student3"], first: async ({ q, id, who }) => {
    id.study = randomUUID();
    await q("INSERT INTO club_member (institution_id,club_id,account_id,state) VALUES ($1,$2,$3,'active') ON CONFLICT DO NOTHING", [f.institution, id.club, who.faculty.id]);
    await q("INSERT INTO club_grant (institution_id,club_id,account_id,kind) VALUES ($1,$2,$3,'officer')", [f.institution, id.club, who.faculty.id]);
    await q("INSERT INTO club_project (institution_id,id,club_id,created_by,kind,title,purpose) VALUES ($1,$2,$3,$4,'research','Study','Learn')", [f.institution, id.study, id.club, who.faculty.id]);
    for (const account of [who.faculty.id, who.student2.id]) await q("INSERT INTO club_project_participant (institution_id,project_id,account_id,home_club_id,added_by) VALUES ($1,$2,$3,$4,$5)", [f.institution, id.study, account, id.club, who.faculty.id]);
  }, keep: newest("club_research_submission", "manuscript") }),
  project("research-review", "faculty", ({ id }) => ({ club: id.club, project: id.study, id: id.manuscript, review: "Add numbers" }), { others: ["faculty2", "student2"],
    keep: async ({ q, id, who }) => { await q("UPDATE club_grant SET ended_at=now() WHERE club_id=$1 AND account_id=$2 AND ended_at IS NULL", [id.club, who.faculty.id]); } }),
  project("project-offer", "student", ({ id }) => ({ club: id.club, project: id.clubProject, partner: id.otherClub, responsibility: "Run the desk" }), { others: ["student2", "student3"], first: async ({ q, id, who }) => {
    id.otherClub = randomUUID();
    await q("INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state) VALUES ($1,$2,$3,'technical','Refusal Radio','Talk','Kind','open','campus','approved')", [f.institution, id.otherClub, who.student3.id]);
    await q("INSERT INTO club (institution_id,id) SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM club WHERE id=$2)", [f.institution, id.otherClub]);
    await q("INSERT INTO club_member (institution_id,club_id,account_id,state) VALUES ($1,$2,$3,'active') ON CONFLICT DO NOTHING", [f.institution, id.otherClub, who.student3.id]);
    await q("INSERT INTO club_grant (institution_id,club_id,account_id,kind) VALUES ($1,$2,$3,'lead')", [f.institution, id.otherClub, who.student3.id]);
  }, keep: stay }),
  project("project-offer-decision", "student3", ({ id }) => ({ club: id.otherClub, project: id.clubProject, decision: "accepted" }), { others: ["student", "student2"] }),
  project("project-member-end", "student", ({ id, who }) => ({ club: id.club, project: id.clubProject, person: who.student2.id }), { others: ["student3"] }),
  project("project-archive", "student", ({ id }) => ({ club: id.club, project: id.clubProject }), { others: ["student2", "student3"] }),
  // Records
  records("club-minutes", "student", ({ id }) => ({ club: id.club, id: id.clubMeeting, minutes: "We chose blue." }), { others: ["student2", "student3"], first: async world => {
    await world.send("actions/club-records.ts#clubRecordAction", "student", "student", { operation: "club-meeting", club: world.id.club, title: "Plan", starts: at(5), location: "Room 2", agenda: "Budget" });
    await newest("club_meeting", "clubMeeting")(world);
    await world.q("UPDATE club_meeting SET starts_at=now()-interval '1 hour' WHERE id=$1", [world.id.clubMeeting]);
  } }),
  records("club-meeting-cancel", "student", ({ id }) => ({ club: id.club, id: id.clubMeeting }), { others: ["student2", "student3"], first: set("UPDATE club_meeting SET starts_at=now()+interval '2 days' WHERE id=$1", "clubMeeting") }),
  records("archive-submit", "student", ({ id }) => ({ club: id.club, kind: "decision", title: "Colours", reference: "Minutes 4", summary: "Blue" }), { others: ["student2", "student3"], keep: newest("club_archive_record", "archive") }),
  records("archive-review", "admin", ({ id }) => ({ club: id.club, id: id.archive, decision: "approved" })),
  records("achievement-claim", "student2", ({ id }) => ({ club: id.club, kind: "event", source: id.past, title: "Helped at the fair" }), { others: ["student3"], keep: newest("club_achievement", "achievement") }),
  records("achievement-review", "student", ({ id }) => ({ club: id.club, id: id.achievement, decision: "verified" }), { also: ["admin"], others: ["student2", "student3"] }),
  // People outside the college's roles
  office("verify-affiliation", "admin", () => ({ email: people.nobody, kind: "staff", reference: "R-2", confirmed: "on", days: "30" }), { makes: true }),
  office("change-affiliate-notice", "admin", ({ id }) => ({ community: id.community, notice: "Be on time" })),
  { ...on("actions/club-records.ts#affiliateMemberAction")("affiliate-leave", "nobody", ({ id }) => ({ institution: f.institution, community: id.community }), { personal: true, others: ["rival", "student2"] }), role: "student",
    first: async ({ send, id }) => { await send("actions/club-records.ts#affiliateMemberAction", "nobody", "student", { institution: f.institution, community: id.community, operation: "affiliate-join" }); } },
  office("revoke-affiliation", "admin", ({ who }) => ({ account: who.nobody.id, kind: "alumni" })),
  office("close-affiliate-community", "admin", ({ id }) => ({ community: id.community })),
  // Service hours
  hours("hours-log", "student2", ({ id }) => ({ activity: id.activity, served: day(0), hours: "2", summary: "Planted trees" }), { others: [], keep: newest("service_contribution", "serviceHours") }),
  hours("hours-review", "faculty", ({ id }) => ({ entry: id.serviceHours, decision: "verify", note: "" }), { others: ["faculty2"] }),
];
