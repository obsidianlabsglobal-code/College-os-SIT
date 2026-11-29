// covers: CR-027
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeChallenge, changeProposal, myProposals } from "../lib/industry-challenges";
import { changeCollaboration, collaborations, kindLabel, myCollaborations, participantStateLabel } from "../lib/industry-collaboration";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
after(async () => { await Promise.all([owner.end(), db.end()]); });
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id });
const soon = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

test("a principal-approved collaboration shares only consented, permitted records and logs every disclosure", async () => {
  const [admin, principal, faculty, student, peer, tenant, tenantPrincipal] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"),
    actor("faculty", "faculty"), actor("student", "student"), actor("outsider", "student"), actor("tenant", "student", f.otherInstitution),
    actor("principal", "principal", f.otherInstitution)]);
  const tag = randomUUID().slice(0, 8);
  let partner: string | undefined, otherPartner: string | undefined;
  try {
    partner = await changeChallenge(admin, { operation: "partner-add", name: `Fictional Grid Labs ${tag}` });
    otherPartner = await changeChallenge(admin, { operation: "partner-add", name: `Fictional Other Works ${tag}` });
    // A selected challenge proposal by two students, to share later.
    const challenge = await changeChallenge(admin, { operation: "challenge-create", partner, title: `Smart meter brief ${tag}`, brief: "Detect meter tampering.",
      deadline: soon(7), teamLimit: 3 });
    await changeChallenge(admin, { operation: "challenge-publish", challenge });
    const proposal = await changeProposal(student, { operation: "proposal-start", challenge, title: `Tamper alarm ${tag}` });
    await changeProposal(peer, { operation: "proposal-join", code: (await myProposals(student)).find(p => p.id === proposal)!.join_code });
    await changeProposal(student, { operation: "proposal-save", proposal, title: `Tamper alarm ${tag}`, summary: "A light sensor in the meter box.", submit: true });
    await changeChallenge(admin, { operation: "proposal-decide", proposal, decision: "shortlisted", note: "Good" });

    // Proposal: protected kinds are refused outright; only the office proposes; validation.
    const base = { operation: "collab-propose", partner, title: `Campus energy pilot ${tag}`, scope: "Students help the partner test meter alarms on campus.", endsOn: soon(30) };
    for (const kind of ["marks", "attendance", "personal_details"])
      await assert.rejects(changeCollaboration(admin, { ...base, kinds: ["project_summary", kind] }), /protected/);
    await assert.rejects(async () => changeCollaboration(admin, { ...base, kinds: ["salary"] }));
    await assert.rejects(async () => changeCollaboration(admin, { ...base, kinds: [] }));
    await assert.rejects(changeCollaboration(admin, { ...base, kinds: ["project_summary"], endsOn: soon(-1) }), /end date/);
    await assert.rejects(async () => changeCollaboration(principal, { ...base, kinds: ["project_summary"] }), /unavailable/);
    await assert.rejects(async () => changeCollaboration(student, { ...base, kinds: ["project_summary"] }), /unavailable/);
    const collab = await changeCollaboration(admin, { ...base, kinds: ["participant_profile", "challenge_proposal", "participant_profile"] });
    const narrow = await changeCollaboration(admin, { ...base, title: `Summary only ${tag}`, kinds: ["project_summary"] });
    const elsewhere = await changeCollaboration(admin, { ...base, partner: otherPartner, title: `Other partner ${tag}`, kinds: ["challenge_proposal"] });
    const row = async (scope: Scope, id: string) => (await collaborations(scope)).find(c => c.id === id);
    assert.deepEqual((await row(admin, collab))?.kinds, ["participant_profile", "challenge_proposal"]);
    assert.equal((await row(principal, collab))?.state, "proposed");
    assert.deepEqual(await collaborations(student), []);
    assert.deepEqual(await collaborations(faculty), []);
    assert.deepEqual(await collaborations(tenantPrincipal), []);

    // Nothing is shared or invited before the principal approves.
    await assert.rejects(changeCollaboration(admin, { operation: "participant-invite", collaboration: collab, email: demoEmail("student") }), /approved, current/);
    await assert.rejects(changeCollaboration(admin, { operation: "share", collaboration: narrow, kind: "project_summary", summary: "Plan" }), /approved and current/);
    await assert.rejects(async () => changeCollaboration(admin, { operation: "collab-decide", collaboration: collab, decision: "approved", note: "x" }), /unavailable/);
    await assert.rejects(changeCollaboration(tenantPrincipal, { operation: "collab-decide", collaboration: collab, decision: "approved", note: "x" }), /unavailable/);
    await changeCollaboration(principal, { operation: "collab-decide", collaboration: collab, decision: "approved", note: "Scope is limited to the pilot." });
    await changeCollaboration(principal, { operation: "collab-decide", collaboration: narrow, decision: "approved", note: "Fine" });
    await changeCollaboration(principal, { operation: "collab-decide", collaboration: elsewhere, decision: "approved", note: "Fine" });
    await assert.rejects(changeCollaboration(principal, { operation: "collab-decide", collaboration: collab, decision: "declined", note: "x" }), /already decided/);

    // Participants join only with consent.
    await assert.rejects(changeCollaboration(admin, { operation: "participant-invite", collaboration: collab, email: demoEmail("faculty") }), /No current student/);
    await assert.rejects(changeCollaboration(admin, { operation: "participant-invite", collaboration: collab, email: demoEmail("tenant") }), /No current student/);
    await changeCollaboration(admin, { operation: "participant-invite", collaboration: collab, email: demoEmail("student").toUpperCase() });
    await changeCollaboration(admin, { operation: "participant-invite", collaboration: collab, email: demoEmail("outsider") });
    await assert.rejects(changeCollaboration(admin, { operation: "participant-invite", collaboration: collab, email: demoEmail("student") }), /already invited/);
    const invited = (await myCollaborations(student)).find(c => c.id === collab)!;
    assert.equal(invited.my_state, "invited");
    assert.equal(invited.partner, `Fictional Grid Labs ${tag}`);
    assert.deepEqual(await myCollaborations(tenant), []);

    // The disclosure check: unconsented, unpermitted, protected and mismatched records are refused.
    const share = (extra: object) => changeCollaboration(admin, { operation: "share", collaboration: collab, summary: "Name and department for the pilot roster.", ...extra });
    await assert.rejects(share({ kind: "participant_profile", student: student.account }), /not consented/);
    await assert.rejects(share({ kind: "marks", student: student.account }), /protected/);
    await assert.rejects(share({ kind: "attendance", student: student.account }), /protected/);
    await assert.rejects(share({ kind: "project_summary" }), /not approved to share/);
    await assert.rejects(async () => share({ kind: "transcript", student: student.account }));
    await changeCollaboration(student, { operation: "participant-respond", collaboration: collab, consent: true });
    await assert.rejects(changeCollaboration(student, { operation: "participant-respond", collaboration: collab, consent: true }), /no invitation waiting/);
    await assert.rejects(share({ kind: "participant_profile", student: student.account, summary: "Name, department and CGPA 8.1" }), /without marks/);
    await assert.rejects(share({ kind: "participant_profile", student: peer.account }), /not consented/);
    await assert.rejects(share({ kind: "participant_profile" }), /Choose the participant/);
    const profileShare = await share({ kind: "participant_profile", student: student.account });

    await assert.rejects(share({ kind: "challenge_proposal", proposal }), /Only a selected proposal/);
    await changeChallenge(admin, { operation: "proposal-decide", proposal, decision: "selected", note: "Pilot" });
    await assert.rejects(share({ kind: "challenge_proposal", proposal }), /Every member/, "the teammate has not consented yet");
    await assert.rejects(changeCollaboration(admin, { operation: "share", collaboration: elsewhere, kind: "challenge_proposal", proposal, summary: "Proposal" }),
      /this partner's brief/);
    await changeCollaboration(peer, { operation: "participant-respond", collaboration: collab, consent: true });
    await share({ kind: "challenge_proposal", proposal, summary: "Title and solution summary of the selected proposal." });
    await changeCollaboration(admin, { operation: "share", collaboration: narrow, kind: "project_summary", summary: "Pilot plan and timeline." });
    await assert.rejects(changeCollaboration(admin, { operation: "share", collaboration: narrow, kind: "project_summary", student: student.account, summary: "Plan" }), /cannot name/);

    // Withdrawal stops further disclosures about that student; the log keeps what was already shared.
    await changeCollaboration(peer, { operation: "participant-withdraw", collaboration: collab });
    await assert.rejects(changeCollaboration(peer, { operation: "participant-withdraw", collaboration: collab }), /not taking part/);
    await assert.rejects(share({ kind: "participant_profile", student: peer.account }), /withdrew consent/);
    await assert.rejects(share({ kind: "challenge_proposal", proposal }), /Every member/);
    const office = (await row(admin, collab))!;
    assert.deepEqual(office.participants.map(p => [p.name, p.state]), [["Asha Sen", "consented"], ["Neel Das", "withdrawn"]]);
    assert.deepEqual(office.shares.map(s => [s.kind, s.about]), [["challenge_proposal", `Tamper alarm ${tag}`], ["participant_profile", "Asha Sen"]]);
    assert.equal(participantStateLabel.withdrawn, "Withdrew consent");
    assert.equal(kindLabel.participant_profile, "Participant name and department");
    // Each student sees only what was shared about them or their proposal.
    assert.deepEqual((await myCollaborations(student)).find(c => c.id === collab)!.shares.map(s => s.kind), ["challenge_proposal", "participant_profile"]);
    assert.deepEqual((await myCollaborations(peer)).find(c => c.id === collab)!.shares.map(s => s.kind), ["challenge_proposal"]);
    assert.equal((await myCollaborations(student)).some(c => c.id === narrow), false);

    // The log is append-only for the app, and closing ends sharing.
    const app = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await assert.rejects(app.query("UPDATE industry_collaboration_share SET summary='changed' WHERE institution_id=$1 AND id=$2", [f.institution, profileShare]), /permission denied/);
      await assert.rejects(app.query("DELETE FROM industry_collaboration_share WHERE institution_id=$1 AND id=$2", [f.institution, profileShare]), /permission denied/);
      await assert.rejects(app.query("INSERT INTO industry_collaboration_share (institution_id,collaboration_id,kind,summary,shared_by) VALUES ($1,$2,'marks','x',$3)",
        [f.institution, collab, admin.account]), /check constraint/);
    } finally { await app.end(); }
    await assert.rejects(async () => changeCollaboration(principal, { operation: "collab-close", collaboration: collab }), /unavailable/);
    await changeCollaboration(admin, { operation: "collab-close", collaboration: collab });
    await assert.rejects(share({ kind: "participant_profile", student: student.account }), /approved and current/);
    await assert.rejects(changeCollaboration(admin, { operation: "collab-close", collaboration: collab }), /Only an approved/);

    const { rows } = await owner.query<{ action: string; subject_id: string | null }>(
      "SELECT action,subject_id FROM audit_event WHERE entity_id=$1 ORDER BY id", [collab]);
    assert.deepEqual(rows.map(r => r.action), ["collaboration.proposed", "collaboration.approved", "collaboration.invited", "collaboration.invited",
      "collaboration.participant_consented", "collaboration.participant_consented", "collaboration.participant_withdrawn", "collaboration.closed"]);
    const { rows: [shared] } = await owner.query("SELECT * FROM audit_event WHERE entity_id=$1", [profileShare]);
    assert.equal(shared.action, "collaboration.shared_participant_profile");
    assert.equal(shared.subject_id, student.account);
    assert.equal(JSON.stringify(shared).includes("pilot roster"), false, "audit events carry metadata only");
  } finally {
    for (const id of [partner, otherPartner].filter(Boolean)) {
      const collabs = "SELECT id FROM industry_collaboration WHERE institution_id=$1 AND partner_id=$2";
      await owner.query(`DELETE FROM industry_collaboration_share WHERE institution_id=$1 AND collaboration_id IN (${collabs})`, [f.institution, id]);
      await owner.query(`DELETE FROM collaboration_participant WHERE institution_id=$1 AND collaboration_id IN (${collabs})`, [f.institution, id]);
      await owner.query("DELETE FROM industry_collaboration WHERE institution_id=$1 AND partner_id=$2", [f.institution, id]);
      const challenges = "SELECT id FROM industry_challenge WHERE institution_id=$1 AND partner_id=$2";
      await owner.query(`DELETE FROM challenge_proposal_member WHERE institution_id=$1 AND challenge_id IN (${challenges})`, [f.institution, id]);
      await owner.query(`DELETE FROM challenge_proposal WHERE institution_id=$1 AND challenge_id IN (${challenges})`, [f.institution, id]);
      await owner.query("DELETE FROM industry_challenge WHERE institution_id=$1 AND partner_id=$2", [f.institution, id]);
      await owner.query("DELETE FROM industry_partner WHERE institution_id=$1 AND id=$2", [f.institution, id]);
    }
  }
});
