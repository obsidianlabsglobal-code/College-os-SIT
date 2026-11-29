// covers: CR-021
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeChallenge, changeProposal, myProposals, officeChallenges, openChallenges, partners, proposalStateLabel, challengeStateLabel,
  submittedProposals } from "../lib/industry-challenges";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
after(async () => { await Promise.all([owner.end(), db.end()]); });
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id });
const soon = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const audits = async (entity: string) => (await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE entity_id=$1 ORDER BY id", [entity])).rows.map(r => r.action);

async function cleanup(partner: string | undefined) {
  if (!partner) return;
  const challenges = "SELECT id FROM industry_challenge WHERE institution_id=$1 AND partner_id=$2";
  await owner.query(`DELETE FROM challenge_proposal_member WHERE institution_id=$1 AND challenge_id IN (${challenges})`, [f.institution, partner]);
  await owner.query(`DELETE FROM challenge_proposal WHERE institution_id=$1 AND challenge_id IN (${challenges})`, [f.institution, partner]);
  await owner.query("DELETE FROM industry_challenge WHERE institution_id=$1 AND partner_id=$2", [f.institution, partner]);
  await owner.query("DELETE FROM industry_partner WHERE institution_id=$1 AND id=$2", [f.institution, partner]);
}

test("the office publishes an approved brief, a student team proposes, and the office shortlists and selects", async () => {
  const [admin, principal, faculty, student, peer, tenant, tenantAdmin] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"),
    actor("faculty", "faculty"), actor("student", "student"), actor("outsider", "student"), actor("tenant", "student", f.otherInstitution),
    actor("admin", "admin", f.otherInstitution)]);
  const tag = randomUUID().slice(0, 8);
  let partner: string | undefined;
  try {
    partner = await changeChallenge(admin, { operation: "partner-add", name: `Fictional Robotics ${tag}`, note: "Office contact through the placement cell" });
    await assert.rejects(changeChallenge(admin, { operation: "partner-add", name: ` fictional robotics ${tag} ` }), /already recorded/);
    await assert.rejects(async () => changeChallenge(student, { operation: "partner-add", name: "Nope" }), /unavailable/);
    await assert.rejects(async () => changeChallenge(principal, { operation: "partner-add", name: "Nope" }), /unavailable/);
    await assert.rejects(async () => changeChallenge(tenantAdmin, { operation: "partner-add", name: "Nope" }), /unavailable/);
    assert.equal((await partners(principal)).find(p => p.id === partner)?.office_note, "", "the principal does not read office notes");
    assert.equal((await partners(admin)).find(p => p.id === partner)?.office_note, "Office contact through the placement cell");
    assert.deepEqual(await partners(student), []);

    // Validation.
    await assert.rejects(async () => changeChallenge(admin, { operation: "challenge-create", partner, title: "", brief: "x", deadline: soon(5), teamLimit: 2 }));
    await assert.rejects(async () => changeChallenge(admin, { operation: "challenge-create", partner, title: "T", brief: "x", deadline: soon(5), teamLimit: 9 }));
    await assert.rejects(changeChallenge(admin, { operation: "challenge-create", partner, title: "T", brief: "x", deadline: soon(-2), teamLimit: 2 }), /closing date/);
    await assert.rejects(changeChallenge(tenantAdmin, { operation: "challenge-create", partner, title: "T", brief: "x", deadline: soon(5), teamLimit: 2 }), /unavailable/);

    const challenge = await changeChallenge(admin, { operation: "challenge-create", partner, title: `Sort parcels by size ${tag}`,
      brief: "Design a low-cost sorter for small parcels.", department: f.department, deadline: soon(10), teamLimit: "2" });
    const otherDept = await changeChallenge(admin, { operation: "challenge-create", partner, title: `Mechanical brief ${tag}`,
      brief: "Only for mechanical students.", department: f.otherDepartment, deadline: soon(10), teamLimit: 3 });
    // A draft is invisible to students and cannot take proposals.
    assert.equal((await openChallenges(student)).some(c => c.id === challenge), false);
    await assert.rejects(changeProposal(student, { operation: "proposal-start", challenge, title: "Early" }), /not open to you/);
    await changeChallenge(admin, { operation: "challenge-publish", challenge });
    await changeChallenge(admin, { operation: "challenge-publish", challenge: otherDept });
    await assert.rejects(changeChallenge(admin, { operation: "challenge-publish", challenge }), /Only a draft/);

    const visible = (await openChallenges(student)).find(c => c.id === challenge);
    assert.equal(visible?.partner, `Fictional Robotics ${tag}`);
    assert.equal(visible?.department, "Electronics and Communication Engineering");
    assert.equal(JSON.stringify(visible).includes("placement cell"), false, "students never see the partner note");
    assert.equal((await openChallenges(student)).some(c => c.id === otherDept), false, "department-limited briefs show only to that department");
    assert.deepEqual(await openChallenges(tenant), []);
    assert.deepEqual(await openChallenges(faculty), []);
    await assert.rejects(changeProposal(student, { operation: "proposal-start", challenge: otherDept, title: "Not mine" }), /not open to you/);
    await assert.rejects(changeProposal(tenant, { operation: "proposal-start", challenge, title: "Other college" }), /not open to you/);
    await assert.rejects(async () => changeProposal(admin, { operation: "proposal-start", challenge, title: "Office" }), /unavailable/);

    const proposal = await changeProposal(student, { operation: "proposal-start", challenge, title: "Conveyor with a camera" });
    await assert.rejects(changeProposal(student, { operation: "proposal-start", challenge, title: "Second" }), /already belong/);
    const [mine] = (await myProposals(student)).filter(p => p.id === proposal);
    assert.equal(mine.state, "draft");
    assert.equal(mine.lead, true);
    assert.match(mine.join_code!, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.deepEqual(await myProposals(peer).then(rows => rows.filter(p => p.id === proposal)), [], "a classmate cannot read another student's proposal");
    assert.deepEqual(await submittedProposals(admin).then(rows => rows.filter(p => p.id === proposal)), [], "drafts stay with the students");

    // Opt-in teammates use the join code; validation, other colleges and full teams are refused.
    await assert.rejects(async () => changeProposal(peer, { operation: "proposal-join", code: "bad" }));
    await assert.rejects(changeProposal(tenant, { operation: "proposal-join", code: mine.join_code }), /No open proposal/);
    await changeProposal(peer, { operation: "proposal-join", code: mine.join_code!.toLowerCase() });
    await assert.rejects(changeProposal(peer, { operation: "proposal-join", code: mine.join_code }), /already belong to a proposal/);
    const temp = randomUUID();
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [temp, "Fictional third student", `${temp}@nexus.example.invalid`]);
    try {
      await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [f.institution, temp]);
      await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [f.institution, f.offering, temp]);
      await assert.rejects(changeProposal({ ...student, account: temp }, { operation: "proposal-join", code: mine.join_code }), /full/);
    } finally {
      await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2", [f.institution, temp]);
      await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", [f.institution, temp]);
      await owner.query('DELETE FROM "user" WHERE id=$1', [temp]);
    }
    const peerView = (await myProposals(peer)).find(p => p.id === proposal)!;
    assert.deepEqual(peerView.members, ["Asha Sen", "Neel Das"]);
    assert.equal(peerView.lead, false);
    assert.equal(peerView.join_code, null, "only the lead sees the join code");
    await assert.rejects(changeProposal(peer, { operation: "proposal-save", proposal, title: "Mine now", summary: "x", submit: true }), /Only the lead/);
    await changeProposal(peer, { operation: "proposal-leave", proposal });
    assert.equal((await myProposals(peer)).some(p => p.id === proposal), false);
    await changeProposal(peer, { operation: "proposal-join", code: mine.join_code });
    await assert.rejects(changeProposal(student, { operation: "proposal-leave", proposal }), /lead cannot leave/);

    await assert.rejects(changeProposal(student, { operation: "proposal-save", proposal, title: "Conveyor", summary: "", submit: true }), /Write your proposed solution/);
    await changeProposal(student, { operation: "proposal-save", proposal, title: "Conveyor with a camera", summary: "A belt and a phone camera measure each parcel.", submit: false });
    await changeProposal(student, { operation: "proposal-save", proposal, title: "Conveyor with a camera", summary: "A belt and a phone camera measure each parcel.", submit: true });
    await assert.rejects(changeProposal(student, { operation: "proposal-save", proposal, title: "Late edit", summary: "x", submit: false }), /Only a draft/);
    await assert.rejects(changeProposal(peer, { operation: "proposal-leave", proposal }), /before the proposal is submitted/);

    // The office decides; repeated or skipped transitions are refused; students read the outcome.
    const queue = (await submittedProposals(admin)).find(p => p.id === proposal)!;
    assert.equal(queue.state, "submitted");
    assert.deepEqual(queue.members, ["Asha Sen", "Neel Das"]);
    assert.equal("join_code" in queue, false);
    assert.deepEqual(await submittedProposals(principal), []);
    await assert.rejects(changeChallenge(admin, { operation: "proposal-decide", proposal, decision: "selected", note: "Skip" }), /already decided/);
    await assert.rejects(changeChallenge(tenantAdmin, { operation: "proposal-decide", proposal, decision: "shortlisted", note: "x" }), /unavailable/);
    await assert.rejects(async () => changeChallenge(admin, { operation: "proposal-decide", proposal, decision: "shortlisted", note: "" }));
    await changeChallenge(admin, { operation: "proposal-decide", proposal, decision: "shortlisted", note: "Demo on Friday" });
    await changeChallenge(admin, { operation: "proposal-decide", proposal, decision: "selected", note: "The partner will host a pilot" });
    await assert.rejects(changeChallenge(admin, { operation: "proposal-decide", proposal, decision: "not_selected", note: "x" }), /already decided/);
    await assert.rejects(changeProposal(student, { operation: "proposal-withdraw", proposal }), /no longer be withdrawn/);
    const decided = (await myProposals(peer)).find(p => p.id === proposal)!;
    assert.equal(decided.state, "selected");
    assert.equal(decided.decision_note, "The partner will host a pilot");
    assert.equal(proposalStateLabel[decided.state], "Selected");
    assert.equal(proposalStateLabel.not_selected, "Not selected");
    assert.equal((await officeChallenges(admin)).find(c => c.id === challenge)?.proposals, 1);
    assert.equal(challengeStateLabel.draft, "Draft, not visible to students");

    // Withdrawing frees teammates; closing the brief stops new proposals and hides it.
    const second = await changeChallenge(admin, { operation: "challenge-create", partner, title: `Second brief ${tag}`, brief: "Reduce packaging waste.",
      deadline: soon(3), teamLimit: 3 });
    await changeChallenge(admin, { operation: "challenge-publish", challenge: second });
    const draft = await changeProposal(peer, { operation: "proposal-start", challenge: second, title: "Fold-flat boxes" });
    const code = (await myProposals(peer)).find(p => p.id === draft)!.join_code!;
    await changeProposal(student, { operation: "proposal-join", code });
    await changeProposal(peer, { operation: "proposal-withdraw", proposal: draft });
    assert.equal((await myProposals(student)).some(p => p.id === draft), false, "teammates are released when the lead withdraws");
    await changeChallenge(admin, { operation: "challenge-close", challenge: second });
    await assert.rejects(changeChallenge(admin, { operation: "challenge-close", challenge: second }), /Only a published/);
    assert.equal((await openChallenges(student)).some(c => c.id === second), false);
    await assert.rejects(changeProposal(student, { operation: "proposal-start", challenge: second, title: "Too late" }), /closed/);

    assert.deepEqual(await audits(challenge), ["industry.challenge_created", "industry.challenge_published"]);
    assert.deepEqual(await audits(proposal), ["industry.proposal_started", "industry.proposal_joined", "industry.proposal_left", "industry.proposal_joined",
      "industry.proposal_drafted", "industry.proposal_submitted", "industry.proposal_shortlisted", "industry.proposal_selected"]);
    const { rows: [event] } = await owner.query("SELECT * FROM audit_event WHERE entity_id=$1 AND action='industry.proposal_submitted'", [proposal]);
    assert.equal(JSON.stringify(event).includes("phone camera"), false, "audit events carry metadata only");
  } finally {
    await cleanup(partner);
  }
});
