// covers: AGCM-001, AGCM-002, AGCM-003, AGCM-004, AGCM-005, AGCM-006, AGCM-007, AGCM-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { budgetLines, communityAgents, planShifts } from "../lib/aura/agents/community";
import type { AgentPreview } from "../lib/aura/agents/types";
import { addClubTask, clubTasks } from "../lib/club-tasks";
import { clubs, clubView } from "../lib/club-views";
import { changeClub } from "../lib/clubverse";
import { db } from "../lib/db";
import { agentRun, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import type { Scope } from "../lib/scope";
import { fixtures as f } from "../scripts/fixtures";
import { actor, agentFieldOptions, assertLocal, auditCount, cancel, confirm, fixtureWriter, owner, run } from "./aura-agents-support";

// Fictional data only. One club per test run, founded by the faculty persona (its lead) with the student persona as a
// member and later an officer, and a synthetic student as a plain member. Team formation uses synthetic people on a
// synthetic offering, whose rosters and memberships are ended afterwards.
const tag = randomUUID().slice(0, 8);
const day = (offset: number) => new Date(Date.now() + offset * 864e5).toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" });
let lead: Scope, asha: Scope, neel: Scope, admin: Scope, principal: Scope;
let club: string, draftEvent: string, openEvent: string, offering: string;
const synthetic: string[] = [];
const people: Record<string, Scope> = {};

/** Everything a person reads in a preview except link targets (which carry the workspace query). */
const visible = (preview: AgentPreview) => JSON.stringify({ ...preview, sections: preview.sections.map(section =>
  ({ ...section, items: section.items.map(item => ({ ...item, href: undefined })) })) });
const plain = (preview: AgentPreview) =>
  assert.doesNotMatch(visible(preview), /AG[A-Z]{2}-\d|[0-9a-f]{8}-[0-9a-f]{4}-|_id\b|aura\.|registration_open|pending_approval|\bnull\b/);
const section = (preview: AgentPreview, heading: string) => {
  const found = preview.sections.find(row => row.heading === heading);
  assert.ok(found, `missing section ${heading}`);
  return found;
};
const detail = (preview: AgentPreview, heading: string, title: string) => section(preview, heading).items.find(item => item.title === title)?.detail;
const other = (scope: Scope): Scope => ({ ...scope, institution: f.otherInstitution });
const freshBudget = (accounts: string[]) => owner.query(
  "UPDATE aura_agent_run SET created_at=clock_timestamp()-interval '2 hours' WHERE institution_id=$1 AND actor_id=ANY($2) AND created_at > clock_timestamp()-interval '1 hour'",
  [f.institution, accounts]);

before(async () => {
  assertLocal();
  [lead, asha, admin, principal] = await Promise.all([actor("faculty"), actor("student"), actor("admin"), actor("principal")]);
  // A synthetic plain member (seeded personas may be changed by other suites running on the shared database).
  const member = `synthetic-club-${tag}`;
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,'Nila Synthetic',$2,false)`, [member, `${member}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.institution, member]);
  synthetic.push(member);
  neel = { institution: f.institution, account: member, role: "student" };
  await freshBudget([lead.account, asha.account]);
  club = await changeClub(lead, { operation: "draft", name: `Aero Robotics ${tag}`, purpose: "Members build drones and autonomous robotics projects every week.",
    rules: "Members meet weekly. Safety briefings come before any flight test.", category: "technical", joining: "open", audience: "campus" });
  for (const [revision, next, who] of [[0, "submitted", lead], [1, "under_review", admin], [2, "approved", admin]] as const)
    await changeClub(who, { operation: "proposal", id: club, revision, next });
  await changeClub(asha, { operation: "join", club });
  await changeClub(neel, { operation: "join", club });
  const event = (title: string, days: number, from: string, to: string) => changeClub(lead, { operation: "event-draft", club, title, location: "Seminar hall",
    requirements: "Bring a laptop.", audience: "eligible", starts: `${day(days)}T${from}`, ends: `${day(days)}T${to}`, capacity: 50 });
  draftEvent = await event(`Drone workshop ${tag}`, 40, "10:00", "12:00");
  openEvent = await event(`Robot expo ${tag}`, 45, "09:00", "17:00");
  for (const [revision, next, who] of [[0, "pending_approval", lead], [1, "approved", admin], [2, "published", lead], [3, "registration_open", lead]] as const)
    await changeClub(who, { operation: "event-state", club, id: openEvent, revision, next });
  await changeClub(asha, { operation: "register", club, id: openEvent });
});

