// covers: CR-035
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { changeDisclosure, disclosureChecks, disclosureLabel, disclosures } from "../lib/ip-disclosure";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = "Fictional invention " + randomUUID().slice(0, 8);
const created: string[] = [];
after(async () => {
  try {
    await owner.query("DELETE FROM ip_inventor WHERE institution_id=$1 AND disclosure_id=ANY($2::uuid[])", [f.institution, created]);
    await owner.query("DELETE FROM ip_disclosure WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, created]);
  } finally { await Promise.all([owner.end(), db.end()]); }
});

const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});
const reads = async (entity: string) => (await owner.query<{ n: number }>(
  "SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='ip.disclosure_read'", [f.institution, entity])).rows[0].n;
const actions = async (entity: string) => (await owner.query<{ action: string }>(
  "SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action<>'ip.disclosure_read' ORDER BY id", [f.institution, entity])).rows.map(r => r.action);

test("an invention disclosure is routed privately to the principal, who assesses and decides with every read audited", async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  const [student, peer, faculty, otherFaculty, admin, principal, hod, tenant] = await Promise.all([
    actor("student", "student"), actor("outsider", "student"), actor("faculty", "faculty"), actor("replacement", "faculty"),
    actor("admin", "admin"), actor("principal", "principal"), actor("hod", "hod"), actor("tenant", "student", f.otherInstitution)]);
  const one = async (scope: Scope, id: string) => (await disclosures(scope, [id]))[0];

  await assert.rejects(changeDisclosure(student, { operation: "create", title: "x".repeat(161), description: "d" }), ZodError);
  await assert.rejects(changeDisclosure(admin, { operation: "create", title: "t", description: "d" }), /unavailable/);
  await assert.rejects(changeDisclosure(principal, { operation: "create", title: "t", description: "d" }), /unavailable/);
  const id = await changeDisclosure(student, { operation: "create", title: tag + " antenna", description: "A fictional folded antenna design." }) as string;
  created.push(id);

  // A draft is visible only to its inventors; the principal does not see drafts.
  const draft = await one(student, id);
  assert.equal(draft.access, "filer");
  assert.equal(disclosureLabel[draft.state], "Draft");
  assert.deepEqual(draft.checks, ["Say whether the invention was already published, presented or shown in public.", "Name the funding source, or write “None”."]);
  for (const other of [peer, faculty, otherFaculty, admin, principal, hod, tenant, { ...student, institution: f.otherInstitution }])
    assert.deepEqual(await disclosures(other, [id]), []);

  // Co-inventors must accept; until then they see only the title and the filer.
  await assert.rejects(changeDisclosure(student, { operation: "invite", disclosure: id, email: demoEmail("tenant") }), /No current student or teacher/);
  await assert.rejects(changeDisclosure(student, { operation: "invite", disclosure: id, email: demoEmail("principal") }), /No current student or teacher/);
  await changeDisclosure(student, { operation: "invite", disclosure: id, email: demoEmail("faculty") });
  const invited = await one(faculty, id);
  assert.equal(invited.access, "invited");
  assert.equal(invited.description, null);
  assert.deepEqual(invited.inventors.map(i => i.filer), [true]);
  await assert.rejects(changeDisclosure(student, { operation: "file", disclosure: id, revision: 1 }), /Complete the disclosure first/);
  await assert.rejects(changeDisclosure(faculty, { operation: "edit", disclosure: id, revision: 1, title: "t", description: "d",
    prior_publication: "no", publication_note: "", funding_source: "None" }), /unavailable/);
  await changeDisclosure(faculty, { operation: "respond", disclosure: id, accept: "true" });
  assert.equal((await one(faculty, id)).access, "inventor");

  await assert.rejects(changeDisclosure(student, { operation: "edit", disclosure: id, revision: 7, title: "t", description: "d",
    prior_publication: "no", publication_note: "", funding_source: "None" }), /changed since you opened it/);
  await assert.rejects(changeDisclosure(student, { operation: "edit", disclosure: id, revision: 1, title: "t", description: "d",
    prior_publication: "perhaps", publication_note: "", funding_source: "None" }), ZodError);
  await changeDisclosure(student, { operation: "edit", disclosure: id, revision: 1, title: tag + " antenna", description: "A fictional folded antenna design.",
    prior_publication: "yes", publication_note: "", funding_source: "Fictional department seed grant" });
  assert.deepEqual((await one(student, id)).checks, ["Describe where and when it was published or shown."]);
  await assert.rejects(changeDisclosure(student, { operation: "file", disclosure: id, revision: 2 }), /Describe where and when/);
  await changeDisclosure(student, { operation: "edit", disclosure: id, revision: 2, title: tag + " antenna", description: "A fictional folded antenna design.",
    prior_publication: "yes", publication_note: "Poster at a fictional college fair, March 2026", funding_source: "Fictional department seed grant" });
  await assert.rejects(changeDisclosure(faculty, { operation: "file", disclosure: id, revision: 3 }), /unavailable/);
  await changeDisclosure(student, { operation: "file", disclosure: id, revision: 3 });
  await assert.rejects(changeDisclosure(student, { operation: "edit", disclosure: id, revision: 4, title: "t", description: "d",
    prior_publication: "no", publication_note: "", funding_source: "None" }), /only while it is a draft or returned/);
  await assert.rejects(changeDisclosure(student, { operation: "invite", disclosure: id, email: demoEmail("outsider") }), /only while it is a draft or returned/);

  // Filed: routed to the principal only. Other students, teachers, the office, department heads and other colleges cannot read it.
  assert.equal(await reads(id), 0);
  const review = await one(principal, id);
  assert.equal(review.access, "reviewer");
  assert.equal(review.description, "A fictional folded antenna design.");
  assert.equal(review.publication_note, "Poster at a fictional college fair, March 2026");
  assert.equal(review.inventors.length, 2);
  assert.equal(await reads(id), 1);
  await disclosures(principal);
  assert.equal(await reads(id), 2, "every reviewer read is audited");
  await disclosures(student, [id]);
  assert.equal(await reads(id), 2, "inventor reads are not reviewer reads");
  for (const other of [peer, otherFaculty, admin, hod, tenant, { ...principal, institution: f.otherInstitution }, { ...principal, role: "admin" as const }])
    assert.deepEqual(await disclosures(other, [id]), []);

  // Only the principal decides, from the current revision, with an assessment.
  for (const wrong of [student, faculty, admin, hod, { ...principal, institution: f.otherInstitution }])
    await assert.rejects(changeDisclosure(wrong, { operation: "review", disclosure: id, revision: 4 }), /unavailable/);
  await assert.rejects(changeDisclosure(principal, { operation: "review", disclosure: id, revision: 3 }), /changed since you opened it/);
  await changeDisclosure(principal, { operation: "review", disclosure: id, revision: 4 });
  await assert.rejects(changeDisclosure(principal, { operation: "review", disclosure: id, revision: 5 }), /already under review/);
  await assert.rejects(changeDisclosure(principal, { operation: "decide", disclosure: id, revision: 5, decision: "publish", assessment: "x" }), ZodError);
  await assert.rejects(changeDisclosure(principal, { operation: "decide", disclosure: id, revision: 5, decision: "protect", assessment: "" }), ZodError);
  await changeDisclosure(principal, { operation: "decide", disclosure: id, revision: 5, decision: "returned",
    assessment: "Please describe how this differs from the poster." });
  const returned = await one(faculty, id);
  assert.equal(disclosureLabel[returned.state], "Returned for more information");
  assert.equal(returned.assessment, "Please describe how this differs from the poster.");

  // Inventors revise and file again; the principal records the final decision. A decided disclosure is closed.
  await changeDisclosure(student, { operation: "edit", disclosure: id, revision: 6, title: tag + " antenna",
    description: "A fictional folded antenna design. The poster showed only the outline, not the tuning method.",
    prior_publication: "yes", publication_note: "Poster at a fictional college fair, March 2026", funding_source: "Fictional department seed grant" });
  await changeDisclosure(student, { operation: "file", disclosure: id, revision: 7 });
  await changeDisclosure(principal, { operation: "decide", disclosure: id, revision: 8, decision: "protect",
    assessment: "The tuning method appears novel; refer to the college patent adviser." });
  await assert.rejects(changeDisclosure(principal, { operation: "decide", disclosure: id, revision: 9, decision: "release", assessment: "Changed" }), /already has a decision/);
  await assert.rejects(changeDisclosure(student, { operation: "withdraw", disclosure: id }), /already closed/);
  const decided = await one(student, id);
  assert.equal(decided.state, "protect");
  assert.equal(disclosureLabel.protect, "Recommended for protection");
  assert.deepEqual(decided.checks, []);
  assert.deepEqual(await actions(id), ["ip.disclosure_created", "ip.inventor_invited", "ip.invitation_accepted", "ip.disclosure_updated",
    "ip.disclosure_updated", "ip.disclosure_filed", "ip.review_started", "ip.decision_returned", "ip.disclosure_updated", "ip.disclosure_filed",
    "ip.decision_protect"]);

  // A declined invitation ends access; a withdrawn disclosure never reaches the principal.
  const second = await changeDisclosure(faculty, { operation: "create", title: tag + " sensor", description: "Fictional." }) as string;
  created.push(second);
  await changeDisclosure(faculty, { operation: "invite", disclosure: second, email: demoEmail("outsider") });
  await changeDisclosure(peer, { operation: "respond", disclosure: second, accept: "" });
  assert.deepEqual(await disclosures(peer, [second]), []);
  await assert.rejects(changeDisclosure(peer, { operation: "respond", disclosure: second, accept: "true" }), /unavailable/);
  await changeDisclosure(faculty, { operation: "withdraw", disclosure: second });
  assert.deepEqual(await disclosures(principal, [second]), []);
  assert.equal(await reads(second), 0);

  assert.deepEqual(disclosureChecks({ prior_publication: false, publication_note: null, funding_source: "None" },
    [{ account_id: "x", name: "Riya", filer: false, accepted: false }]), ["Riya has not accepted the co-inventor invitation yet."]);
});
