// covers: INV-012
import "../scripts/environment";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { revokeCertificate } from "../lib/certificates";
import { experimentsFor, measurement, runExperiment } from "../lib/innovation/runtime";
import { fingerprint, issuePassport, myPassports, passportCandidates, revokePassport, verifyPassport } from "../lib/passport";
import { fixtures } from "../scripts/fixtures";
import { actor, owner } from "./aura-catalog-support";

after(async () => { await Promise.all([owner.end(), db.end()]); });

const code = () => randomBytes(6).toString("hex").toUpperCase();

test("a student shares chosen verified records through a revocable, expiring link that anyone can check", async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  const [student, outsider, tenant, office, principal, faculty] = await Promise.all([actor("student", "student"), actor("outsider", "student"),
    actor("tenant", "student", fixtures.otherInstitution), actor("admin", "admin"), actor("principal", "principal"), actor("faculty", "faculty")]);
  const i = fixtures.institution;
  const certificates: string[] = [];
  const measurements: string[] = [];
  const certificate = async (who: string, state: "issued" | "draft") => {
    const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO certificate (institution_id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
      VALUES ($1,$2,'bonafide','Fictional passport test certificate','[]',$3,$4,${state === "issued" ? "$4,clock_timestamp(),$5" : "NULL,NULL,NULL"}) RETURNING id`,
    state === "issued" ? [i, who, state, office.account, code()] : [i, who, state, office.account]);
    certificates.push(row.id);
    return row.id;
  };
  const { rows: [assignment] } = await owner.query<{ id: string }>(`INSERT INTO assignment (institution_id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,'Fictional passport lab report','Fictional',clock_timestamp(),20,clock_timestamp()) RETURNING id`, [i, fixtures.offering]);
  try {
    const kept = await certificate(student.account, "issued");
    const withdrawn = await certificate(student.account, "issued");
    const draft = await certificate(student.account, "draft");
    const foreign = await certificate(outsider.account, "issued");
    const { rows: [submission] } = await owner.query<{ id: string }>(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
      VALUES ($1,$2,$3,'Fictional',clock_timestamp(),$4) RETURNING id`, [i, assignment.id, student.account, randomUUID()]);
    await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,17,'Fictional',clock_timestamp())", [i, submission.id]);

    // Candidates are the student's own verified records only.
    const candidates = await passportCandidates(student);
    const values = candidates.map(c => c.value);
    for (const ref of [`certificate:${kept}`, `certificate:${withdrawn}`, `result:${submission.id}`]) assert.ok(values.includes(ref), ref);
    assert.ok(!values.includes(`certificate:${draft}`), "A draft certificate is not verified");
    assert.ok(!values.includes(`certificate:${foreign}`), "Another student's certificate never appears");
    assert.equal(candidates.find(c => c.value === `certificate:${kept}`)?.issuer.endsWith("office"), true);
    assert.equal(candidates.find(c => c.value === `result:${submission.id}`)?.detail.startsWith("17/20"), true);
    assert.deepEqual(await passportCandidates(faculty), []);
    assert.equal((await passportCandidates(outsider)).some(c => c.value.includes(kept)), false);

    // Validation, role, other person and other tenant.
    const items = [`certificate:${kept}`, `certificate:${withdrawn}`, `result:${submission.id}`];
    const base = { purpose: "Fictional internship application", days: 30, showName: false, items, request: randomUUID() };
    await assert.rejects(() => issuePassport(student, { ...base, items: [] }), ZodError);
    await assert.rejects(() => issuePassport(student, { ...base, days: 10 }), ZodError);
    await assert.rejects(() => issuePassport(student, { ...base, purpose: "  " }), ZodError);
    await assert.rejects(() => issuePassport(student, { ...base, items: ["grade:" + submission.id] }), ZodError);
    await assert.rejects(() => issuePassport(student, { ...base, extra: true }), ZodError);
    await assert.rejects(() => issuePassport(student, { ...base, items: Array.from({ length: 21 }, () => `certificate:${randomUUID()}`) }), ZodError);
    await assert.rejects(() => issuePassport(faculty, base), /unavailable/);
    await assert.rejects(() => issuePassport(student, { ...base, items: [`certificate:${foreign}`] }), /Only your own/);
    await assert.rejects(() => issuePassport(student, { ...base, items: [`certificate:${draft}`] }), /Only your own/);
    await assert.rejects(() => issuePassport(outsider, { ...base, items: [`certificate:${kept}`] }), /Only your own/);
    await assert.rejects(() => issuePassport(tenant, base), /Only your own|unavailable/);

    const issued = await issuePassport(student, base);
    assert.match(issued.token, /^[A-Za-z0-9_-]{43}$/, "32 random bytes, URL-safe");
    const { rows: [stored] } = await owner.query("SELECT * FROM skill_passport WHERE institution_id=$1 AND id=$2", [i, issued.id]);
    assert.equal(stored.token_hash, createHash("sha256").update(issued.token).digest("hex"));
    assert.equal(stored.token_hash, fingerprint(issued.token));
    assert.ok(!JSON.stringify(stored).includes(issued.token), "The raw token is never stored");
    assert.equal(Math.round((stored.expires_at.getTime() - stored.created_at.getTime()) / 86400000), 30);
    assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='passport.issued'", [i, issued.id])).rowCount, 1);

    // Idempotent: the same form submission never creates a second passport, even when sent twice at once.
    await assert.rejects(() => issuePassport(student, base), /already issued/);
    const twice = { ...base, purpose: "Fictional scholarship", showName: true, items: [`certificate:${kept}`], request: randomUUID() };
    const raced = await Promise.allSettled([issuePassport(student, twice), issuePassport(student, twice)]);
    assert.equal(raced.filter(r => r.status === "fulfilled").length, 1);
    const second = (raced.find(r => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof issuePassport>>>).value;
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM skill_passport WHERE institution_id=$1 AND request_id=$2", [i, twice.request])).rows[0].n, 1);

    // Public check: chosen items only, with issuer, date and status; initials unless the student chose the full name.
    const first = await verifyPassport(issued.token);
    assert.equal(first.state, "active");
    if (first.state !== "active") throw new Error("unreachable");
    assert.equal(first.holder, "A. S.");
    assert.equal(first.items.length, 3);
    assert.ok(first.items.every(item => item.status === "valid" && item.issuer && /^\d{2} [A-Z][a-z]{2} \d{4}$/.test(item.issued_on)));
    assert.ok(!JSON.stringify(first).includes("@nexus.example.invalid") && !JSON.stringify(first).includes(student.account), "No account identifiers leak");
    const named = await verifyPassport(second.token);
    assert.equal(named.state === "active" && named.holder, "Asha Sen");
    assert.equal(named.state === "active" && named.items.length, 1, "Only the chosen record is shown");

    // Issuer control: a revoked certificate shows as revoked; a revised result shows as no longer valid.
    await revokeCertificate(office, { certificate: withdrawn, reason: "Fictional correction" });
    await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,reason,published_at) VALUES ($1,$2,2,12,'Fictional','Fictional re-mark',clock_timestamp())", [i, submission.id]);
    const changed = await verifyPassport(issued.token);
    assert.ok(changed.state === "active");
    if (changed.state !== "active") throw new Error("unreachable");
    assert.deepEqual(changed.items.map(item => item.status), ["valid", "revoked", "invalid"]);
    assert.match(changed.items[2].reason, /changed after it was shared/);
    assert.equal(changed.items[2].detail.startsWith("17/20"), true, "The verifier sees what was shared, flagged as no longer valid");
    assert.equal((await passportCandidates(student)).some(c => c.value === `certificate:${withdrawn}`), false, "A revoked certificate can no longer be shared");

    // The student's own list shows status and checks; another student sees none of it.
    const mine = (await myPassports(student)).find(p => p.id === issued.id)!;
    assert.equal(mine.state, "active");
    assert.equal(mine.checks, 2);
    assert.deepEqual(mine.items.map(item => item.status), ["valid", "revoked", "invalid"]);
    assert.equal((await myPassports(outsider)).some(p => p.id === issued.id), false);
    assert.deepEqual(await myPassports(faculty), []);

    // Unknown or malformed links reveal nothing.
    assert.deepEqual(await verifyPassport("short"), { state: "missing" });
    assert.deepEqual(await verifyPassport(randomBytes(32).toString("base64url")), { state: "missing" });
    assert.deepEqual(await verifyPassport(`${issued.token.slice(0, 42)}!`), { state: "missing" });

    // Revocation is the student's alone, once.
    await assert.rejects(() => revokePassport(outsider, { passport: second.id }), /unavailable/);
    await assert.rejects(() => revokePassport(tenant, { passport: second.id }), /unavailable/);
    await assert.rejects(() => revokePassport(office, { passport: second.id }), /unavailable/);
    await assert.rejects(() => revokePassport(student, { passport: "not-a-uuid" }), ZodError);
    await revokePassport(student, { passport: second.id });
    const { rows: [revokedAt] } = await owner.query("SELECT revoked_at FROM skill_passport WHERE institution_id=$1 AND id=$2", [i, second.id]);
    await assert.rejects(() => revokePassport(student, { passport: second.id }), /already revoked/);
    assert.deepEqual((await owner.query("SELECT revoked_at FROM skill_passport WHERE institution_id=$1 AND id=$2", [i, second.id])).rows[0], revokedAt);
    const gone = await verifyPassport(second.token);
    assert.deepEqual(gone, { state: "revoked", institution: gone.state === "revoked" ? gone.institution : "" });
    assert.ok(!JSON.stringify(gone).includes("Asha"), "A revoked passport shows nothing about the holder");

    // Expiry closes the link.
    await owner.query("UPDATE skill_passport SET created_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '1 day' WHERE institution_id=$1 AND id=$2", [i, issued.id]);
    const expired = await verifyPassport(issued.token);
    assert.equal(expired.state, "expired");
    assert.ok(!JSON.stringify(expired).includes("A. S.") && !JSON.stringify(expired).includes("internship"));
    assert.equal((await myPassports(student)).find(p => p.id === issued.id)?.state, "expired");

    // Checks are capped per passport per hour.
    const busy = await issuePassport(student, { ...base, request: randomUUID(), items: [`certificate:${kept}`] });
    await owner.query(`INSERT INTO skill_passport_verification (institution_id,passport_id,outcome,valid_items) SELECT $1,$2,'shown',1 FROM generate_series(1,120)`, [i, busy.id]);
    assert.deepEqual(await verifyPassport(busy.token), { state: "busy" });

    // At most ten active passports at a time.
    for (let n = 0; n < 9; n++) await owner.query(`INSERT INTO skill_passport (institution_id,student_id,purpose,token_hash,request_id,expires_at)
      VALUES ($1,$2,'Fictional filler',$3,$4,clock_timestamp()+interval '1 day')`, [i, student.account, fingerprint(randomBytes(32).toString("base64url")), randomUUID()]);
    await assert.rejects(() => issuePassport(student, { ...base, request: randomUUID(), items: [`certificate:${kept}`] }), /active passports/);

    // Ended membership: no new passports, no list, no revocation; links already shared stay checkable (portable).
    await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, student.account]);
    try {
      await assert.rejects(() => issuePassport(student, { ...base, request: randomUUID(), items: [`certificate:${kept}`] }), /unavailable/);
      await assert.rejects(() => revokePassport(student, { passport: busy.id }), /unavailable/);
      assert.deepEqual(await myPassports(student), []);
      assert.deepEqual(await passportCandidates(student), []);
    } finally {
      await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, student.account]);
    }

    // The experiment: office and principal measure aggregate counts against the office-letter baseline.
    assert.ok(experimentsFor("admin").some(e => e.id === "INV-012"));
    assert.ok(!experimentsFor("student").some(e => e.id === "INV-012"));
    await assert.rejects(() => runExperiment(student, "skill-passport", { period: "30" }), /unavailable/);
    await assert.rejects(() => runExperiment(faculty, "skill-passport", { period: "30" }), /unavailable/);
    await assert.rejects(() => runExperiment(office, "skill-passport", { period: "7" }), ZodError);
    for (const who of [office, principal]) {
      const id = await runExperiment(who, "skill-passport", { period: "30" });
      measurements.push(id);
      const result = (await measurement(who, id))!.result;
      assert.ok(result.comparisons[0].prototype.value! >= 11, "Passports issued in the period are counted");
      assert.ok(result.comparisons[2].prototype.value! >= 3, "Checks of active passports are counted");
      assert.equal(result.guardrails[0].ok, true, "Revoked and expired passports showed no records");
      assert.match(result.guardrails[1].detail, /^\d+ shared record/);
      assert.ok(Number(result.guardrails[1].detail.split(" ")[0]) >= 2, "The revoked certificate and the revised result count as invalidated");
      assert.ok(!JSON.stringify(result).includes("Asha") && !JSON.stringify(result).includes(student.account), "Aggregate only");
    }
    assert.equal(await measurement(student, measurements[0]), null);
  } finally {
    await owner.query("DELETE FROM innovation_measurement WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, measurements]);
    const passports = `SELECT id FROM skill_passport WHERE institution_id=$1 AND student_id IN ($2,$3)`;
    await owner.query(`DELETE FROM skill_passport_verification WHERE institution_id=$1 AND passport_id IN (${passports})`, [i, student.account, outsider.account]);
    await owner.query(`DELETE FROM skill_passport_item WHERE institution_id=$1 AND passport_id IN (${passports})`, [i, student.account, outsider.account]);
    await owner.query("DELETE FROM skill_passport WHERE institution_id=$1 AND student_id IN ($2,$3)", [i, student.account, outsider.account]);
    await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=$2)", [i, assignment.id]);
    await owner.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=$2", [i, assignment.id]);
    await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [i, assignment.id]);
    await owner.query("DELETE FROM certificate WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, certificates]);
  }
});