after(async () => {
  await owner.query("UPDATE club_grant SET ended_at=clock_timestamp() WHERE institution_id=$1 AND club_id=$2 AND kind<>'lead' AND ended_at IS NULL", [f.institution, club]);
  if (offering) await owner.query("UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND offering_id=$2 AND ended_at IS NULL", [f.institution, offering]);
  if (synthetic.length) await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=ANY($2) AND ended_at IS NULL", [f.institution, synthetic]);
  await freshBudget([lead.account, asha.account, neel.account, ...synthetic]);
  await Promise.all([owner.end(), db.end()]);
});

test("the community registry entries are complete and bounded", () => {
  assert.deepEqual(communityAgents.map(agent => agent.registryId), ["AGCM-001", "AGCM-002", "AGCM-003", "AGCM-004", "AGCM-005", "AGCM-006", "AGCM-007", "AGCM-008"]);
  for (const agent of communityAgents) {
    assert.equal(agent.area, "community");
    assert.match(agent.id, /^aura\.community\.[a-z-]+$/);
    assert.deepEqual([...agent.roles], ["student", "faculty"]);
    assert.ok(agent.maxToolCalls <= 12);
  }
  assert.equal(communityAgents.find(agent => agent.registryId === "AGCM-003")?.generation, "needs_model");
  assert.deepEqual(communityAgents.filter(agent => agent.write).map(agent => agent.registryId), ["AGCM-001", "AGCM-002", "AGCM-003"]);
});

test("AGCM-001 finds similar clubs, checks the proposal and saves one private draft only on confirmation", async () => {
  const agent = "aura.community.club-proposal";
  const name = `Robotics ${tag} Makers`;
  const input = { name, purpose: "We build small robotics kits and autonomous drones together, with weekly build nights and a term showcase.", category: "technical",
    template: "technical-society", audience: "campus", joining: "approval", rules: "Members attend two build nights a month." };
  const countDrafts = async (title: string) => Number((await owner.query("SELECT count(*) FROM club_proposal WHERE institution_id=$1 AND name=$2", [f.institution, title])).rows[0].count);

  const answer = await run(asha, agent, input);
  assert.equal(answer.state, "awaiting_approval");
  assert.equal(answer.mode, "deterministic");
  assert.equal(answer.action, "draft_club_proposal");
  assert.deepEqual(answer.tools, ["read_club_categories", "read_clubs", "read_clubs"]);
  const similar = section(answer.preview, "Similar recognized clubs").items;
  assert.equal(similar[0].title, `Aero Robotics ${tag}`);
  assert.match(similar[0].detail, /Technical and engineering · shares: .*robotics/);
  assert.match(answer.preview.summary, /look similar/);
  assert.equal(detail(answer.preview, "Proposal checks", "Category and template"), "Technical and engineering · Technical society");
  assert.match(answer.preview.draft!.body, /Rules\nMembers attend two build nights a month\./);
  assert.ok(answer.preview.sources.includes("Recognized clubs you can see"));
  plain(answer.preview);
  assert.equal(await countDrafts(name), 0, "nothing is saved before confirmation");
  const ref = await confirm(asha, answer.id);
  assert.ok(ref);
  assert.equal(await countDrafts(name), 1);
  const mine = (await clubs(asha, "", "")).proposals.find(row => row.id === ref);
  assert.equal(mine?.state, "draft");
  assert.equal(mine?.joining, "approval");
  assert.equal(await auditCount(asha, ref!, "club.proposal_drafted"), 1);
  assert.equal(await confirm(asha, answer.id), ref, "a replay returns the same draft");
  assert.equal(await countDrafts(name), 1);

  const starter = `Quiet ${randomUUID().slice(0, 8)} Readers`;
  const second = await run(lead, agent, { name: starter, purpose: "Short.", category: "academic", audience: "faculty", joining: "invitation" });
  assert.equal(section(second.preview, "Similar recognized clubs").items.length, 0);
  assert.equal(detail(second.preview, "Proposal checks", "Purpose"), "Short. Reviewers look for what members will do and how often.");
  assert.match(second.preview.draft!.body, /1\. Membership: Faculty of the college\. Members join by invitation from an officer\./);
  assert.equal(await cancel(lead, second.id), null);
  assert.equal(await countDrafts(starter), 0, "cancelling saves nothing");

  await assert.rejects(run(lead, agent, { ...input, audience: "students" }), /audience that includes you/);
  await assert.rejects(run(asha, agent, { ...input, template: "sports-team" }), /template from the selected category/);
  await assert.rejects(run(asha, agent, { ...input, category: "nonexistent" }), /category from the list/);
  await assert.rejects(run(admin, agent, input), /unavailable/);
  await assert.rejects(run(principal, agent, input), /unavailable/);
  await assert.rejects(run(other(asha), agent, input), /unavailable/);
  await assert.rejects(run(asha, agent, { ...input, state: "approved" }), /Unrecognized/);
});

