// covers: AGST-009, AGST-010, AGST-011, AGST-013, AGST-014, AGST-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, catalogFor, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { catalog } from "../lib/aura/catalog/index";
import { isoDay } from "../lib/aura/catalog/format";
import { changeOpening } from "../lib/research-openings";
import { changeResearchTeam } from "../lib/research-teams";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { changeTransportTrip } from "../lib/transport/trips";
import { changeDisruption } from "../lib/transport/disruptions";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";
import type { Scope } from "../lib/scope";
import { fixtures as f } from "../scripts/fixtures";
import { actor, clearRuns, owner } from "./aura-catalog-support";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

after(async () => { await Promise.all([owner.end(), db.end()]); });

const i = f.institution;
const ids = ["AGST-009", "AGST-010", "AGST-011", "AGST-013", "AGST-014", "AGST-015"];
const plusDays = (days: number) => {
  const today = isoDay(new Date(), "Asia/Kolkata");
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
};
const people = async () => {
  const [student, outsider, tenant, faculty, hod, admin, principal] = await Promise.all([
    actor("student", "student"), actor("outsider", "student"), actor("tenant", "student", f.otherInstitution),
    actor("faculty", "faculty"), actor("hod", "hod"), actor("admin", "admin"), actor("principal", "principal")]);
  await clearRuns([student, outsider, tenant, faculty, hod, admin, principal]);
  return { student, outsider, tenant, faculty, hod, admin, principal };
};
const preview = async (scope: Scope, key: string, input: Record<string, unknown> = {}) => {
  const id = await runAgent(scope, key, input);
  const run = await agentRun(scope, id);
  assert.ok(run?.preview, `${key} returned a preview`);
  for (const section of run.preview.sections) for (const item of section.items) assert.ok(item.source && (!item.href || (item.href.startsWith("/") && !item.href.includes("workspace="))), key);
  return { id, run, preview: run.preview, text: JSON.stringify(run.preview) };
};
const section = (value: { sections: { heading: string; items: { title: string; detail: string }[] }[] }, heading: string) => {
  const found = value.sections.find(item => item.heading === heading);
  assert.ok(found, `section ${heading}`);
  return found.items;
};

test("the six campus agents are registered for students only, with plain labels", async () => {
  for (const id of ids) {
    const agent = catalog.find(item => item.id === id);
    assert.ok(agent, id);
    assert.deepEqual([...agent.roles], ["student"]);
    assert.equal(agent.version, ["AGST-010", "AGST-011", "AGST-015"].includes(id) ? 2 : 1, `${id} version`);
    assert.equal(agent.mode, "deterministic");
    assert.ok(catalogFor("student").includes(agent));
    for (const role of ["faculty", "hod", "admin", "principal", "transport"] as const) assert.ok(!catalogFor(role).includes(agent), `${id} hidden from ${role}`);
  }
  assert.deepEqual(Object.fromEntries(ids.map(id => [id, catalog.find(item => item.id === id)!.area])),
    { "AGST-009": "student", "AGST-010": "student", "AGST-011": "student", "AGST-013": "campus", "AGST-014": "community", "AGST-015": "student" });
});

