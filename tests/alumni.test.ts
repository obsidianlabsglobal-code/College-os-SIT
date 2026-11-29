// covers: CR-026
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { alumniOffers, alumniRecords, alumniRequests, alumniRequestLabel, changeAlumni, changeAlumniRequest } from "../lib/alumni";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
after(async () => { await Promise.all([owner.end(), db.end()]); });
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id });
const today = new Date().toISOString().slice(0, 10);
const audits = async (entity: string) => (await owner.query<{ action: string; subject_id: string | null }>(
  "SELECT action,subject_id FROM audit_event WHERE entity_id=$1 ORDER BY id", [entity])).rows;

test("the office records consenting alumni, approves offers and pairings, and contact details follow consent", async () => {
  const [admin, principal, faculty, student, peer, tenant, tenantAdmin] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"),
    actor("faculty", "faculty"), actor("student", "student"), actor("outsider", "student"), actor("tenant", "student", f.otherInstitution),
    actor("admin", "admin", f.otherInstitution)]);
  const tag = randomUUID().slice(0, 8);
  const ids: string[] = [];
  try {
    // Validation and consent rules on the record itself.
    await assert.rejects(async () => changeAlumni(admin, { operation: "alumni-add", name: "A", batch: 1800, areas: "x" }));
    await assert.rejects(async () => changeAlumni(admin, { operation: "alumni-add", name: "A", batch: 2020, areas: "x", email: "not-an-email" }));
    await assert.rejects(changeAlumni(admin, { operation: "alumni-add", name: "A", batch: 2020, areas: "x", consentShareEmail: "on", email: "a@example.org" }), /consent to be contacted/);
    await assert.rejects(changeAlumni(admin, { operation: "alumni-add", name: "A", batch: 2020, areas: "x", consentContact: "on" }), /date the alum gave consent/);
    await assert.rejects(changeAlumni(admin, { operation: "alumni-add", name: "A", batch: 2020, areas: "x", consentContact: "on", consentOn: "2999-01-01" }), /future/);
    await assert.rejects(async () => changeAlumni(student, { operation: "alumni-add", name: "A", batch: 2020, areas: "x" }), /unavailable/);
    await assert.rejects(changeAlumni(tenantAdmin, { operation: "alumni-add", name: "A", batch: 2020, areas: "x" }), /unavailable/);

    const sharing = await changeAlumni(admin, { operation: "alumni-add", name: `Fictional Kavya ${tag}`, batch: "2016", areas: "Embedded systems, careers in chip design",
      email: `kavya-${tag}@alumni.example.org`, consentContact: "on", consentShareEmail: "on", consentOn: today });
    const private_ = await changeAlumni(admin, { operation: "alumni-add", name: `Fictional Arjun ${tag}`, batch: 2012, areas: "Power electronics",
      email: `arjun-${tag}@alumni.example.org`, consentContact: "on", consentOn: today });
    const noConsent = await changeAlumni(admin, { operation: "alumni-add", name: `Fictional Meera ${tag}`, batch: 2010, areas: "Signal processing" });
    ids.push(sharing, private_, noConsent);
    await assert.rejects(changeAlumni(admin, { operation: "offer-create", alumni: noConsent, kind: "mentoring", title: "T", summary: "S", capacity: 1 }), /agreed to be contacted/);
    await assert.rejects(async () => changeAlumni(admin, { operation: "offer-create", alumni: sharing, kind: "lecture", title: "T", summary: "S", capacity: 1 }));
    await assert.rejects(async () => changeAlumni(admin, { operation: "offer-create", alumni: sharing, kind: "project", title: "T", summary: "S", capacity: 0 }));

    const mentoring = await changeAlumni(admin, { operation: "offer-create", alumni: sharing, kind: "mentoring", title: `Chip design careers ${tag}`,
      summary: "Four monthly calls about first jobs in chip design.", capacity: "1" });
    const project = await changeAlumni(admin, { operation: "offer-create", alumni: private_, kind: "project", title: `Inverter test rig ${tag}`,
      summary: "Build a small test rig with the alum's team.", capacity: 2 });
    const mine = async (scope: Scope) => (await alumniOffers(scope)).filter(o => o.id === mentoring || o.id === project);
    assert.deepEqual(await mine(student), [], "draft offers are not listed for students");
    await assert.rejects(changeAlumniRequest(student, { operation: "request", offer: mentoring, note: "Interested" }), /closed or unavailable/);
    await changeAlumni(admin, { operation: "offer-approve", offer: mentoring });
    await changeAlumni(admin, { operation: "offer-approve", offer: project });
    await assert.rejects(changeAlumni(admin, { operation: "offer-approve", offer: mentoring }), /Only a draft/);

    const listed = await mine(student);
    assert.equal(listed.length, 2);
    for (const offer of listed) {
      assert.equal(offer.email, null, "no contact details before an approved pairing");
      assert.equal(JSON.stringify(offer).includes("alumni.example.org"), false);
    }
    assert.equal(listed.find(o => o.id === mentoring)?.alum, `Fictional Kavya ${tag}`);
    assert.equal(listed.find(o => o.id === mentoring)?.batch, 2016);
    assert.deepEqual(await alumniOffers(tenant), []);
    assert.deepEqual(await alumniOffers(faculty), []);
    assert.deepEqual(await alumniRecords(student), []);
    assert.deepEqual(await alumniRecords(principal), []);
    assert.deepEqual(await alumniRequests(student), []);

    // Students request; the office approves or declines; capacity and repeated decisions are enforced.
    await assert.rejects(async () => changeAlumniRequest(student, { operation: "request", offer: mentoring, note: "" }));
    await assert.rejects(changeAlumniRequest(tenant, { operation: "request", offer: mentoring, note: "Other college" }), /closed or unavailable/);
    await assert.rejects(async () => changeAlumniRequest(admin, { operation: "request", offer: mentoring, note: "Office" }), /unavailable/);
    await changeAlumniRequest(student, { operation: "request", offer: mentoring, note: "I want to work on processor verification." });
    await changeAlumniRequest(peer, { operation: "request", offer: mentoring, note: "I am curious about layout jobs." });
    await assert.rejects(changeAlumniRequest(student, { operation: "request", offer: mentoring, note: "Again" }), /already asked/);
    const waiting = (await alumniRequests(admin)).filter(r => r.offer_id === mentoring);
    assert.deepEqual(waiting.map(r => [r.student, r.state]), [["Asha Sen", "requested"], ["Neel Das", "requested"]]);
    assert.equal((await mine(peer)).find(o => o.id === mentoring)?.my_state, "requested");
    assert.equal(JSON.stringify(await alumniOffers(peer)).includes("processor verification"), false, "students never read each other's requests");

    await assert.rejects(changeAlumni(tenantAdmin, { operation: "request-decide", offer: mentoring, student: student.account, decision: "approved", note: "x" }), /unavailable/);
    await changeAlumni(admin, { operation: "request-decide", offer: mentoring, student: student.account, decision: "approved", note: "First call next week" });
    await assert.rejects(changeAlumni(admin, { operation: "request-decide", offer: mentoring, student: student.account, decision: "declined", note: "x" }), /already decided/);
    await assert.rejects(changeAlumni(admin, { operation: "request-decide", offer: mentoring, student: peer.account, decision: "approved", note: "x" }), /All places/);
    await changeAlumni(admin, { operation: "request-decide", offer: mentoring, student: peer.account, decision: "declined", note: "Only one place this term" });

    const approved = (await mine(student)).find(o => o.id === mentoring)!;
    assert.equal(approved.my_state, "approved");
    assert.equal(approved.email, `kavya-${tag}@alumni.example.org`, "the paired student sees the email the alum agreed to share");
    assert.equal(approved.places_left, 0);
    assert.equal(alumniRequestLabel[approved.my_state!], "Pairing approved");
    const declined = (await mine(peer)).find(o => o.id === mentoring)!;
    assert.equal(declined.email, null);
    assert.equal(declined.decision_note, "Only one place this term");

    // An approved pairing with an alum who did not agree to share their email reveals no contact details.
    await changeAlumniRequest(peer, { operation: "request", offer: project, note: "I built a buck converter." });
    await changeAlumni(admin, { operation: "request-decide", offer: project, student: peer.account, decision: "approved", note: "The office will introduce you" });
    assert.equal((await mine(peer)).find(o => o.id === project)?.email, null);

    // Withdrawal and re-request.
    await changeAlumniRequest(peer, { operation: "request-withdraw", offer: project });
    await assert.rejects(changeAlumniRequest(peer, { operation: "request-withdraw", offer: project }), /no longer be withdrawn/);
    await changeAlumniRequest(peer, { operation: "request", offer: project, note: "Asking again after exams." });
    assert.equal((await mine(peer)).find(o => o.id === project)?.my_state, "requested");

    // Withdrawn consent closes offers, declines waiting requests and hides the email from the paired student.
    await assert.rejects(changeAlumni(admin, { operation: "alumni-withdraw-consent", alumni: noConsent }), /no current consent/);
    await changeAlumni(admin, { operation: "alumni-withdraw-consent", alumni: sharing });
    await changeAlumni(admin, { operation: "alumni-withdraw-consent", alumni: private_ });
    const closedView = (await mine(student)).find(o => o.id === mentoring)!;
    assert.equal(closedView.email, null);
    assert.equal(closedView.open, false);
    const peerAfter = (await mine(peer)).find(o => o.id === project)!;
    assert.equal(peerAfter.my_state, "declined");
    assert.equal(peerAfter.decision_note, "The alum is no longer available.");
    await assert.rejects(changeAlumniRequest(student, { operation: "request", offer: project, note: "Late" }), /closed or unavailable/);
    await assert.rejects(changeAlumni(admin, { operation: "offer-create", alumni: sharing, kind: "mentoring", title: "T", summary: "S", capacity: 1 }), /agreed to be contacted/);
    const record = (await alumniRecords(admin)).find(a => a.id === sharing)!;
    assert.equal(record.withdrawn, true);
    assert.equal(record.consent_share_email, false);
    assert.deepEqual(record.offers.map(o => [o.state, o.approved]), [["closed", 1]]);

    assert.deepEqual((await audits(mentoring)).map(a => a.action), ["alumni.offer_created", "alumni.offer_approved", "alumni.requested", "alumni.requested",
      "alumni.request_approved", "alumni.request_declined"]);
    assert.equal((await audits(mentoring)).find(a => a.action === "alumni.request_approved")?.subject_id, student.account);
    assert.deepEqual((await audits(sharing)).map(a => a.action), ["alumni.recorded", "alumni.consent_withdrawn"]);
    assert.equal(JSON.stringify(await audits(sharing)).includes("alumni.example.org"), false, "audit events carry metadata only");
  } finally {
    if (ids.length) {
      await owner.query("DELETE FROM alumni_request r USING alumni_offer o WHERE (o.institution_id,o.id)=(r.institution_id,r.offer_id) AND o.institution_id=$1 AND o.alumni_id=ANY($2::uuid[])", [f.institution, ids]);
      await owner.query("DELETE FROM alumni_offer WHERE institution_id=$1 AND alumni_id=ANY($2::uuid[])", [f.institution, ids]);
      await owner.query("DELETE FROM alumni_record WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, ids]);
    }
  }
});