test("AGCM-002 summarises members and tasks, picks the least-loaded member and saves one task after confirmation", async () => {
  const agent = "aura.community.club-administration";
  await addClubTask(lead, { club, decided: day(-3), decision: "Order propellers", owner: asha.account, due: day(-1) });
  await addClubTask(lead, { club, decided: day(0), decision: "Write the safety checklist", owner: asha.account, due: day(5) });
  await addClubTask(lead, { club, decided: day(0), decision: "Collect expo entries", owner: neel.account, due: day(6) });
  const input = { club, decision: `Book the test field ${tag}`, due: day(10) };

  const answer = await run(lead, agent, input);
  assert.equal(answer.state, "awaiting_approval");
  assert.deepEqual(answer.tools, ["read_club", "read_club_tasks"]);
  const p = answer.preview;
  assert.match(p.summary, /3 active members, 3 open tasks \(1 overdue\), 1 member with nothing assigned/);
  assert.deepEqual(section(p, "Open tasks by member").items.map(item => [item.title, item.detail]), [["Asha Sen", "2 open tasks, 1 overdue"], ["Nila Synthetic", "1 open task"]]);
  assert.deepEqual(section(p, "Overdue tasks").items.map(item => item.title), ["Order propellers"]);
  assert.deepEqual(section(p, "Members with nothing assigned").items.map(item => item.title), ["Riya Rao"]);
  assert.equal(detail(p, "Task to save", "Assigned to"), "Riya Rao");
  assert.equal(detail(p, "Membership", "Officer and advisor roles"), "No officers besides you");
  plain(p);
  const before = (await clubTasks(lead, club)).length;
  const ref = await confirm(lead, answer.id);
  const saved = (await clubTasks(lead, club)).find(task => task.id === ref);
  assert.equal(saved?.owner, "Riya Rao");
  assert.equal(saved?.due_on, day(10));
  assert.equal((await clubTasks(lead, club)).length, before + 1);
  assert.equal(await auditCount(lead, ref!, "club.task_assigned"), 1);

  const named = await run(lead, agent, { ...input, decision: `Print flyers ${tag}`, owner: "nila synthetic" });
  assert.equal(detail(named.preview, "Task to save", "Assigned to"), "Nila Synthetic");
  await cancel(lead, named.id);
  assert.equal((await clubTasks(lead, club)).some(task => task.decision === `Print flyers ${tag}`), false, "cancelling saves nothing");

  const stale = await run(lead, agent, { ...input, decision: `Sort spare parts ${tag}` });
  const pick = detail(stale.preview, "Task to save", "Assigned to");
  const member = { "Riya Rao": lead, "Asha Sen": asha, "Nila Synthetic": neel }[pick!]!;
  for (let i = 0; i < 3; i++) await addClubTask(lead, { club, decided: day(0), decision: `Extra ${i}`, owner: member.account, due: day(7) });
  await assert.rejects(confirm(lead, stale.id), /changed since this preview/);
  assert.equal((await clubTasks(lead, club)).some(task => task.decision === `Sort spare parts ${tag}`), false);
  await cancel(lead, stale.id);

  await assert.rejects(run(lead, agent, { ...input, owner: "Nobody Here" }), /active member/);
  await assert.rejects(run(lead, agent, { ...input, due: day(-2) }), /from today/);
  await assert.rejects(run(asha, agent, input), /lead or officer/, "a plain member has no officer grant");
  await assert.rejects(run(principal, agent, input), /unavailable/);
  await assert.rejects(run(other(lead), agent, input), /unavailable/);
  await assert.rejects(run(lead, agent, { ...input, owner_id: asha.account }), /Unrecognized/);
});