test("opportunity radar ranks open competitions, hackathons and club events by typed interest and deadline", async () => {
  const { student, tenant, faculty, admin } = await people();
  const tag = randomUUID().slice(0, 8);
  const listing = { hack: randomUUID(), contest: randomUUID(), withdrawn: randomUUID(), expired: randomUUID(), scholarship: randomUUID(), tenant: randomUUID() };
  const club = randomUUID(), open = randomUUID(), members = randomUUID();
  try {
    const insert = (institution: string, id: string, kind: string, title: string, deadline: string, by: string) => owner.query(
      `INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by)
       VALUES ($1,$2,$3,$4,'Fictional Sponsor','Open to all students of the college.','https://example.org/fictional',$6,$5)`, [institution, id, kind, title, by, deadline]);
    await insert(i, listing.hack, "hackathon", `Robotics hackathon ${tag}`, plusDays(20), admin.account);
    await insert(i, listing.contest, "competition", `Poster contest ${tag}`, plusDays(3), admin.account);
    await insert(i, listing.withdrawn, "competition", `Withdrawn contest ${tag}`, plusDays(4), admin.account);
    await owner.query("UPDATE opportunity_listing SET withdrawn_at=now(),withdrawn_by=$3,withdrawal_reason='Fictional' WHERE institution_id=$1 AND id=$2", [i, listing.withdrawn, admin.account]);
    await insert(i, listing.expired, "hackathon", `Expired hackathon ${tag}`, plusDays(-2), admin.account);
    await insert(i, listing.scholarship, "scholarship", `Scholarship ${tag}`, plusDays(5), admin.account);
    await insert(f.otherInstitution, listing.tenant, "hackathon", `Tenant robotics hackathon ${tag}`, plusDays(6), tenant.account);
    await owner.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
      VALUES ($1,$2,$3,'technical',$4,'Fictional','Fictional','open','campus','approved')`, [i, club, admin.account, `Maker club ${tag}`]);
    await owner.query("INSERT INTO club (institution_id,id) VALUES ($1,$2)", [i, club]);
    for (const [id, title, audience] of [[open, `Robotics build night ${tag}`, "eligible"], [members, `Members only night ${tag}`, "club"]])
      await owner.query(`INSERT INTO club_event (institution_id,id,club_id,author_id,title,location,requirements,audience,starts_at,ends_at,capacity,state,published_at)
        VALUES ($1,$2,$3,$4,$5,'Fictional lab','None',$6,now()+interval '2 days',now()+interval '2 days 2 hours',40,'registration_open',now())`, [i, id, club, admin.account, title, audience]);

    await assert.rejects(() => runAgent(faculty, "opportunity-radar", {}), /unavailable/);
    await assert.rejects(() => runAgent({ ...tenant, institution: i }, "opportunity-radar", {}), /unavailable/);
    await assert.rejects(() => runAgent(student, "opportunity-radar", { kind: "internship" }));

    const ranked = await preview(student, "opportunity-radar", { interest: "Robotics", kind: "any" });
    assert.equal(ranked.run.state, "answered");
    assert.deepEqual(ranked.run.tools, ["list_competitions", "list_hackathons", "list_club_events"]);
    const listings = section(ranked.preview, "Competitions and hackathons").filter(item => item.title.endsWith(tag)).map(item => item.title);
    assert.deepEqual(listings, [`Robotics hackathon ${tag}`, `Poster contest ${tag}`], "a matching listing ranks above an earlier deadline");
    assert.match(section(ranked.preview, "Competitions and hackathons").find(item => item.title.startsWith("Robotics"))!.detail, /Hackathon · Fictional Sponsor · Closes .+ \(in 20 days\) · Matches robotics/);
    const events = section(ranked.preview, "Club events coming up").filter(item => item.title.endsWith(tag));
    assert.deepEqual(events.map(item => item.title), [`Robotics build night ${tag}`]);
    assert.match(ranked.text, new RegExp(`/clubverse/${club}`));
    for (const hidden of ["Withdrawn contest", "Expired hackathon", "Scholarship", "Tenant robotics hackathon", "Members only night"]) assert.ok(!ranked.text.includes(`${hidden} ${tag}`), hidden);
    assert.match(ranked.preview.summary, /match/);

    const byDate = await preview(student, "opportunity-radar", {});
    assert.deepEqual(section(byDate.preview, "Competitions and hackathons").filter(item => item.title.endsWith(tag)).map(item => item.title),
      [`Poster contest ${tag}`, `Robotics hackathon ${tag}`], "without interests the earliest deadline comes first");
    const hackathons = await preview(student, "opportunity-radar", { kind: "hackathon" });
    assert.deepEqual(hackathons.run.tools, ["list_hackathons", "list_club_events"]);
    assert.ok(!hackathons.text.includes(`Poster contest ${tag}`));

    const other = await preview(tenant, "opportunity-radar", { interest: "robotics" });
    assert.ok(other.text.includes(`Tenant robotics hackathon ${tag}`));
    assert.ok(!other.text.includes(`Robotics hackathon ${tag}`) && !other.text.includes(`Robotics build night ${tag}`), "another college sees none of these records");
  } finally {
    await owner.query("DELETE FROM club_event WHERE institution_id=$1 AND club_id=$2", [i, club]);
    await owner.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [i, club]);
    await owner.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [i, club]);
    await owner.query("DELETE FROM opportunity_listing WHERE id=ANY($1)", [Object.values(listing)]);
  }
});

test("scholarship assistant checks each requirement against the student's own verified records", async () => {
  const { student, outsider, tenant, faculty, admin } = await people();
  const tag = randomUUID().slice(0, 8);
  const listing = randomUUID(), room = randomUUID(), session = randomUUID(), certificate = randomUUID(), policy = randomUUID();
  const facultyAccount = faculty.account;
  try {
    await owner.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by)
      VALUES ($1,$2,'scholarship',$3,'Fictional Trust',$4,'https://example.org/fictional-award',$6,$5)`,
    [i, listing, `Merit award ${tag}`, "Open to first-year students with at least 75% attendance. Attach a bonafide certificate. Family income below a set limit.", admin.account, plusDays(15)]);
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [i, room, `Scholarship room ${tag}`]);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange(now()-interval '5 hours',now()-interval '4 hours'),'conducted',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, session, f.offering, facultyAccount, room]);
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, session, facultyAccount]);
    await owner.query("INSERT INTO class_attendance_mark VALUES ($1,$2,1,$3,'present')", [i, session, student.account]);
    await owner.query("INSERT INTO person_detail (institution_id,account_id,semester) VALUES ($1,$2,1)", [i, student.account]);
    await owner.query(`INSERT INTO certificate (institution_id,id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
      VALUES ($1,$2,$3,'bonafide','Fictional bonafide','[]','issued',$4,$4,now(),$5)`, [i, certificate, student.account, admin.account, `FIC-${tag}`]);

    await assert.rejects(() => runAgent(faculty, "scholarship-assistant", {}), /unavailable/);
    await assert.rejects(() => runAgent(student, "scholarship-assistant", { scholarship: "not-an-id" }));
    const agent = catalog.find(item => item.id === "AGST-010")!;
    assert.ok((await agent.options!(student)).scholarships.some(option => option.value === listing));
    assert.deepEqual(await agent.options!(faculty), { scholarships: [] });

    const own = await preview(student, "scholarship-assistant", { scholarship: listing });
    assert.equal(own.run.state, "answered");
    assert.deepEqual(own.run.tools, ["list_scholarships", "list_college_schemes", "list_scholarship_policies", "read_attendance_eligibility", "read_own_attendance", "read_own_record", "list_own_certificates"],
      "marks are not read when no requirement names a marks percentage");
    const checks = section(own.preview, `Merit award ${tag}`);
    assert.match(checks[0].title, /Fictional Trust · Closes .+ \(in 15 days\)/);
    const status = Object.fromEntries(checks.slice(1).map(item => [item.title, item.detail.split(" · ")[0]]));
    assert.deepEqual(status, {
      "Enrolled as a current student": "Met", "Attendance of at least 75%": "Met", "Studying in first year": "Met",
      "Bonafide (enrollment) certificate": "Met", "Personal documents": "Cannot be checked here",
    });
    assert.match(checks.find(item => item.title.startsWith("Attendance"))!.detail, /100\.0% \(Introduction to Programming\)/);
    assert.match(own.preview.summary, /Checked 1 open scholarship listing: 4 requirements met, 0 not met and 1 that need/);

    const other = await preview(outsider, "scholarship-assistant", { scholarship: listing });
    const theirs = Object.fromEntries(section(other.preview, `Merit award ${tag}`).slice(1).map(item => [item.title, item.detail.split(" · ")[0]]));
    assert.deepEqual(theirs, {
      "Enrolled as a current student": "Met", "Attendance of at least 75%": "Cannot be checked here", "Studying in first year": "Cannot be checked here",
      "Bonafide (enrollment) certificate": "Not met", "Personal documents": "Cannot be checked here",
    });
    assert.ok(!other.text.includes("100.0%") && !other.text.includes("Issued on"), "another student's records do not appear");

    const gone = await preview(student, "scholarship-assistant", { scholarship: randomUUID() });
    assert.match(gone.preview.summary, /no longer open/);

    // Another college has no listing; its approved scholarship policy is checked instead, and nothing of ours leaks.
    await owner.query("INSERT INTO policy (institution_id,id,kind,title,audience,created_by) VALUES ($1,$2,'general',$3,'students',$4)",
      [f.otherInstitution, policy, `Scholarship rules ${tag}`, tenant.account]);
    await owner.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at,decision_reason)
      VALUES ($1,$2,1,'Fictional fee waiver for students in semester 3 with a university seat number.','approved',$3,$3,now(),'Approved')`, [f.otherInstitution, policy, tenant.account]);
    const fallback = await preview(tenant, "scholarship-assistant", {});
    const rules = section(fallback.preview, `Scholarship rules ${tag}`);
    assert.equal(rules[0].title, "Approved policy, version 1");
    assert.deepEqual(rules.slice(1).map(item => item.title), ["Enrolled as a current student", "Studying in semester 3", "University seat number on record"]);
    assert.match(fallback.preview.summary, /approved scholarship policy/);
    assert.ok(!fallback.text.includes(`Merit award ${tag}`), "another college's listing does not appear");
  } finally {
    await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=$2", [f.otherInstitution, policy]);
    await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id=$2", [f.otherInstitution, policy]);
    await owner.query("DELETE FROM certificate WHERE institution_id=$1 AND id=$2", [i, certificate]);
    await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [i, student.account]);
    await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2", [i, session]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2", [i, session]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, session]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
    await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=$2", [i, listing]);
  }
});

test("scholarship assistant checks a marks percentage only against the student's own published marks", async () => {
  const { student, outsider, tenant, admin } = await people();
  const tag = randomUUID().slice(0, 8), temp = randomUUID();
  const scholar: Scope = { account: temp, role: "student", institution: i };
  const listing = { sixty: randomUUID(), aggregate: randomUUID(), merit: randomUUID() };
  const assignments: string[] = [];
  const grade = async (max: number, marks: number, published: boolean) => {
    const { rows: [a] } = await owner.query(`INSERT INTO assignment (institution_id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$2,$3,'Fictional task.',now()-interval '1 day',$4,now()-interval '3 days') RETURNING id`, [i, f.offering, `Assistant marks ${tag}`, max]);
    assignments.push(a.id);
    const { rows: [s] } = await owner.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
      VALUES ($1,$2,$3,'Fictional answer.',now()-interval '2 days',gen_random_uuid()) RETURNING id`, [i, a.id, temp]);
    await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,$3,'Fictional feedback.',$4)",
      [i, s.id, marks, published ? new Date() : null]);
  };
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [temp, `Fictional applicant ${tag}`, `${temp}@nexus.example.invalid`]);
  let scheme = "";
  try {
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [i, temp]);
    await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [i, f.offering, temp]);
    await owner.query("INSERT INTO person_detail (institution_id,account_id,semester) VALUES ($1,$2,4)", [i, temp]);
    for (const [id, title, wording] of [[listing.sixty, "Steady scorer award", "Students in semester 4 with at least 60% marks. CGPA of 7 or above preferred."],
      [listing.aggregate, "Aggregate award", "Aggregate of 65 percent or more."], [listing.merit, "Merit award", "Awarded on merit."]])
      await owner.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by)
        VALUES ($1,$2,'scholarship',$3,'Fictional Trust',$4,'https://example.org/fictional-award',$6,$5)`, [i, id, `${title} ${tag}`, wording, admin.account, plusDays(12)]);
    scheme = (await owner.query(`INSERT INTO scholarship_scheme (institution_id,name,sponsor,summary,min_semester,max_semester,closes_on,posted_by,min_marks_percent)
      VALUES ($1,$2,'Fictional Education Trust','Support for steady results.',3,5,$3,$4,62) RETURNING id`, [i, `College grant ${tag}`, plusDays(9), admin.account])).rows[0].id;
    const agent = catalog.find(item => item.id === "AGST-010")!;
    const options = (await agent.options!(scholar)).scholarships;
    assert.ok(options.some(option => option.value === scheme && option.label === `College grant ${tag} (college scheme)`));
    const status = (run: Awaited<ReturnType<typeof preview>>, heading: string) =>
      Object.fromEntries(section(run.preview, heading).slice(1).map(item => [item.title, item.detail.split(" · ")[0]]));

    // No published marks yet: wording is left to the sponsor; the college's own minimum is not met, as the office check records it.
    await grade(40, 40, false);
    const before = await preview(scholar, "scholarship-assistant", { scholarship: listing.sixty });
    assert.equal(status(before, `Steady scorer award ${tag}`)["Marks of at least 60%"], "Cannot be checked here");
    assert.match(before.text, /no published marks on your current courses yet/);
    const schemeBefore = await preview(scholar, "scholarship-assistant", { scholarship: scheme });
    assert.equal(status(schemeBefore, `College grant ${tag}`)["Published marks of at least 62%"], "Not met");

    // Published: 25 of 40 and 12 of 20 make 37 of 60, which is 61.66...%, shown as 61.6%. The 40-mark draft never counts.
    await grade(40, 25, true);
    await grade(20, 12, true);
    const sixty = await preview(scholar, "scholarship-assistant", { scholarship: listing.sixty });
    assert.deepEqual(sixty.run.tools.at(-1), "read_own_published_marks");
    assert.deepEqual(status(sixty, `Steady scorer award ${tag}`), { "Enrolled as a current student": "Met", "Studying in semester 4": "Met",
      "Marks of at least 60%": "Met", "Grade point average": "Cannot be checked here" });
    const detail = section(sixty.preview, `Steady scorer award ${tag}`).find(item => item.title === "Marks of at least 60%")!.detail;
    assert.equal(detail, "Met · Your published marks come to 61.6%. Counted: 37 of 60 marks from 2 published results in Introduction to Programming. Marks not yet published are not counted. The sponsor may also look at university results.");
    assert.match(section(sixty.preview, "What this assistant cannot check").find(item => item.title === "Marks NEXUS counts")!.detail, /61\.6%, 37 of 60 marks from 2 published results in 1 current course/);

    const aggregate = await preview(scholar, "scholarship-assistant", { scholarship: listing.aggregate });
    assert.deepEqual(status(aggregate, `Aggregate award ${tag}`), { "Enrolled as a current student": "Met", "Marks of at least 65%": "Not met" });
    const merit = await preview(scholar, "scholarship-assistant", { scholarship: listing.merit });
    assert.deepEqual(status(merit, `Merit award ${tag}`), { "Enrolled as a current student": "Met", "Marks or grade criteria": "Cannot be checked here" });
    assert.ok(!merit.run.tools.includes("read_own_published_marks"), "no marks percentage named, so marks are not read");

    const college = await preview(scholar, "scholarship-assistant", { scholarship: scheme });
    assert.deepEqual(status(college, `College grant ${tag}`), { "Enrolled as a current student": "Met", "Studying in semesters 3 to 5": "Met", "Published marks of at least 62%": "Not met" });
    assert.match(college.preview.summary, /Checked 1 open college scheme: 2 requirements met, 1 not met and 0 that need proof outside NEXUS/);
    assert.equal(college.preview.sections.find(item => item.heading === `College grant ${tag}`)!.items[0].href, "/scholarships");

    // Other students see only their own marks, and another college sees neither the scheme nor these marks.
    for (const other of [student, outsider]) {
      const theirs = await preview(other, "scholarship-assistant", { scholarship: listing.sixty });
      assert.ok(!theirs.text.includes("37 of 60") && !theirs.text.includes("61.6%"), "another student's marks do not appear");
    }
    const elsewhere = await preview(tenant, "scholarship-assistant", { scholarship: scheme });
    assert.match(elsewhere.preview.summary, /no longer open/);
    assert.ok(!elsewhere.text.includes(`College grant ${tag}`) && !elsewhere.text.includes("37 of 60"));
  } finally {
    await clearRuns([scholar]);
    await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND student_id=$2)", [i, temp]);
    await owner.query("DELETE FROM submission WHERE institution_id=$1 AND student_id=$2", [i, temp]);
    await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2)", [i, assignments]);
    if (scheme) await owner.query("DELETE FROM scholarship_scheme WHERE institution_id=$1 AND id=$2", [i, scheme]);
    await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(listing)]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (actor_id=$2 OR subject_id=$2)", [i, temp]);
    await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [i, temp]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2", [i, temp]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", [i, temp]);
    await owner.query('DELETE FROM "user" WHERE id=$1', [temp]);
  }
});

test("project discovery lists opt-in openings, teams and mentors without other students' names", async () => {
  const { student, outsider, tenant, faculty, hod } = await people();
  const replacement = await actor("replacement", "faculty");
  const tag = randomUUID().slice(0, 8);
  const project = randomUUID(), otherDepartment = randomUUID();
  try {
    await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state)
      VALUES ($1,$2,$4,$6,'Internal research','Private proposal','approved'),($1,$3,$5,$6,'Other department','Private proposal','approved')`,
    [i, project, otherDepartment, f.department, f.otherDepartment, faculty.account]);
    await changeOpening(hod, { operation: "publish", project, expected: 0, title: `Robot localization opening ${tag}`, summary: "Fictional study of robot localization.", deadline: "2099-01-01" });
    await changeResearchTeam(faculty, { operation: "create", project, title: `Localization team ${tag}`, capacity: 3 });
    await changeResearchTeam(outsider, { operation: "join", project });
    await owner.query("INSERT INTO mentor_listing (institution_id,faculty_id,expertise,state) VALUES ($1,$2,$3,'published'),($1,$4,$5,'pending')",
      [i, faculty.account, `Fictional robotics mentoring ${tag}`, replacement.account, `Pending mentoring ${tag}`]);

    await assert.rejects(() => runAgent(faculty, "project-discovery", {}), /unavailable/);
    const found = await preview(student, "project-discovery", { interest: "robotics localization" });
    assert.deepEqual(found.run.tools, ["list_research_openings", "list_research_teams", "list_mentor_listings"]);
    const opening = section(found.preview, "Research openings").find(item => item.title === `Robot localization opening ${tag}`);
    assert.match(opening!.detail, /Electronics and Communication Engineering · Led by Riya Rao · Closes 1 Jan 2099 .+ · Matches localization/);
    assert.ok(!found.text.includes("Private proposal") && !found.text.includes("Other department"));
    assert.equal(section(found.preview, "Teams with open places").find(item => item.title === `Localization team ${tag}`)?.detail, "1 of 3 places taken · Matches localization");
    assert.ok(!found.text.includes("Neel Das"), "team members' names are never shown");
    assert.ok(section(found.preview, "Mentors who offer guidance").some(item => item.title === "Riya Rao" && item.detail.includes(`Fictional robotics mentoring ${tag}`)));
    assert.ok(!found.text.includes(`Pending mentoring ${tag}`), "listings awaiting review are not shown");

    const member = await preview(outsider, "project-discovery", {});
    assert.deepEqual(section(member.preview, "Teams you are in").filter(item => item.title.endsWith(tag)).map(item => item.title), [`Localization team ${tag}`]);
    assert.ok(!section(member.preview, "Teams with open places").some(item => item.title.endsWith(tag)));

    const other = await preview(tenant, "project-discovery", { interest: "robotics" });
    assert.ok(!other.text.includes(tag), "another college sees none of these records");
  } finally {
    await owner.query("DELETE FROM mentor_listing WHERE institution_id=$1 AND faculty_id=ANY($2) AND expertise LIKE $3", [i, [faculty.account, replacement.account], `%${tag}`]);
    await owner.query("DELETE FROM research_team_member WHERE institution_id=$1 AND project_id=$2", [i, project]);
    await owner.query("DELETE FROM research_team WHERE institution_id=$1 AND project_id=$2", [i, project]);
    await owner.query("DELETE FROM research_opening WHERE institution_id=$1 AND project_id=$2", [i, project]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id IN ($2,$3)", [i, project, otherDepartment]);
  }
});

