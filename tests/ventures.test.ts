// covers: CR-022, CR-023
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { changeIdea, changeIncubation, ideaChecks, ventureIdeas, applicationLabel, milestoneLabel } from "../lib/ventures";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = "Fictional venture " + randomUUID().slice(0, 8);
const created: string[] = [];
const projects: string[] = [];
const mentorships: string[] = [];

after(async () => {
  try {
    await owner.query(`DELETE FROM incubation_event WHERE institution_id=$1 AND application_id IN
      (SELECT id FROM incubation_application WHERE institution_id=$1 AND idea_id=ANY($2::uuid[]))`, [f.institution, created]);
    await owner.query(`DELETE FROM incubation_milestone WHERE institution_id=$1 AND application_id IN
      (SELECT id FROM incubation_application WHERE institution_id=$1 AND idea_id=ANY($2::uuid[]))`, [f.institution, created]);
    await owner.query("DELETE FROM incubation_application WHERE institution_id=$1 AND idea_id=ANY($2::uuid[])", [f.institution, created]);
    await owner.query("DELETE FROM startup_idea_member WHERE institution_id=$1 AND idea_id=ANY($2::uuid[])", [f.institution, created]);
    await owner.query("DELETE FROM startup_idea WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, created]);
    await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, mentorships]);
    await owner.query("DELETE FROM research_team_member WHERE institution_id=$1 AND project_id=ANY($2::uuid[])", [f.institution, projects]);
    await owner.query("DELETE FROM research_team WHERE institution_id=$1 AND project_id=ANY($2::uuid[])", [f.institution, projects]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, projects]);
  } finally { await Promise.all([owner.end(), db.end()]); }
});