test("AGCM-003 checks schedule, clashes and capacity; wording needs a model; the reviewed draft is saved privately", async () => {
  const agent = "aura.community.event-planning";
  const input = { club, title: `Flight night ${tag}`, location: "Open ground", starts: `${day(40)}T11:00`, ends: `${day(40)}T13:00`,
    capacity: 20, audience: "club", requirements: "Bring safety glasses." };
  const answer = await run(lead, agent, input);
  assert.equal(answer.state, "awaiting_approval");
  assert.equal(answer.mode, "deterministic");
  assert.deepEqual(answer.tools, ["read_club", "check_event_schedule"]);
  const p = answer.preview;
  assert.equal(p.modelNeeded, "Wording needs an approved AI model, which is not set up for this college. The facts below are ready to use.");
  assert.deepEqual(section(p, "Other club events at the same time").items.map(item => [item.title, item.detail.split(" · ")[1]]), [[`Drone workshop ${tag}`, "draft"]]);
  assert.match(p.summary, /overlaps 1 other club event/);
  const capacity = section(p, "Checks").items.find(item => item.title === "Capacity and audience")!;
  assert.equal(capacity.tone, "attention");
  assert.match(capacity.detail, /20 seats for club members only; the club has 3 active members/);
  assert.match(detail(p, "Checks", "Schedule")!, /2 hours$/);
  assert.equal(detail(p, "Checks", "Club rules"), "Members meet weekly. Safety briefings come before any flight test.");
  assert.equal(p.draft!.body, "Bring safety glasses.");
  plain(p);
  const titled = async () => (await clubView(lead, club))!.events.filter(event => event.title === `Flight night ${tag}`);
  assert.equal((await titled()).length, 0);
  const ref = await confirm(lead, answer.id);
  const [saved] = await titled();
  assert.equal(saved.id, ref);
  assert.equal(saved.state, "draft");
  assert.equal(saved.requirements, "Bring safety glasses.");
  assert.equal(await auditCount(lead, ref!, "club.event_drafted"), 1);

  const modelled = await run(lead, agent, { ...input, title: `Night build ${tag}`, starts: `${day(50)}T18:00`, ends: `${day(50)}T20:00`, audience: "eligible" }, fixtureWriter);
  assert.equal(modelled.mode, "fixture_model");
  assert.equal(modelled.preview.modelNeeded, undefined);
  assert.match(modelled.preview.draft!.body, /^Event description and agenda: Event: Night build .*Organizer notes: Bring safety glasses\.\n\nBring safety glasses\.$/s);
  assert.equal(section(modelled.preview, "Other club events at the same time").items.length, 0);
  await cancel(lead, modelled.id);
  assert.equal((await clubView(lead, club))!.events.some(event => event.title === `Night build ${tag}`), false, "cancelling saves nothing");

  // The deployment's own switch (environment only) selects the model: here the deterministic test model, no model passed in.
  process.env.NEXUS_AI_PROVIDER = "fake";
  try {
    await freshBudget([lead.account]);
    const switchedId = await runAgent(lead, "AGCM-003", { ...input, title: `Switched build ${tag}`, starts: `${day(55)}T18:00`, ends: `${day(55)}T20:00` });
    const switched = (await agentRun(lead, switchedId))!;
    assert.deepEqual([switched.mode, switched.model_calls, switched.preview?.needsModel], ["model", 1, undefined]);
    const written = switched.preview!.generated!;
    assert.ok(written.citations.length && written.citations.every(ref => /^Fact \d+$/.test(ref) && written.text.includes(`[${ref}]`)), written.text);
    await decideAgentRun(lead, switchedId, "cancelled");
    assert.equal((await clubView(lead, club))!.events.some(event => event.title === `Switched build ${tag}`), false);
  } finally { delete process.env.NEXUS_AI_PROVIDER; }

  await assert.rejects(run(lead, agent, { ...input, starts: `${day(-1)}T10:00`, ends: `${day(-1)}T11:00` }), /future event start/);
  await assert.rejects(run(neel, agent, input), /lead or officer/);
  await assert.rejects(run(principal, agent, input), /unavailable/);
  await assert.rejects(run(other(lead), agent, input), /unavailable/);
  await assert.rejects(run(lead, agent, { ...input, state: "published" }), /Unrecognized/);
});

