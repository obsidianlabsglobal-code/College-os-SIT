// covers: CR-011, CR-012
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { Pool } from "pg";
import { careerPathway } from "../lib/career-pathways";
import { careerSkills, changeSkillTarget } from "../lib/career-skills";
import { draftCertificate, issueCertificate, revokeCertificate } from "../lib/certificates";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { setPortfolioItem } from "../lib/student-life";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({connectionString: process.env.MIGRATION_DATABASE_URL});
after(async () => Promise.all([db.end(), owner.end()]));
async function actor(alias: string, role: Scope["role"]): Promise<Scope> {
  const {rows: [user]} = await owner.query<{id: string}>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
  return {account: user.id, role, institution: fixtures.institution};
}

test("a private skill goal counts only still-valid evidence owned by the student", async () => {
  const [student, peer, faculty, admin] = await Promise.all([actor("student","student"),actor("outsider","student"),
    actor("faculty","faculty"),actor("admin","admin")]);
  const skill = "Circuit modelling " + randomUUID().slice(0,8);
  const draft = await draftCertificate(admin, { student: student.account, kind: "attendance" });
  const created = {operation:"skill-add", skill};
  try {
    await assert.rejects(async () => changeSkillTarget(faculty, created), /unavailable/);
    await changeSkillTarget(student, created);
    await assert.rejects(changeSkillTarget(student, {...created, skill: skill.toUpperCase()}), /already/);
    const row = (await careerSkills(student))!.targets.find(t => t.skill === skill)!;
    assert.equal(row.evidence, undefined);
    assert.ok(!(await careerSkills(peer))?.targets.some(t => t.skill === skill));
    const pathwaySkill = "Programming";
    await changeSkillTarget(student, {operation:"skill-add",skill:pathwaySkill});
    const pathwayTarget = (await careerSkills(student))!.targets.find(t => t.skill === pathwaySkill)!;
    const project = randomUUID(), open = randomUUID(), unrelated = randomUUID();
    try {
      await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state)
        VALUES ($1,$2,$3,$4,'Internal title','Private project notes','approved')`,
        [fixtures.institution,project,fixtures.department,faculty.account]);
      await owner.query(`INSERT INTO research_opening (institution_id,project_id,public_title,public_summary,deadline,published_by)
        VALUES ($1,$2,'Programming study','Fictional practice',current_date+9,$3)`,[fixtures.institution,project,admin.account]);
      await owner.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by,department_id)
        VALUES ($1,$2,'internship','Programming practice','Fictional','Sample','https://example.org',current_date+9,$4,$5),
               ($1,$3,'internship','Programming for another department','Fictional','Sample','https://example.org',current_date+9,$4,$6)`,
        [fixtures.institution,open,unrelated,admin.account,fixtures.department,fixtures.otherDepartment]);
      const view = await careerPathway(student,pathwayTarget.id);
      assert.ok(view?.courses.some(course => course.id === fixtures.offering));
      assert.ok(view?.openings.some(opening => opening.id === project));
      assert.ok(!JSON.stringify(view).includes("Private project notes"));
      assert.ok(view?.listings.some(listing => listing.id === open));
      assert.ok(!view?.listings.some(listing => listing.id === unrelated));
      assert.equal(await careerPathway(peer,pathwayTarget.id),null);
      assert.equal(await careerPathway({...student,institution:fixtures.otherInstitution},pathwayTarget.id),null);
    } finally {
      await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)",[fixtures.institution,[open,unrelated]]);
      await owner.query("DELETE FROM research_opening WHERE institution_id=$1 AND project_id=$2",[fixtures.institution,project]);
      await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=$2",[fixtures.institution,project]);
      await changeSkillTarget(student,{operation:"skill-remove",target:pathwayTarget.id});
    }
    const link = {operation:"skill-link", target:row.id, source:"certificate", sourceId:draft};
    await assert.rejects(changeSkillTarget(student, link), /unavailable/);
    await assert.rejects(changeSkillTarget(peer, link), /unavailable/);
    await assert.rejects(changeSkillTarget({...student, institution:fixtures.otherInstitution}, link), /unavailable/);
    await issueCertificate(admin,draft);
    await setPortfolioItem(student, {source:"certificate", id:draft, include:true});
    await changeSkillTarget(student,link);
    assert.equal((await careerSkills(student))!.targets.find(t => t.id === row.id)?.evidence?.source_id,draft);
    await revokeCertificate(admin,{certificate:draft,reason:"Fictional test withdrawal"});
    assert.equal((await careerSkills(student))!.targets.find(t => t.id === row.id)?.evidence,undefined);
    const [d] = (await owner.query<{active:boolean}>("UPDATE department SET active=false WHERE institution_id=$1 AND id=$2 AND active RETURNING true AS active",
      [fixtures.institution,fixtures.department])).rows;
    try {
      assert.equal(await careerSkills(student),null);
      await assert.rejects(changeSkillTarget(student,created), /unavailable/);
    } finally {
      if(d) await owner.query("UPDATE department SET active=true WHERE institution_id=$1 AND id=$2",[fixtures.institution,fixtures.department]);
    }
    await changeSkillTarget(student,{operation:"skill-remove",target:row.id});
    assert.ok(!(await careerSkills(student))!.targets.some(t => t.id === row.id));
  } finally {
    await owner.query("DELETE FROM career_skill_target WHERE institution_id=$1 AND student_id=$2 AND skill=$3",[student.institution,student.account,skill]);
    await owner.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND student_id=$2 AND source_id=$3",[student.institution,student.account,draft]);
    await owner.query("DELETE FROM certificate WHERE institution_id=$1 AND id=$2",[student.institution,draft]);
  }
});
