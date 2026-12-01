// covers: CR-003, CR-009, CR-010, CR-011, CR-012, CR-013, CR-015, CR-033
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { Pool } from "pg";
import { changeApplicationMaterial, myApplicationMaterials } from "../lib/application-materials";
import { careerPathway } from "../lib/career-pathways";
import { changeSkillMap, skillMapAdmin } from "../lib/career-skill-map";
import { careerSkills, changeSkillTarget } from "../lib/career-skills";
import { applicationRequirements, compareListings, saveApplication, trackListing } from "../lib/careers";
import { db } from "../lib/db";
import { changeGraduateOutcome, graduateOutcomeSummary, graduateRecords } from "../lib/graduate-outcomes";
import { changeOpportunity } from "../lib/opportunities";
import { savedResumeDraft, saveResumeDraft } from "../lib/resume-draft";
import { changeResumeReview, myResumeReviews, resumeReviewers, resumeReviewQueue } from "../lib/resume-review";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
after(async () => Promise.all([db.end(), owner.end()]));
const i = fixtures.institution;
async function person(alias: string, role: Scope["role"], institution: string = i): Promise<Scope> {
  const { rows: [row] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
  return { account: row.id, role, institution };
}
const common = { operation: "publish", sponsor: "Fictional Institute", eligibility: "Fictional requirement", source: "https://example.org/info",
  deadline: "2099-09-02", verified: "on" };
const cleanListings = (ids: string[]) => owner.query("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=ANY($2)", [i, ids])
  .then(() => owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)", [i, ids]));

test("a student compares two or three visible listings with prerequisites, eligibility, funding and sources", async () => {
  const [student, admin] = await Promise.all([person("student", "student"), person("admin", "admin")]);
  const tag = randomUUID().slice(0, 8);
  const [nptel, swayam, hidden, fellow, other, withdrawn] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  try {
    await changeOpportunity(admin, { ...common, id: nptel, kind: "course", provider: "nptel", title: `Signals ${tag}`, eligibility: "Prerequisite: calculus.",
      source: "https://onlinecourses.nptel.ac.in/fictional", requirements: "Enrolment form" });
    await changeOpportunity(admin, { ...common, id: swayam, kind: "course", provider: "swayam", title: `Circuits ${tag}`, eligibility: "Prerequisite: none.",
      source: "https://swayam.gov.in/fictional", deadline: "2099-08-01" });
    await changeOpportunity(admin, { ...common, id: hidden, kind: "course", provider: "other", title: `Machines ${tag}`, department: fixtures.otherDepartment });
    await changeOpportunity(admin, { ...common, id: fellow, kind: "fellowship", title: `Fellowship ${tag}`, funding: "Fictional monthly stipend." });
    await changeOpportunity(admin, { ...common, id: other, kind: "fellowship", title: `Mech fellowship ${tag}`, department: fixtures.otherDepartment });
    await changeOpportunity(admin, { ...common, id: withdrawn, kind: "fellowship", title: `Withdrawn ${tag}` });
    await changeOpportunity(admin, { operation: "withdraw", id: withdrawn, reason: "Fictional withdrawal" });

    const courses = await compareListings(student, [swayam, nptel]);
    assert.deepEqual(courses?.map(c => c.id), [swayam, nptel], "kept in the order chosen");
    const signals = courses!.find(c => c.id === nptel)!;
    assert.equal(signals.course_provider, "nptel");
    assert.equal(signals.eligibility, "Prerequisite: calculus.");
    assert.equal(signals.source_url, "https://onlinecourses.nptel.ac.in/fictional");
    assert.deepEqual(signals.required, ["Enrolment form"]);
    assert.equal(signals.eligible, true);
    assert.deepEqual((await compareListings(student, [nptel, hidden]))?.map(c => c.id), [nptel], "a course outside the student's departments stays hidden");

    const funding = await compareListings(student, [fellow, other, withdrawn]);
    assert.deepEqual(funding?.map(c => [c.id, c.eligible, c.funding_terms]), [[fellow, true, "Fictional monthly stipend."], [other, false, null]]);
    assert.match(funding![1].explanation, /ask the office to correct it/);

    assert.equal(await compareListings(student, [nptel]), null, "at least two");
    assert.equal(await compareListings(student, [nptel, swayam, fellow, other]), null, "at most three");
    assert.equal(await compareListings(student, [nptel, nptel]), null, "no repeats");
    assert.equal(await compareListings(admin, [nptel, swayam]), null);
    assert.deepEqual(await compareListings({ ...student, institution: fixtures.otherInstitution }, [nptel, swayam]), []);
    assert.deepEqual(await compareListings(await person("tenant", "student", fixtures.otherInstitution), [nptel, swayam]), []);
  } finally {
    await cleanListings([nptel, swayam, hidden, fellow, other, withdrawn]);
  }
});

test("required materials join the checklist, block submission until ready, and each requirement shows its fix", async () => {
  const [student, peer, admin] = await Promise.all([person("student", "student"), person("outsider", "student"), person("admin", "admin")]);
  const tag = randomUUID().slice(0, 8);
  const [hack, mech] = [randomUUID(), randomUUID()];
  try {
    await assert.rejects(changeOpportunity(admin, { ...common, id: randomUUID(), kind: "internship", title: tag, requirements: "CV\ncv" }), { name: "ZodError" });
    await assert.rejects(changeOpportunity(admin, { ...common, id: randomUUID(), kind: "internship", title: tag,
      requirements: Array.from({ length: 11 }, (_, n) => `Item ${n}`).join("\n") }), { name: "ZodError" });
    await changeOpportunity(admin, { ...common, id: hack, kind: "hackathon", title: `Hack ${tag}`, teamMin: 2, teamMax: 4, requirements: "Team CV\r\n\nProject abstract" });
    await changeOpportunity(admin, { ...common, id: mech, kind: "job", title: `Mech ${tag}`, department: fixtures.otherDepartment });
    assert.deepEqual((await owner.query("SELECT label FROM opportunity_required_material WHERE institution_id=$1 AND listing_id=$2 ORDER BY position", [i, hack])).rows
      .map(r => r.label), ["Team CV", "Project abstract"]);

    await trackListing(student, hack);
    const items = (await myApplicationMaterials(student)).filter(m => m.listing_id === hack);
    assert.deepEqual(items.map(m => [m.label, m.required, m.done]), [["Team CV", true, false], ["Project abstract", true, false]]);
    let checks = (await applicationRequirements(student, hack))!;
    assert.deepEqual(checks.map(c => [c.requirement, c.met]), [["Open for applications", true], ["A current student", true],
      ["A team of 2–4 people", false], ["Team CV", false], ["Project abstract", false], ["A statement", false]]);
    assert.ok(checks.filter(c => !c.met).every(c => c.fix), "every missing requirement has a correction path");
    assert.match(checks.find(c => c.requirement === "Team CV")!.fix!, /mark it ready in the materials checklist/);

    await assert.rejects(changeApplicationMaterial(student, { operation: "material-remove", listing: hack, id: items[0].id }), /requires this material/);
    await assert.rejects(saveApplication(student, { listing: hack, statement: "Fictional proposal", submit: true, teamSize: 3 }),
      /required material ready before submitting: Team CV, Project abstract/);
    for (const m of items) await changeApplicationMaterial(student, { operation: "material-mark", listing: hack, id: m.id, done: true });
    await saveApplication(student, { listing: hack, statement: "Fictional proposal", submit: false, teamSize: 3 });
    checks = (await applicationRequirements(student, hack))!;
    assert.ok(checks.every(c => c.met));
    await saveApplication(student, { listing: hack, statement: "Fictional proposal", submit: true, teamSize: 3 });
    assert.equal((await owner.query("SELECT state FROM opportunity_application WHERE institution_id=$1 AND listing_id=$2 AND student_id=$3",
      [i, hack, student.account])).rows[0].state, "submitted");

    await trackListing(student, mech);
    const department = (await applicationRequirements(student, mech))!.find(c => c.requirement.startsWith("A current Mech") || c.requirement.includes("course"))!;
    assert.equal(department.met, false);
    assert.equal(department.href, "/support");
    assert.match(department.fix!, /Ask the office to correct your course enrolment/);

    assert.equal(await applicationRequirements(peer, hack), null, "only the applicant reads it");
    assert.equal(await applicationRequirements(admin, hack), null);
    assert.equal(await applicationRequirements({ ...student, institution: fixtures.otherInstitution }, hack), null);
    assert.equal(await applicationRequirements(student, "not-an-id"), null);
  } finally {
    await cleanListings([hack, mech]);
  }
});

test("the office maps a skill to records and a student's chosen goal shows its evidence and the mapped records they can see", async () => {
  const [student, admin] = await Promise.all([person("student", "student"), person("admin", "admin")]);
  const tag = randomUUID().slice(0, 8);
  const skill = `Embedded C ${tag}`;
  const listing = randomUUID(), closed = randomUUID();
  const { rows: [mine] } = await owner.query<{ course: string; offering: string }>(`SELECT o.course_id AS course,o.id AS offering FROM roster r
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL
    ORDER BY o.id LIMIT 1`, [i, student.account]);
  const { rows: [elsewhere] } = await owner.query<{ id: string }>(`SELECT c.id FROM course c JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    WHERE c.institution_id=$1 AND d.active AND NOT EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      WHERE r.institution_id=$1 AND r.account_id=$2 AND r.ended_at IS NULL AND o.course_id=c.id) ORDER BY c.id LIMIT 1`, [i, student.account]);
  try {
    await changeOpportunity(admin, { ...common, id: listing, kind: "internship", title: `Firmware ${tag}` });
    await changeOpportunity(admin, { ...common, id: closed, kind: "internship", title: `Closed ${tag}` });
    await changeSkillTarget(student, { operation: "skill-add", skill });
    const target = (await careerSkills(student))!.targets.find(t => t.skill === skill)!;

    await changeSkillMap(admin, { operation: "skill-map-add", skill: skill.toLowerCase(), kind: "course", record: mine.course });
    if (elsewhere) await changeSkillMap(admin, { operation: "skill-map-add", skill, kind: "course", record: elsewhere.id });
    await changeSkillMap(admin, { operation: "skill-map-add", skill, kind: "listing", record: listing });
    await changeSkillMap(admin, { operation: "skill-map-add", skill, kind: "listing", record: closed });
    await assert.rejects(changeSkillMap(admin, { operation: "skill-map-add", skill: ` ${skill.toUpperCase()} `, kind: "listing", record: listing }), /not already mapped/);
    await assert.rejects(changeSkillMap(admin, { operation: "skill-map-add", skill, kind: "research", record: randomUUID() }), /current record/);
    await assert.rejects(changeSkillMap(admin, { operation: "skill-map-add", skill, kind: "course", record: fixtures.course.replace(/1$/, "9") }), /current record/);
    await assert.rejects(changeSkillMap(student, { operation: "skill-map-add", skill, kind: "listing", record: listing }), /unavailable/);
    await assert.rejects(changeSkillMap({ ...admin, institution: fixtures.otherInstitution }, { operation: "skill-map-add", skill, kind: "listing", record: listing }), /unavailable/);
    assert.equal(await skillMapAdmin(student), null);
    assert.ok((await skillMapAdmin(admin))!.maps.some(m => m.skill === skill && m.record === `Firmware ${tag}`));
    await changeOpportunity(admin, { operation: "withdraw", id: closed, reason: "Fictional withdrawal" });

    const path = (await careerPathway(student, target.id))!;
    assert.equal(path.evidence, null, "CR-011: no evidence linked for this goal yet");
    assert.deepEqual(path.mapped.courses.find(c => c.id === mine.course)?.offering, mine.offering);
    if (elsewhere) assert.equal(path.mapped.courses.find(c => c.id === elsewhere.id)?.offering, null);
    assert.deepEqual(path.mapped.listings.map(l => l.id), [listing], "a withdrawn listing drops out");
    assert.equal(await careerPathway(await person("outsider", "student"), target.id), null, "another student's goal is unavailable");

    const map = (await skillMapAdmin(admin))!.maps.find(m => m.skill === skill && m.kind === "listing" && m.record === `Firmware ${tag}`)!;
    await changeSkillMap(admin, { operation: "skill-map-remove", id: map.id });
    assert.deepEqual((await careerPathway(student, target.id))!.mapped.listings, []);
    assert.ok((await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='career.skill-map-remove'", [i, map.id])).rowCount);
  } finally {
    await owner.query("DELETE FROM career_skill_map WHERE institution_id=$1 AND skill_key=lower($2)", [i, skill]);
    await owner.query("DELETE FROM career_skill_target WHERE institution_id=$1 AND student_id=$2 AND skill=$3", [i, student.account, skill]);
    await cleanListings([listing, closed]);
  }
});

test("a current mentor reviews the shared résumé version once; others and former mentors cannot", async () => {
  const [student, mentor, other, peer] = await Promise.all([person("student", "student"), person("faculty", "faculty"), person("replacement", "faculty"), person("outsider", "student")]);
  const key = [i, student.account];
  const before = await savedResumeDraft(student);
  const { rows: [existing] } = await owner.query<{ mentor_id: string }>("SELECT mentor_id FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL", key);
  let assignment: string | undefined;
  try {
    await assert.rejects(changeResumeReview(student, { operation: "resume-review-request", reviewer: mentor.account }), before ? /current mentors/ : /Save your résumé/);
    await saveResumeDraft(student, { body: "Fictional résumé for review", expected: before?.revision ?? 0 });
    const revision = (await savedResumeDraft(student))!.revision;
    if (!existing) {
      await assert.rejects(changeResumeReview(student, { operation: "resume-review-request", reviewer: mentor.account }), /current mentors/);
      assignment = (await owner.query<{ id: string }>(`INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by)
        SELECT $1,$2,$3,id FROM "user" WHERE email=$4 RETURNING id`, [i, mentor.account, student.account, demoEmail("admin")])).rows[0].id;
    }
    const reviewer = existing?.mentor_id === other.account ? other : mentor;
    const outsider = reviewer === mentor ? other : mentor;
    assert.ok((await resumeReviewers(student)).some(r => r.id === reviewer.account));
    await assert.rejects(changeResumeReview(student, { operation: "resume-review-request", reviewer: outsider.account }), /current mentors/);
    await changeResumeReview(student, { operation: "resume-review-request", reviewer: reviewer.account });
    await assert.rejects(changeResumeReview(student, { operation: "resume-review-request", reviewer: reviewer.account }), /already have a review waiting/);
    let [request] = await resumeReviewQueue(reviewer);
    assert.equal(request.body, "Fictional résumé for review");
    assert.equal(request.revision, revision);
    assert.deepEqual(await resumeReviewQueue(outsider), []);
    assert.deepEqual(await resumeReviewQueue({ ...reviewer, institution: fixtures.otherInstitution }), []);
    await assert.rejects(changeResumeReview(outsider, { operation: "resume-review-comment", id: request.id, comment: "Fictional" }), /unavailable/);
    await assert.rejects(changeResumeReview(student, { operation: "resume-review-comment", id: request.id, comment: "Fictional" }), /unavailable/);
    await assert.rejects(changeResumeReview(peer, { operation: "resume-review-withdraw", id: request.id }), /unavailable/);

    await changeResumeReview(student, { operation: "resume-review-withdraw", id: request.id });
    assert.deepEqual(await resumeReviewQueue(reviewer), [], "a withdrawn request is hidden from the reviewer");
    await assert.rejects(changeResumeReview(reviewer, { operation: "resume-review-comment", id: request.id, comment: "Fictional" }), /unavailable/);

    await changeResumeReview(student, { operation: "resume-review-request", reviewer: reviewer.account });
    [request] = await resumeReviewQueue(reviewer);
    await changeResumeReview(reviewer, { operation: "resume-review-comment", id: request.id, comment: "Lead with the fictional robotics project." });
    await assert.rejects(changeResumeReview(reviewer, { operation: "resume-review-comment", id: request.id, comment: "Again" }), /unavailable/);
    const [mine] = await myResumeReviews(student);
    assert.equal(mine.comment, "Lead with the fictional robotics project.");
    assert.deepEqual(await myResumeReviews(peer), []);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='career.resume-review-comment'",
      [i, request.id])).rows[0].n, 1);

    if (assignment) {
      await changeResumeReview(student, { operation: "resume-review-request", reviewer: reviewer.account });
      await owner.query("UPDATE mentor_assignment SET ended_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [i, assignment]);
      assert.deepEqual(await resumeReviewQueue(reviewer), [], "a former mentor no longer sees the request");
      assert.ok(!(await resumeReviewers(student)).some(r => r.id === reviewer.account));
    }
  } finally {
    await owner.query("DELETE FROM resume_review WHERE institution_id=$1 AND student_id=$2", key);
    if (assignment) await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND id=$2", [i, assignment]);
    if (!before) await owner.query("DELETE FROM resume_draft WHERE institution_id=$1 AND student_id=$2", key);
  }
});

test("graduate outcomes count verified records once per type against the office's graduating-year list", async () => {
  const [student, peer, admin, principal, faculty, tenant] = await Promise.all([person("student", "student"), person("outsider", "student"), person("admin", "admin"),
    person("principal", "principal"), person("faculty", "faculty"), person("tenant", "student")]);
  const year = 2097;
  const students = [student.account, peer.account];
  await owner.query("DELETE FROM graduate_cohort_member WHERE institution_id=$1 AND student_id=ANY($2)", [i, students]);
  try {
    await assert.rejects(changeGraduateOutcome(admin, { operation: "graduate-outcome", student: student.account, kind: "placement", evidence: "Offer letter seen" }),
      /graduating year first/);
    await changeGraduateOutcome(admin, { operation: "graduate-add", student: student.account, year });
    await changeGraduateOutcome(admin, { operation: "graduate-add", student: peer.account, year });
    await assert.rejects(changeGraduateOutcome(admin, { operation: "graduate-add", student: student.account, year: 2098 }), /not already in a graduating year/);
    await assert.rejects(changeGraduateOutcome(admin, { operation: "graduate-add", student: tenant.account, year }), /student of this college/);
    await assert.rejects(changeGraduateOutcome(admin, { operation: "graduate-add", student: faculty.account, year }), /student of this college/);
    await assert.rejects(changeGraduateOutcome(admin, { operation: "graduate-outcome", student: student.account, kind: "placement", evidence: " " }), { name: "ZodError" });
    await changeGraduateOutcome(admin, { operation: "graduate-outcome", student: student.account, kind: "placement", evidence: "Fictional offer letter seen" });
    await changeGraduateOutcome(admin, { operation: "graduate-outcome", student: student.account, kind: "higher_studies", evidence: "Fictional admission letter seen" });
    await assert.rejects(changeGraduateOutcome(admin, { operation: "graduate-outcome", student: student.account, kind: "placement", evidence: "Second offer" }),
      /one current outcome of each type/);
    await assert.rejects(changeGraduateOutcome(principal, { operation: "graduate-add", student: peer.account, year }), /unavailable/);
    await assert.rejects(changeGraduateOutcome({ ...admin, institution: fixtures.otherInstitution }, { operation: "graduate-add", student: peer.account, year }), /unavailable/);

    const row = async (scope: Scope) => (await graduateOutcomeSummary(scope))?.find(s => s.year === year);
    assert.deepEqual(await row(principal), { year, graduates: 2, placement: 1, higher_studies: 1, entrepreneurship: 0, any: 1, none: 1 });
    assert.deepEqual(await row(admin), await row(principal));
    assert.equal(await graduateOutcomeSummary(student), null);
    assert.equal(await graduateOutcomeSummary(faculty), null);
    assert.equal(await graduateRecords(principal), null, "only the office sees individual records");

    const outcome = (await graduateRecords(admin))!.graduates.find(g => g.student_id === student.account)!.outcomes.find(o => o.kind === "higher_studies")!;
    await changeGraduateOutcome(admin, { operation: "graduate-retract", id: outcome.id });
    await assert.rejects(changeGraduateOutcome(admin, { operation: "graduate-retract", id: outcome.id }), /already retracted/);
    assert.deepEqual(await row(principal), { year, graduates: 2, placement: 1, higher_studies: 0, entrepreneurship: 0, any: 1, none: 1 });
    await changeGraduateOutcome(admin, { operation: "graduate-outcome", student: student.account, kind: "higher_studies", evidence: "Corrected fictional admission letter" });
    assert.equal((await row(principal))!.higher_studies, 1);
    const audits = (await owner.query<{ action: string; subject_id: string }>(`SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND actor_id=$2
      AND action LIKE 'career.graduate-%' AND subject_id=$3`, [i, admin.account, student.account])).rows;
    assert.ok(audits.some(a => a.action === "career.graduate-retract"));
  } finally {
    await owner.query("DELETE FROM graduate_cohort_member WHERE institution_id=$1 AND student_id=ANY($2)", [i, students]);
  }
});