test("a project milestone in a passport follows the reviewer's decision and the team roster", async () => {
  const [student, faculty] = await Promise.all([actor("student", "student"), actor("faculty", "faculty")]);
  const i = fixtures.institution, o = fixtures.offering;
  const { rows: [team] } = await owner.query<{ id: string }>(`INSERT INTO project_team (institution_id,offering_id,name,created_by)
    VALUES ($1,$2,$3,$4) RETURNING id`, [i, o, `Fictional passport team ${randomBytes(3).toString("hex")}`, faculty.account]);
  try {
    await owner.query("INSERT INTO team_member (institution_id,team_id,offering_id,student_id) VALUES ($1,$2,$3,$4)", [i, team.id, o, student.account]);
    const { rows: [milestone] } = await owner.query<{ id: string }>(`INSERT INTO team_milestone (institution_id,offering_id,title,due_at,created_by)
      VALUES ($1,$2,'Fictional prototype demo',clock_timestamp(),$3) RETURNING id`, [i, o, faculty.account]);
    const { rows: [evidence] } = await owner.query<{ id: string }>(`INSERT INTO milestone_evidence (institution_id,milestone_id,team_id,offering_id,submitted_by,body,review,reviewed_by,reviewed_at,review_note)
      VALUES ($1,$2,$3,$4,$5,'Fictional demo video','accepted',$6,clock_timestamp(),'Fictional: well done') RETURNING id`, [i, milestone.id, team.id, o, student.account, faculty.account]);
    const ref = `milestone:${evidence.id}`;
    const candidate = (await passportCandidates(student)).find(c => c.value === ref);
    assert.ok(candidate, "Accepted milestone evidence can be shared");
    assert.equal(candidate.title, "Project milestone: Fictional prototype demo");
    assert.match(candidate.issuer, /^Riya Rao, /, "The reviewer is the issuer");
    const issued = await issuePassport(student, { purpose: "Fictional project portfolio", days: 7, showName: false, items: [ref], request: randomUUID() });
    const status = async () => { const check = await verifyPassport(issued.token); return check.state === "active" ? check.items[0].status : check.state; };
    assert.equal(await status(), "valid");
    await owner.query("UPDATE milestone_evidence SET review='changes_requested' WHERE institution_id=$1 AND id=$2", [i, evidence.id]);
    assert.equal(await status(), "revoked", "The reviewer withdrawing acceptance revokes the item");
    await owner.query("UPDATE milestone_evidence SET review='accepted' WHERE institution_id=$1 AND id=$2", [i, evidence.id]);
    await owner.query("DELETE FROM team_member WHERE institution_id=$1 AND team_id=$2", [i, team.id]);
    assert.equal(await status(), "invalid", "Leaving the team makes the item no longer valid");
  } finally {
    const passports = "SELECT id FROM skill_passport WHERE institution_id=$1 AND student_id=$2";
    await owner.query(`DELETE FROM skill_passport_verification WHERE institution_id=$1 AND passport_id IN (${passports})`, [i, student.account]);
    await owner.query(`DELETE FROM skill_passport_item WHERE institution_id=$1 AND passport_id IN (${passports})`, [i, student.account]);
    await owner.query("DELETE FROM skill_passport WHERE institution_id=$1 AND student_id=$2", [i, student.account]);
    await owner.query("DELETE FROM milestone_evidence WHERE institution_id=$1 AND team_id=$2", [i, team.id]);
    await owner.query("DELETE FROM team_milestone WHERE institution_id=$1 AND offering_id=$2 AND title='Fictional prototype demo'", [i, o]);
    await owner.query("DELETE FROM team_member WHERE institution_id=$1 AND team_id=$2", [i, team.id]);
    await owner.query("DELETE FROM project_team WHERE institution_id=$1 AND id=$2", [i, team.id]);
  }
});