test("campus transport reads only the rider's own route, today's trip and delay notices", async () => {
  const { student, outsider, tenant, faculty } = await people();
  const tag = randomUUID().slice(0, 8), code = `AURA-${tag}`, title = `Fixture aura bus ${tag}`;
  const gate = await grantFakeTransportOffice(owner);
  const office: Scope = { institution: i, role: "transport", account: gate.account };
  let trip = "", incident = "";
  try {
    const route = await changeTransportCatalog(office, { operation: "create-route", code, title, direction: "inbound" });
    await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0, stops: fictionalTransportRoutes[0].stops });
    const vehicle = await changeTransportCatalog(office, { operation: "create-vehicle", title, seats: 36, capacity: 40 });
    const today = isoDay(new Date(), "Asia/Kolkata");
    const weekday = ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const schedule = await changeTransportCatalog(office, { operation: "create-schedule", route, vehicle, weekday, departure: "07:20" });
    const stop = (await transportCatalog(student))!.routes.find(item => item.id === route)!.stops[1];
    await changeTransportCatalog(student, { operation: "student-choice", route, stop: stop.id });

    await assert.rejects(() => runAgent(faculty, "campus-transport", {}), /unavailable/);
    await assert.rejects(() => runAgent(student, "campus-transport", { route }), "unknown fields are rejected");
    const before = await preview(student, "campus-transport");
    assert.deepEqual(before.run.tools, ["read_own_route_choice", "read_own_active_trip", "list_own_delay_notices", "list_own_replacement_buses"]);
    assert.deepEqual(section(before.preview, "Your route and stop").map(item => item.title), [`${code} · ${title}`]);
    assert.match(section(before.preview, "Your route and stop")[0].detail, /To college · Your stop: Fern Square, about 5 minutes after departure/);
    assert.deepEqual(section(before.preview, "Today's service").map(item => item.title), ["Departs 7:20 AM"]);
    assert.match(before.preview.summary, new RegExp(`Your bus is ${code} to Fern Square\\. 1 departure today\\. No delay notices`));

    trip = await changeTransportTrip(office, { operation: "create-trip", schedule, day: today, mode: "simulated" });
    await changeTransportTrip(office, { operation: "start-trip", trip });
    incident = await changeDisruption(office, { operation: "open-disruption", trip, kind: "puncture", stop: stop.id, clock: "update",
      when: new Date(Date.now() + 120_000).toISOString(), action: "wait_at_stop" });
    const during = await preview(student, "campus-transport");
    assert.deepEqual(during.run.tools, ["read_own_route_choice", "read_own_active_trip", "read_own_trip_timeline", "list_own_delay_notices", "list_own_replacement_buses"]);
    const running = section(during.preview, "Today's service")[0];
    assert.equal(running.title, `${title} bus is running`);
    assert.match(running.detail, /Scheduled at Fern Square at 7:25 AM · No bus position yet · Practice trip/);
    const notices = section(during.preview, "Delay notices this week");
    assert.equal(notices.length, 1);
    assert.match(notices[0].detail, /^Unread · .*flat tyre/);
    assert.match(during.preview.summary, /A trip is running now\. 1 transport notice this week, 1 unread\./);

    const other = await preview(outsider, "campus-transport");
    assert.match(other.preview.summary, /You have not chosen a route and stop yet/);
    assert.ok(!other.text.includes(code) && !other.text.includes("flat tyre"), "another rider's trip and notices do not appear");
    const elsewhere = await preview(tenant, "campus-transport");
    assert.ok(!elsewhere.text.includes(code) && !elsewhere.text.includes("flat tyre"));

    await owner.query("UPDATE department SET active=false WHERE institution_id=$1 AND id=$2", [i, f.department]);
    const off = await preview(student, "campus-transport");
    assert.deepEqual(off.run.tools, ["read_own_route_choice"]);
    assert.match(off.preview.summary, /not switched on for your department/);
  } finally {
    await owner.query("UPDATE department SET active=true WHERE institution_id=$1 AND id=$2", [i, f.department]);
    if (incident) {
      const { rows: [row] } = await owner.query<{ case_id: string }>("SELECT case_id FROM transport_disruption WHERE institution_id=$1 AND id=$2", [i, incident]);
      for (const table of ["transport_update_warning", "transport_disruption_receipt", "transport_disruption_notice"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id=$2`, [i, incident]);
      await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2", [i, incident]);
      if (row) await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2", [i, row.case_id]);
    }
    if (trip) {
      for (const table of ["transport_pickup_alert", "transport_boarding", "transport_latest_position", "transport_position", "transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=$2`, [i, trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2", [i, trip]);
    }
    await clearTransportFixture(owner, [code], [title], gate);
  }
});

test("club discovery ranks recognized clubs by interest and shows only the student's own membership", async () => {
  const { student, outsider, tenant, faculty, admin } = await people();
  const tag = randomUUID().slice(0, 8);
  const clubs = { robotics: randomUUID(), drama: randomUUID(), staff: randomUUID(), paused: randomUUID(), tenant: randomUUID() };
  const rows: [string, string, string, string, string, string, string][] = [
    [i, clubs.robotics, "technical", `Robotics circle ${tag}`, "Build robots together.", "open", "campus"],
    [i, clubs.drama, "creative", `Drama society ${tag}`, "Stage plays every term.", "approval", "students"],
    [i, clubs.staff, "academic", `Staff reading ${tag}`, "Faculty reading group.", "open", "faculty"],
    [i, clubs.paused, "technical", `Paused robotics ${tag}`, "Suspended club.", "open", "campus"],
    [f.otherInstitution, clubs.tenant, "technical", `Tenant robotics ${tag}`, "Another college.", "open", "campus"],
  ];
  try {
    for (const [institution, id, category, name, purpose, joining, audience] of rows) {
      await owner.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
        VALUES ($1,$2,$3,$4,$5,$6,'Fictional',$7,$8,'approved')`, [institution, id, institution === i ? admin.account : tenant.account, category, name, purpose, joining, audience]);
      await owner.query("INSERT INTO club (institution_id,id,state) VALUES ($1,$2,$3)", [institution, id, id === clubs.paused ? "suspended" : "active"]);
    }
    await owner.query("INSERT INTO club_member (institution_id,club_id,account_id,state) VALUES ($1,$2,$3,'active'),($1,$4,$5,'active')",
      [i, clubs.robotics, student.account, clubs.drama, outsider.account]);
    await owner.query("INSERT INTO club_department (institution_id,club_id,department_id,linked_by) VALUES ($1,$2,$3,$4)", [i, clubs.robotics, f.department, admin.account]);

    await assert.rejects(() => runAgent(faculty, "club-discovery", {}), /unavailable/);
    const found = await preview(student, "club-discovery", { interest: "robots" });
    assert.deepEqual(found.run.tools, ["list_recognized_clubs", "list_own_club_memberships", "list_club_departments"]);
    const mine = section(found.preview, "Your clubs").filter(item => item.title.endsWith(tag));
    assert.deepEqual(mine.map(item => item.title), [`Robotics circle ${tag}`]);
    assert.match(mine[0].detail, /^You are a member · Technical and engineering · Open to join · Electronics and Communication Engineering · Matches robots/);
    const others = section(found.preview, "Other recognized clubs").filter(item => item.title.endsWith(tag));
    assert.deepEqual(others.map(item => item.title), [`Drama society ${tag}`]);
    assert.match(others[0].detail, /^Not a member · Cultural and creative · Join on approval/, "another student's membership does not show");
    for (const hidden of ["Staff reading", "Paused robotics", "Tenant robotics"]) assert.ok(!found.text.includes(hidden), hidden);

    const creative = await preview(student, "club-discovery", { category: "creative" });
    assert.deepEqual([...section(creative.preview, "Your clubs"), ...section(creative.preview, "Clubs you can join")].filter(item => item.title.endsWith(tag)).map(item => item.title), [`Drama society ${tag}`]);
    const theirs = await preview(outsider, "club-discovery", {});
    assert.deepEqual(section(theirs.preview, "Your clubs").filter(item => item.title.endsWith(tag)).map(item => item.title), [`Drama society ${tag}`]);
    const other = await preview(tenant, "club-discovery", {});
    assert.ok(other.text.includes(`Tenant robotics ${tag}`) && !other.text.includes(`Robotics circle ${tag}`));
    const agent = catalog.find(item => item.id === "AGST-014")!;
    assert.ok((await agent.options!(student)).categories.some(option => option.value === "technical"));
  } finally {
    await owner.query("DELETE FROM club_department WHERE institution_id=$1 AND club_id=$2", [i, clubs.robotics]);
    await owner.query("DELETE FROM club_member WHERE club_id=ANY($1)", [Object.values(clubs)]);
    await owner.query("DELETE FROM club WHERE id=ANY($1)", [Object.values(clubs)]);
    await owner.query("DELETE FROM club_proposal WHERE id=ANY($1)", [Object.values(clubs)]);
  }
});

test("personal portfolio groups verified records and adds one only after the owner confirms", async () => {
  const { student, outsider, tenant, faculty, admin } = await people();
  const tag = randomUUID().slice(0, 8);
  const certs = { bonafide: randomUUID(), attendance: randomUUID(), draft: randomUUID(), theirs: randomUUID() };
  const count = async () => Number((await owner.query("SELECT count(*) FROM portfolio_item WHERE institution_id=$1 AND student_id=$2", [i, student.account])).rows[0].count);
  try {
    const issue = (id: string, account: string, kind: string, issued: boolean) => owner.query(
      `INSERT INTO certificate (institution_id,id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
       VALUES ($1,$2,$3,$4,'Fictional certificate','[]',$5,$6,$7,$8,$9)`,
      [i, id, account, kind, issued ? "issued" : "draft", admin.account, issued ? admin.account : null, issued ? new Date() : null, issued ? `PF-${tag}-${id.slice(0, 4)}` : null]);
    await issue(certs.bonafide, student.account, "bonafide", true);
    await issue(certs.attendance, student.account, "attendance", true);
    await issue(certs.draft, student.account, "results", false);
    await issue(certs.theirs, outsider.account, "results", true);
    const before = await count();

    await assert.rejects(() => runAgent(faculty, "personal-portfolio", {}), /unavailable/);
    await assert.rejects(() => runAgent(student, "personal-portfolio", { add: "grade:anything" }));
    const agent = catalog.find(item => item.id === "AGST-015")!;
    const values = (await agent.options!(student)).records.map(option => option.value);
    assert.ok(values.includes(`certificate:${certs.bonafide}`) && !values.includes(`certificate:${certs.theirs}`) && !values.includes(`certificate:${certs.draft}`));

    const review = await preview(student, "personal-portfolio", {});
    assert.equal(review.run.state, "answered");
    assert.deepEqual(review.run.tools, ["list_verified_records", "list_own_certificates", "list_outcome_evidence"]);
    const certificates = section(review.preview, "Certificates");
    assert.deepEqual(certificates.map(item => item.title).sort(), ["Attendance certificate", "Bonafide (enrollment) certificate"]);
    assert.ok(certificates.every(item => item.detail.startsWith("Not in your portfolio yet · Issued")));
    assert.ok(!review.text.includes("Published results certificate"), "drafts and another student's certificates are not shown");
    assert.deepEqual(review.preview.sections.map(item => item.heading), ["Your portfolio in its saved order", "Certificates", "Project milestones", "Published results", "Sports", "Course outcomes you have attained"]);

    const notMine = await preview(student, "personal-portfolio", { add: `certificate:${certs.theirs}` });
    assert.equal(notMine.run.state, "answered");
    assert.match(notMine.preview.summary, /not one of your verified records/);

    const id = await runAgent(student, "personal-portfolio", { add: `certificate:${certs.bonafide}` });
    const run = await agentRun(student, id);
    assert.equal(run?.state, "awaiting_confirmation");
    assert.deepEqual(run?.draft?.fields, { record: `certificate:${certs.bonafide}` });
    assert.equal(await count(), before, "nothing is saved before confirmation");
    await assert.rejects(() => decideAgentRun(outsider, id, "confirmed"), /unavailable/);
    await assert.rejects(() => decideAgentRun(tenant, id, "confirmed"), /unavailable/);
    await assert.rejects(() => decideAgentRun(student, id, "confirmed", { record: `certificate:${certs.theirs}` }), /own fields/);
    assert.equal((await agentRun(student, id))?.state, "awaiting_confirmation", "a refused edit saves nothing and keeps the draft");
    assert.equal(await count(), before);
    const saved = await decideAgentRun(student, id, "confirmed");
    assert.deepEqual(saved, { entity: certs.bonafide, href: "/profile", message: "Added to your portfolio." });
    assert.equal(await count(), before + 1, "confirmation saves exactly one portfolio entry");
    assert.equal((await owner.query("SELECT 1 FROM portfolio_item WHERE institution_id=$1 AND student_id=$2 AND source='certificate' AND source_id=$3", [i, student.account, certs.bonafide])).rowCount, 1);
    assert.equal((await agentRun(student, id))?.state, "confirmed");

    const after = await preview(student, "personal-portfolio", {});
    assert.match(section(after.preview, "Certificates")[0].detail, /^In your portfolio · Issued/);
    const again = await preview(student, "personal-portfolio", { add: `certificate:${certs.bonafide}` });
    assert.match(again.preview.summary, /already in your portfolio/);
    assert.equal(again.run.state, "answered");

    const cancelled = await runAgent(student, "personal-portfolio", { add: `certificate:${certs.attendance}` });
    assert.equal(await decideAgentRun(student, cancelled, "cancelled"), null);
    await assert.rejects(() => decideAgentRun(student, cancelled, "confirmed"), /no longer waiting/);
    assert.equal(await count(), before + 1, "a cancelled draft saves nothing");

    const theirs = await preview(outsider, "personal-portfolio", {});
    assert.deepEqual(section(theirs.preview, "Certificates").map(item => item.title), ["Published results certificate"]);
    const elsewhere = await preview(tenant, "personal-portfolio", {});
    assert.deepEqual(section(elsewhere.preview, "Certificates"), []);
  } finally {
    await owner.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND source_id=ANY($2)", [i, Object.values(certs)]);
    await owner.query("DELETE FROM certificate WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(certs)]);
  }
});