test("AGCM-004 drafts an announcement from the event record for an officer, posts nothing and stops when the grant ends", async () => {
  const agent = "aura.community.event-promotion";
  await changeClub(lead, { operation: "grant", club, person: asha.account, kind: "officer" });
  const options = await agentFieldOptions(asha, communityAgents.find(row => row.id === agent)!);
  assert.ok(options.club.some(option => option.value === club && option.label === `Aero Robotics ${tag}`));
  assert.ok(options.event.some(option => option.value === openEvent && option.label.startsWith(`Aero Robotics ${tag} · Robot expo ${tag} · `)));
  const notices = async () => Number((await owner.query("SELECT count(*) FROM club_notice WHERE institution_id=$1 AND club_id=$2", [f.institution, club])).rows[0].count);

  const answer = await run(asha, agent, { club, event: openEvent });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_club"]);
  const p = answer.preview;
  assert.match(p.summary, /Announcement ready for Robot expo/);
  assert.match(p.draft!.body, new RegExp(`^CLUBVERSE event announcement\nEvent: Robot expo ${tag}\nOrganized by: Aero Robotics ${tag}\n`));
  assert.match(p.draft!.body, /Registration is open in CLUBVERSE/);
  assert.equal(detail(p, "Event facts used", "Seats"), "49 of 50 still free");
  assert.equal(detail(p, "Event facts used", "Status"), "registration open");
  plain(p);
  assert.equal(await notices(), 0, "nothing is posted");

  const unpublished = await run(asha, agent, { club, event: draftEvent });
  assert.match(unpublished.preview.summary, /still draft\. Post it only after the event is published/);
  assert.match(unpublished.preview.draft!.body, /Check CLUBVERSE for registration status/);

  await assert.rejects(run(asha, agent, { club, event: randomUUID() }), /upcoming event of this club/);
  await assert.rejects(run(neel, agent, { club, event: openEvent }), /lead or officer/);
  await assert.rejects(run(other(asha), agent, { club, event: openEvent }), /unavailable/);
  await assert.rejects(run(asha, agent, { club, event: openEvent, publish: true }), /Unrecognized/);
  await owner.query("UPDATE club_grant SET ended_at=clock_timestamp() WHERE institution_id=$1 AND club_id=$2 AND account_id=$3 AND ended_at IS NULL", [f.institution, club, asha.account]);
  await assert.rejects(run(asha, agent, { club, event: openEvent }), /lead or officer/, "an ended grant is refused");
});

test("AGCM-005 splits the event into balanced shifts from active members only", async () => {
  const agent = "aura.community.volunteer-shifts";
  const answer = await run(lead, agent, { club, event: draftEvent, minutes: 60, perShift: 2, setup: 30 });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_club"]);
  const shifts = section(answer.preview, "Shifts").items;
  assert.equal(shifts.length, 3);
  assert.match(shifts[0].title, /^Shift 1 · 9:30\s?am to 10:30\s?am$/i);
  assert.match(shifts[2].title, /^Shift 3 · 11:30\s?am to 12:00\s?pm$/i);
  assert.deepEqual(shifts.map(item => item.detail), ["Asha Sen, Nila Synthetic", "Riya Rao, Asha Sen", "Nila Synthetic, Riya Rao"]);
  assert.deepEqual(section(answer.preview, "Shifts per volunteer").items.map(item => item.detail), ["2 shifts", "2 shifts", "2 shifts"]);
  plain(answer.preview);

  const short = await run(lead, agent, { club, event: draftEvent, minutes: 120, perShift: 5 });
  assert.deepEqual(section(short.preview, "Shifts").items.map(item => [item.detail, item.tone]), [["Asha Sen, Nila Synthetic, Riya Rao · needs 2 more", "attention"]]);
  assert.match(short.preview.summary, /1 shift short of volunteers/);

  assert.throws(() => planShifts(["A"], new Date(0), new Date(7 * 36e5), 15, 1), /more than 24 shifts/);
  await assert.rejects(run(neel, agent, { club, event: draftEvent, minutes: 60, perShift: 2 }), /lead or officer/);
  await assert.rejects(run(other(lead), agent, { club, event: draftEvent, minutes: 60, perShift: 2 }), /unavailable/);
  await assert.rejects(run(lead, agent, { club, event: draftEvent, minutes: 5, perShift: 2 }), /too_small|>=15/);
  await assert.rejects(run(lead, agent, { club, event: draftEvent, minutes: 60, perShift: 2, assign: true }), /Unrecognized/);
});