const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});
const people = async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  const [student, peer, faculty, otherFaculty, admin, principal, hod, tenant] = await Promise.all([
    actor("student", "student"), actor("outsider", "student"), actor("faculty", "faculty"), actor("replacement", "faculty"),
    actor("admin", "admin"), actor("principal", "principal"), actor("hod", "hod"), actor("tenant", "student", f.otherInstitution)]);
  return { student, peer, faculty, otherFaculty, admin, principal, hod, tenant };
};
const one = async (scope: Scope, idea: string) => (await ventureIdeas(scope, [idea]))[0];
const actions = async (entity: string) => (await owner.query<{ action: string }>(
  "SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [f.institution, entity])).rows.map(r => r.action);
const answers = { resources_used: "no", resources_note: "", funding_used: "yes", funding_note: "A fictional department seed grant",
  project_linked: "no", project: "" };

test("a startup idea stays private to accepted co-founders and is shared only by explicit, revocable choice", async () => {
  const p = await people();
  const idea = await changeIdea(p.student, { operation: "create", title: tag + " sensor kit", summary: "A low-cost fictional soil sensor." }) as string;
  created.push(idea);

  // Nothing is public by default: no other student, teacher, office, principal, department head or other college can read it.
  const mine = await one(p.student, idea);
  assert.equal(mine.access, "owner");
  assert.equal(mine.share_mentor || mine.share_incubation, false);
  assert.deepEqual(mine.checks, [
    "Say whether college labs, equipment or other college resources were used.",
    "Say whether any college or grant funding was used.",
    "Say whether this idea comes from a faculty research project.",
    `${mine.members[0].name} has not described their contribution.`]);
  for (const other of [p.peer, p.faculty, p.admin, p.principal, p.hod, p.tenant, { ...p.student, institution: f.otherInstitution }, { ...p.student, role: "faculty" as const }])
    assert.deepEqual(await ventureIdeas(other, [idea]), []);

  // Validation rejects bad input before any write.
  await assert.rejects(changeIdea(p.student, { operation: "create", title: " ", summary: "x" }), ZodError);
  await assert.rejects(changeIdea(p.student, { operation: "create", title: "t", summary: "x".repeat(3001) }), ZodError);
  await assert.rejects(changeIdea(p.student, { operation: "edit", idea, revision: 1, title: "t", summary: "s", ...answers, resources_used: "maybe" }), ZodError);
  await assert.rejects(changeIdea(p.student, { operation: "invite", idea, email: "not an email" }), ZodError);
  await assert.rejects(changeIdea(p.admin, { operation: "create", title: "t", summary: "s" }), /unavailable/);

  // Co-founders must accept. Invitees see only the title and who invited them.
  await assert.rejects(changeIdea(p.student, { operation: "invite", idea, email: "nobody@nexus.example.invalid" }), /No current student or teacher/);
  await assert.rejects(changeIdea(p.student, { operation: "invite", idea, email: demoEmail("tenant") }), /No current student or teacher/);
  await assert.rejects(changeIdea(p.student, { operation: "invite", idea, email: demoEmail("student") }), /already the owner/);
  await changeIdea(p.student, { operation: "invite", idea, email: demoEmail("outsider").toUpperCase() });
  await assert.rejects(changeIdea(p.student, { operation: "invite", idea, email: demoEmail("outsider") }), /already on this idea/);
  const invited = await one(p.peer, idea);
  assert.equal(invited.access, "invited");
  assert.equal(invited.summary, null);
  assert.deepEqual(invited.members.map(m => m.owner), [true]);
  await assert.rejects(changeIdea(p.peer, { operation: "contribute", idea, contribution: "Wiring" }), /unavailable/);
  assert.ok((await one(p.student, idea)).checks.some(c => c.endsWith("has not accepted the co-founder invitation yet.")));
  await changeIdea(p.peer, { operation: "respond", idea, accept: "true" });
  await assert.rejects(changeIdea(p.peer, { operation: "respond", idea, accept: "true" }), /already answered/);
  assert.equal((await one(p.peer, idea)).access, "founder");
  await assert.rejects(changeIdea(p.peer, { operation: "edit", idea, revision: 1, title: "t", summary: "s", ...answers }), /unavailable/);
  await assert.rejects(changeIdea(p.peer, { operation: "share", idea, mentor: "", incubation: "on" }), /unavailable/);

  // The ownership declaration: stale edits are refused and partial answers are flagged in plain words.
  await assert.rejects(changeIdea(p.student, { operation: "edit", idea, revision: 9, title: "t", summary: "s", ...answers }), /changed since you opened it/);
  await changeIdea(p.student, { operation: "edit", idea, revision: 1, title: tag + " sensor kit", summary: "Updated fictional summary.",
    ...answers, resources_used: "yes", resources_note: " ", project_linked: "yes" });
  let view = await one(p.student, idea);
  assert.equal(view.revision, 2);
  assert.deepEqual(view.checks.slice(0, 2), ["Describe which college resources were used.", "Choose the faculty research project it comes from."]);
  assert.equal(view.checks.length, 4);

  // A faculty project link must be a project the owner is actually on.
  const project = randomUUID();
  projects.push(project);
  await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state)
    VALUES($1,$2,$3,$4,$5,'Fictional notes','approved')`, [f.institution, project, f.department, p.faculty.account, tag + " project"]);
  await assert.rejects(changeIdea(p.student, { operation: "edit", idea, revision: 2, title: "t", summary: "s", ...answers, project_linked: "yes", project }),
    /research project you lead or are a team member of/);
  await owner.query("INSERT INTO research_team(institution_id,project_id,title,capacity) VALUES($1,$2,'Fictional team',4)", [f.institution, project]);
  await owner.query("INSERT INTO research_team_member(institution_id,project_id,student_id) VALUES($1,$2,$3)", [f.institution, project, p.student.account]);
  await changeIdea(p.student, { operation: "edit", idea, revision: 2, title: tag + " sensor kit", summary: "Updated fictional summary.",
    ...answers, resources_used: "yes", resources_note: "Electronics lab soldering bench", project_linked: "yes", project });
  await changeIdea(p.student, { operation: "contribute", idea, contribution: "Original concept and firmware" });
  await changeIdea(p.peer, { operation: "contribute", idea, contribution: "Enclosure design" });
  view = await one(p.student, idea);
  assert.deepEqual(view.checks, []);
  assert.equal(view.project_title, tag + " project");
  assert.deepEqual(view.members.map(m => m.contribution), ["Original concept and firmware", "Enclosure design"]);
  assert.deepEqual((await one(p.peer, idea)).members.length, 2);

  // Sharing with a mentor needs an active assigned mentor; ending the assignment or revoking the share ends access.
  await assert.rejects(changeIdea(p.student, { operation: "share", idea, mentor: "on", incubation: "" }), /do not have an assigned mentor/);
  // The demo student has no seeded mentor; the test assigns the demo teacher and removes the assignment afterwards.
  const { rows: [assignment] } = await owner.query<{ id: string }>(`INSERT INTO mentor_assignment(institution_id,mentor_id,student_id,assigned_by)
    VALUES($1,$2,$3,$4) RETURNING id`, [f.institution, p.faculty.account, p.student.account, p.admin.account]);
  mentorships.push(assignment.id);
  await changeIdea(p.student, { operation: "share", idea, mentor: "on", incubation: "" });
  const mentorView = await one(p.faculty, idea);
  assert.equal(mentorView.access, "mentor");
  assert.equal(mentorView.summary, "Updated fictional summary.");
  assert.equal(mentorView.application, null);
  for (const other of [p.otherFaculty, p.admin, p.principal, p.hod]) assert.deepEqual(await ventureIdeas(other, [idea]), []);
  await owner.query("UPDATE mentor_assignment SET ended_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [f.institution, assignment.id]);
  assert.deepEqual(await ventureIdeas(p.faculty, [idea]), []);
  await owner.query("UPDATE mentor_assignment SET ended_at=NULL WHERE institution_id=$1 AND id=$2", [f.institution, assignment.id]);
  assert.equal((await one(p.faculty, idea)).access, "mentor");
  await changeIdea(p.student, { operation: "share", idea, mentor: "", incubation: "" });
  assert.deepEqual(await ventureIdeas(p.faculty, [idea]), []);

  // A co-founder may leave; the owner may remove one. Either ends their access.
  await changeIdea(p.peer, { operation: "leave", idea });
  assert.deepEqual(await ventureIdeas(p.peer, [idea]), []);
  await assert.rejects(changeIdea(p.peer, { operation: "leave", idea }), /unavailable/);
  await assert.rejects(changeIdea(p.student, { operation: "leave", idea }), /owner cannot leave/);
  await changeIdea(p.student, { operation: "invite", idea, email: demoEmail("faculty") });
  await changeIdea(p.student, { operation: "remove", idea, account: p.faculty.account });
  assert.deepEqual(await ventureIdeas(p.faculty, [idea]), []);
  await assert.rejects(changeIdea(p.student, { operation: "remove", idea, account: p.faculty.account }), /unavailable/);

  assert.deepEqual(await actions(idea), ["idea.created", "idea.cofounder_invited", "idea.invitation_accepted", "idea.updated", "idea.updated",
    "idea.contribution_recorded", "idea.contribution_recorded", "idea.sharing_changed", "idea.sharing_changed", "idea.cofounder_left",
    "idea.cofounder_invited", "idea.cofounder_removed"]);
  // The pure check function speaks in plain words.
  assert.deepEqual(ideaChecks({ resources_used: false, resources_note: null, funding_used: false, funding_note: null, project_linked: false, project_id: null },
    [{ account_id: "x", name: "Asha", owner: true, accepted: true, contribution: null }]), ["Asha has not described their contribution."]);
});

test("incubation applications move through explicit, reasoned and audited transitions with founder-visible milestones", async () => {
  const p = await people();
  const idea = await changeIdea(p.student, { operation: "create", title: tag + " water filter", summary: "A fictional low-cost filter." }) as string;
  const unfinished = await changeIdea(p.student, { operation: "create", title: tag + " unfinished", summary: "Fictional." }) as string;
  created.push(idea, unfinished);
  await changeIdea(p.student, { operation: "edit", idea, revision: 1, title: tag + " water filter", summary: "A fictional low-cost filter.", ...answers });
  await changeIdea(p.student, { operation: "contribute", idea, contribution: "Prototype and testing" });
  await changeIdea(p.student, { operation: "invite", idea, email: demoEmail("outsider") });
  await changeIdea(p.peer, { operation: "respond", idea, accept: "true" });
  await changeIdea(p.peer, { operation: "contribute", idea, contribution: "Field survey" });

  // Applying requires an explicit share with the incubation cell and a complete declaration.
  await assert.rejects(changeIncubation(p.student, { operation: "submit", idea, pitch: "We ask for lab time." }), /Share the idea with the incubation cell/);
  assert.deepEqual(await ventureIdeas(p.admin, [idea]), []);
  await changeIdea(p.student, { operation: "share", idea, mentor: "", incubation: "on" });
  await changeIdea(p.student, { operation: "share", idea: unfinished, mentor: "", incubation: "on" });
  await assert.rejects(changeIncubation(p.student, { operation: "submit", idea: unfinished, pitch: "Please." }), /Complete the ownership declaration first: Say whether college labs/);
  await assert.rejects(changeIncubation(p.peer, { operation: "submit", idea, pitch: "Not the owner." }), /unavailable/);
  await assert.rejects(changeIncubation(p.student, { operation: "submit", idea, pitch: "" }), ZodError);
  const application = await changeIncubation(p.student, { operation: "submit", idea, pitch: "We ask for lab time and a mentor." }) as string;
  await assert.rejects(changeIncubation(p.student, { operation: "submit", idea, pitch: "Again." }), /already has an open incubation application/);

  // Office and principal (the incubation cell) can read shared ideas; teachers, department heads and other colleges cannot.
  for (const reviewer of [p.admin, p.principal]) {
    const seen = await one(reviewer, idea);
    assert.equal(seen.access, "cell");
    assert.equal(seen.application?.state, "submitted");
    assert.equal(seen.members.length, 2);
  }
  for (const other of [p.faculty, p.otherFaculty, p.hod, p.tenant, { ...p.admin, institution: f.otherInstitution }])
    assert.deepEqual(await ventureIdeas(other, [idea]), []);

  // While an application is open, the founders, declaration and incubation share are frozen.
  await assert.rejects(changeIdea(p.student, { operation: "share", idea, mentor: "", incubation: "" }), /Withdraw the incubation application/);
  await assert.rejects(changeIdea(p.student, { operation: "edit", idea, revision: 4, title: "t", summary: "s", ...answers }), /Withdraw the incubation application/);
  await assert.rejects(changeIdea(p.student, { operation: "invite", idea, email: demoEmail("faculty") }), /Withdraw the incubation application/);

  // Only the cell decides, from the current revision, with a reason.
  for (const wrong of [p.student, p.faculty, p.hod, { ...p.admin, institution: f.otherInstitution }])
    await assert.rejects(changeIncubation(wrong, { operation: "review", application, revision: 1 }), /unavailable/);
  await assert.rejects(changeIncubation(p.admin, { operation: "review", application, revision: 2 }), /changed since you opened it/);
  await changeIncubation(p.admin, { operation: "review", application, revision: 1 });
  await assert.rejects(changeIncubation(p.admin, { operation: "review", application, revision: 2 }), /Only a newly submitted application/);
  await assert.rejects(changeIncubation(p.principal, { operation: "decide", application, revision: 2, decision: "accepted", reason: " " }), ZodError);
  await assert.rejects(changeIncubation(p.principal, { operation: "decide", application, revision: 2, decision: "admitted", reason: "x" }), ZodError);
  await assert.rejects(changeIncubation(p.admin, { operation: "milestone", application, title: "Too early", due: "2027-01-15" }), /only to an accepted venture/);
  await changeIncubation(p.principal, { operation: "decide", application, revision: 2, decision: "accepted", reason: "Clear need and a tested prototype." });
  await assert.rejects(changeIncubation(p.admin, { operation: "decide", application, revision: 3, decision: "declined", reason: "Changed mind" }), /already has a decision/);

  // Milestones: the cell sets them, founders send evidence, the cell reviews it. Nothing is marked met automatically.
  await assert.rejects(changeIncubation(p.student, { operation: "milestone", application, title: "Self-set", due: "2027-01-15" }), /unavailable/);
  await assert.rejects(changeIncubation(p.admin, { operation: "milestone", application, title: "Bad date", due: "15/01/2027" }), ZodError);
  const late = await changeIncubation(p.admin, { operation: "milestone", application, title: "Customer interviews", due: "2020-01-10" }) as string;
  const pilot = await changeIncubation(p.admin, { operation: "milestone", application, title: "Pilot with ten households", due: "2099-03-01" }) as string;
  await assert.rejects(changeIncubation(p.faculty, { operation: "evidence", milestone: late, revision: 1, evidence: "Not a founder" }), /unavailable/);
  await assert.rejects(changeIncubation(p.admin, { operation: "assess", milestone: late, revision: 1, outcome: "met", note: "No evidence yet" }), /Only milestones with evidence/);
  await changeIncubation(p.peer, { operation: "evidence", milestone: late, revision: 1, evidence: "Twelve fictional interview notes." });
  await assert.rejects(changeIncubation(p.admin, { operation: "assess", milestone: late, revision: 1, outcome: "met", note: "Stale" }), /changed since you opened it/);
  await changeIncubation(p.admin, { operation: "assess", milestone: late, revision: 2, outcome: "open", note: "Add a summary of findings." });
  await changeIncubation(p.student, { operation: "evidence", milestone: late, revision: 3, evidence: "Notes plus a one-page summary." });
  await changeIncubation(p.principal, { operation: "assess", milestone: late, revision: 4, outcome: "met", note: "Good summary." });
  await assert.rejects(changeIncubation(p.student, { operation: "evidence", milestone: late, revision: 5, evidence: "More" }), /already met/);

  const founderView = await one(p.peer, idea);
  assert.equal(founderView.application?.state, "accepted");
  assert.equal(applicationLabel[founderView.application!.state], "Accepted into incubation");
  assert.deepEqual(founderView.application?.events.map(e => [e.state, e.reason]),
    [["submitted", null], ["under_review", null], ["accepted", "Clear need and a tested prototype."]]);
  assert.deepEqual(founderView.application?.milestones.map(m => [m.title, m.state, m.overdue, m.review_note]),
    [["Customer interviews", "met", false, "Good summary."], ["Pilot with ten households", "open", false, null]]);
  assert.equal(milestoneLabel.submitted, "Evidence sent");
  assert.equal((await one(p.admin, idea)).application?.milestones[0].due_on, "10 Jan 2020");
  void pilot;

  // An overdue open milestone is flagged.
  const overdue = await changeIncubation(p.admin, { operation: "milestone", application, title: "Late report", due: "2021-05-05" }) as string;
  assert.equal((await one(p.student, idea)).application?.milestones.find(m => m.id === overdue)?.overdue, true);

  // The owner withdraws; the share can then be revoked and the cell loses access entirely.
  await assert.rejects(changeIncubation(p.peer, { operation: "withdraw", application }), /unavailable/);
  await changeIncubation(p.student, { operation: "withdraw", application });
  await assert.rejects(changeIncubation(p.student, { operation: "withdraw", application }), /already closed/);
  await assert.rejects(changeIncubation(p.peer, { operation: "evidence", milestone: pilot, revision: 1, evidence: "After withdrawal" }), /unavailable/);
  await changeIdea(p.student, { operation: "share", idea, mentor: "", incubation: "" });
  assert.deepEqual(await ventureIdeas(p.admin, [idea]), []);
  const closed = await one(p.student, idea);
  assert.equal(closed.application, null);
  assert.deepEqual(closed.past.map(a => a.state), ["withdrawn"]);

  assert.deepEqual(await actions(application), ["incubation.submitted", "incubation.review", "incubation.accepted", "incubation.withdraw"]);
  assert.deepEqual(await actions(late), ["incubation.milestone_added", "incubation.milestone_evidence", "incubation.milestone_open",
    "incubation.milestone_evidence", "incubation.milestone_met"]);
  const events = (await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM incubation_event WHERE institution_id=$1 AND application_id=$2",
    [f.institution, application])).rows[0].n;
  assert.equal(events, 4);
});
