// covers: CR-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { Pool } from "pg";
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