test("AGCM-006 totals typed items by category with contingency and cost per attendee; no money moves", async () => {
  const agent = "aura.community.budget-proposal";
  const items = "Banner; Publicity; 2; 450\nSnacks; Food; 50; 30.50\nSpeaker gift; Hospitality; 1; 1,200";
  const answer = await run(lead, agent, { club, event: openEvent, items, contingency: 10 });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_club"]);
  const p = answer.preview;
  assert.match(p.summary, /^Estimated total ₹3,987\.50 for Robot expo/);
  assert.deepEqual(section(p, "Items").items.map(item => item.detail), ["2 × ₹450.00 = ₹900.00 · Publicity", "50 × ₹30.50 = ₹1,525.00 · Food", "1 × ₹1,200.00 = ₹1,200.00 · Hospitality"]);
  assert.deepEqual(section(p, "By category").items.map(item => item.title), ["Food", "Hospitality", "Publicity"]);
  assert.equal(detail(p, "Totals", "Contingency (10%)"), "₹362.50");
  assert.equal(detail(p, "Totals", "Per attendee"), "₹79.75 for 50 attendees");
  assert.ok(p.assumptions!.some(line => /Nothing is requested, ordered or paid/.test(line)));
  plain(p);
  const clubOnly = await run(lead, agent, { club, items: "Tape; Supplies; 3; 40" });
  assert.equal(detail(clubOnly.preview, "Totals", "Estimated total"), "₹132.00", "default contingency is 10%");
  assert.equal(detail(clubOnly.preview, "Totals", "Per attendee"), undefined);
  assert.equal(budgetLines("Cable; Supplies; 2; 10.25")[0].total, 2050);
  await assert.rejects(run(lead, agent, { club, items: "Banner; Publicity; 2; 450\nSnacks for everyone" }), /Line 2/);
  await assert.rejects(run(neel, agent, { club, items }), /lead or officer/);
  await assert.rejects(run(other(lead), agent, { club, items }), /unavailable/);
  await assert.rejects(run(lead, agent, { club, items, approved: true }), /Unrecognized/);
});

test("AGCM-007 drafts a sponsorship letter from club and event records; nothing is sent", async () => {
  const agent = "aura.community.sponsorship-outreach";
  const answer = await run(lead, agent, { club, event: openEvent, sponsor: "Fictional Gears Ltd", offer: "a stall at the expo", amount: 25000 });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_club"]);
  const body = answer.preview.draft!.body;
  assert.match(body, /^Subject: Sponsorship invitation for Robot expo/);
  assert.match(body, /Dear Fictional Gears Ltd team,/);
  assert.match(body, /Expected reach: up to 50 attendees \(1 registered so far\) and 3 active club members\./);
  assert.match(body, /What we offer: a stall at the expo\./);
  assert.match(body, /We are seeking support of ₹25,000/);
  assert.match(body, /About us: Members build drones/);
  assert.match(detail(answer.preview, "Before anything is sent", "College approval")!, /AURA does not send it/);
  plain(answer.preview);
  const bare = await run(lead, agent, { club, event: openEvent, sponsor: "Fictional Bolts" });
  assert.match(bare.preview.draft!.body, /What we offer: acknowledgement at the event and in our club notices\./);
  assert.doesNotMatch(bare.preview.draft!.body, /seeking support/);
  await assert.rejects(run(neel, agent, { club, event: openEvent, sponsor: "X" }), /lead or officer/);
  await assert.rejects(run(other(lead), agent, { club, event: openEvent, sponsor: "X" }), /unavailable/);
  await assert.rejects(run(lead, agent, { club, event: openEvent, sponsor: "X", send: true }), /Unrecognized/);
});

