// covers: SL-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { portfolioView, setPortfolioItem } from "../lib/student-life";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "admin", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("a verified club achievement can be included; an evidenced skill shows with it; readers follow profile visibility", async () => {
  const i = f.institution, club = randomUUID(), event = randomUUID(), event2 = randomUUID(), tag = randomUUID().slice(0, 6);
  const asha = as("student", "student"), neel = as("outsider", "student"), riya = as("faculty", "faculty");
  const verified = randomUUID(), declined = randomUUID(), others = randomUUID();
  const { rows: [profile] } = await owner.query("SELECT visibility FROM student_profile WHERE institution_id=$1 AND student_id=$2", [i, asha.account]);
  try {
    await owner.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
      VALUES ($1,$2,$3,'technical',$4,'Fictional','Fictional','open','campus','approved')`, [i, club, id.get("admin"), `Circuits club ${tag}`]);
    await owner.query("INSERT INTO club (institution_id,id) VALUES ($1,$2)", [i, club]);
    await owner.query("INSERT INTO club_member (institution_id,club_id,account_id,state) VALUES ($1,$2,$3,'active'),($1,$2,$4,'active')", [i, club, asha.account, neel.account]);
    await owner.query(`INSERT INTO club_event (institution_id,id,club_id,author_id,title,location,requirements,audience,starts_at,ends_at,capacity,state)
      VALUES ($1,$2,$3,$4,$5,'Fictional lab','None','club',now()-interval '3 days',now()-interval '3 days'+interval '2 hours',40,'completed')`,
    [i, event, club, id.get("admin"), `PCB workshop ${tag}`]);
    await owner.query(`INSERT INTO club_achievement (institution_id,club_id,id,account_id,event_id,title,checked_by,checked_at,decision) VALUES
      ($1,$2,$3,$5,$4,'Led the soldering bench',$7,now(),'verified'),
      ($1,$2,$8,$6,$4,'Neel helped out',$7,now(),'verified')`, [i, club, verified, event, asha.account, neel.account, id.get("admin"), others]);
    await owner.query(`INSERT INTO club_event (institution_id,id,club_id,author_id,title,location,requirements,audience,starts_at,ends_at,capacity,state)
      VALUES ($1,$2,$3,$4,'Second workshop','Fictional lab','None','club',now()-interval '2 days',now()-interval '2 days'+interval '2 hours',40,'completed')`,
    [i, event2, club, id.get("admin")]);
    await owner.query(`INSERT INTO club_achievement (institution_id,club_id,id,account_id,event_id,title,checked_by,checked_at,decision)
      VALUES ($1,$2,$3,$4,$5,'Claimed without attending',$6,now(),'declined')`, [i, club, declined, asha.account, event2, id.get("admin")]);

    const mine = (await portfolioView(asha, asha.account))!.filter(e => e.source === "club");
    assert.deepEqual(mine.map(e => [e.source_id, e.title, e.included]), [[verified, "Club achievement: Led the soldering bench", false]], "only own verified claims");
    await assert.rejects(setPortfolioItem(asha, { source: "club", id: others, include: true }), /Only your own/);
    await assert.rejects(setPortfolioItem(neel, { source: "club", id: verified, include: true }), /Only your own/);
    await assert.rejects(setPortfolioItem(riya, { source: "club", id: verified, include: true }), /unavailable|out of date|can do this/);
    await assert.rejects(setPortfolioItem(as("student", "student", f.otherInstitution), { source: "club", id: verified, include: true }));
    await setPortfolioItem(asha, { source: "club", id: verified, include: true });

    const { rows: [skill] } = await owner.query<{ id: string }>("INSERT INTO career_skill_target (institution_id,student_id,skill) VALUES ($1,$2,$3) RETURNING id",
      [i, asha.account, `Soldering ${tag}`]);
    await owner.query("INSERT INTO career_skill_target (institution_id,student_id,skill) VALUES ($1,$2,$3)", [i, asha.account, `Unproven ${tag}`]);
    await owner.query("INSERT INTO career_skill_evidence (institution_id,student_id,target_id,source,source_id) VALUES ($1,$2,$3,'club',$4)", [i, asha.account, skill.id, verified]);

    await owner.query(`INSERT INTO student_profile (institution_id,student_id,visibility) VALUES ($1,$2,'teachers')
      ON CONFLICT (institution_id,student_id) DO UPDATE SET visibility='teachers'`, [i, asha.account]);
    const teacherView = (await portfolioView(riya, asha.account))!;
    assert.ok(teacherView.some(e => e.source === "club" && e.source_id === verified));
    assert.deepEqual(teacherView.filter(e => e.source === "skill").map(e => [e.title, e.detail]),
      [[`Skill: Soldering ${tag}`, "Shown by Club achievement: Led the soldering bench"]], "only skills with included evidence");
    assert.equal(await portfolioView(neel, asha.account), null, "classmates cannot read a teachers-only profile");
    assert.equal(await portfolioView(as("faculty", "faculty", f.otherInstitution), asha.account), null);

    // The student leaving the club hides the achievement from the portfolio.
    await owner.query("UPDATE club_member SET state='ended' WHERE institution_id=$1 AND club_id=$2 AND account_id=$3", [i, club, asha.account]);
    assert.equal((await portfolioView(riya, asha.account))!.some(e => e.source === "club"), false);
    await owner.query("UPDATE club_member SET state='active' WHERE institution_id=$1 AND club_id=$2 AND account_id=$3", [i, club, asha.account]);

    await setPortfolioItem(asha, { source: "club", id: verified, include: false });
    assert.equal((await portfolioView(riya, asha.account))!.some(e => e.source === "skill" || e.source === "club"), false, "removing the record removes the skill evidence");
    const audits = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [i, verified]);
    assert.deepEqual(audits.rows.map(r => r.action), ["portfolio.added", "portfolio.removed"]);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, verified]);
    await owner.query("DELETE FROM career_skill_target WHERE institution_id=$1 AND student_id=$2 AND skill LIKE $3", [i, asha.account, `%${tag}`]);
    await owner.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND source='club' AND source_id=ANY($2::uuid[])", [i, [verified, others]]);
    await owner.query("DELETE FROM club_achievement WHERE institution_id=$1 AND club_id=$2", [i, club]);
    await owner.query("DELETE FROM club_event WHERE institution_id=$1 AND club_id=$2", [i, club]);
    await owner.query("DELETE FROM club_member WHERE institution_id=$1 AND club_id=$2", [i, club]);
    await owner.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [i, club]);
    await owner.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [i, club]);
    if (profile) await owner.query("UPDATE student_profile SET visibility=$3 WHERE institution_id=$1 AND student_id=$2", [i, asha.account, profile.visibility]);
    else await owner.query("DELETE FROM student_profile WHERE institution_id=$1 AND student_id=$2", [i, asha.account]);
  }
});