test("AGCM-008 suggests only people who chose to share, showing only the matching interests", async () => {
  const agent = "aura.community.team-formation";
  const { rows: [sectionRow] } = await owner.query<{ id: string }>("INSERT INTO section (institution_id,name) VALUES ($1,$2) RETURNING id", [f.institution, `Synthetic team section ${tag}`]);
  offering = (await owner.query<{ id: string }>("INSERT INTO offering (institution_id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4) RETURNING id",
    [f.institution, f.course, sectionRow.id, f.term])).rows[0].id;
  const make = async (key: string, name: string, role: "student" | "faculty") => {
    const id = `synthetic-team-${tag}-${key}`;
    await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,false)`, [id, name, `${id}@nexus.example.invalid`]);
    await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3)", [f.institution, id, role]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,$4)", [f.institution, offering, id, role]);
    synthetic.push(id);
    people[key] = { institution: f.institution, account: id, role };
  };
  await make("seeker", `Synthetic Seeker ${tag}`, "student");
  await make("shared", `Synthetic Shared ${tag}`, "student");
  await make("hidden", `Synthetic Hidden ${tag}`, "student");
  await make("teachers", `Synthetic Teachers ${tag}`, "student");
  await make("private", `Synthetic Private ${tag}`, "student");
  await make("mentor", `Aa Synthetic Mentor ${tag}`, "faculty");
  const profile = (key: string, interests: string, visibility: string) => owner.query(
    "INSERT INTO student_profile (institution_id,student_id,interests,visibility) VALUES ($1,$2,$3,$4)", [f.institution, people[key].account, interests, visibility]);
  await profile("shared", "Robotics, Python, chess on weekends", "classmates");
  await profile("hidden", "Robotics, Python", "classmates");
  await profile("teachers", "Robotics", "teachers");
  await profile("private", "Robotics, Python", "private");
  await owner.query("INSERT INTO account_preference (institution_id,account_id,discoverable) VALUES ($1,$2,false)", [f.institution, people.hidden.account]);
  const project = randomUUID();
  try {
    await owner.query("INSERT INTO mentor_listing (institution_id,faculty_id,expertise,state) VALUES ($1,$2,'Robotics and embedded systems','published')", [f.institution, people.mentor.account]);
    await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary) VALUES ($1,$2,$3,$4,'Fictional vision project','Fictional notes')`,
      [f.institution, project, f.department, people.mentor.account]);
    await owner.query("UPDATE research_project SET state='approved' WHERE institution_id=$1 AND id=$2", [f.institution, project]);
    await owner.query("INSERT INTO research_team (institution_id,project_id,title,capacity) VALUES ($1,$2,$3,3)", [f.institution, project, `Robotics vision ${tag}`]);

    const answer = await run(people.seeker, agent, { skills: "Robotics, python" });
    assert.equal(answer.state, "answered");
    assert.deepEqual(answer.tools, ["read_shared_profiles", "read_mentor_listings", "read_research_teams"]);
    const p = answer.preview;
    assert.deepEqual(section(p, "Classmates who share these interests").items.map(item => [item.title, item.detail]),
      [[`Synthetic Shared ${tag}`, "Interested in: robotics, python"]]);
    assert.doesNotMatch(JSON.stringify(p), /chess|Synthetic Hidden|Synthetic Private|Synthetic Teachers/);
    assert.ok(section(p, "Mentors offering this expertise").items.some(item => item.title === `Aa Synthetic Mentor ${tag}` && item.detail === "Expertise: robotics"));
    assert.ok(section(p, "Open research teams").items.some(item => item.title === `Robotics vision ${tag}` && item.detail === "Matches: robotics · 3 of 3 places free"));
    assert.deepEqual(p.sources, ["Profiles shared with you", "Published mentor listings", "Open research teams"]);
    plain(p);

    const teacher = await run(people.mentor, agent, { skills: "robotics" });
    assert.deepEqual(teacher.tools, ["read_shared_profiles", "read_research_teams"]);
    assert.deepEqual(section(teacher.preview, "Students who share these interests").items.map(item => item.title), [`Synthetic Shared ${tag}`, `Synthetic Teachers ${tag}`]);
    assert.equal(teacher.preview.sections.some(row => row.heading === "Mentors offering this expertise"), false);
    const none = await run(people.seeker, agent, { skills: "origami" });
    assert.match(none.preview.summary, /^0 people, 0 mentors and 0 open research teams match origami/);

    await assert.rejects(run(admin, agent, { skills: "robotics" }), /unavailable/);
    await assert.rejects(run(principal, agent, { skills: "robotics" }), /unavailable/);
    await assert.rejects(run(other(people.seeker), agent, { skills: "robotics" }), /unavailable/);
    await assert.rejects(run(people.seeker, agent, { skills: "robotics", include_private: true }), /Unrecognized/);
  } finally {
    await owner.query("DELETE FROM mentor_listing WHERE institution_id=$1 AND faculty_id=$2", [f.institution, people.mentor.account]);
    await owner.query("DELETE FROM research_team WHERE institution_id=$1 AND project_id=$2", [f.institution, project]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=$2", [f.institution, project]);
  }
});
