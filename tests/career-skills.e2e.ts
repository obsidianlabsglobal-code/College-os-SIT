// covers: CR-011, CR-012
import "../scripts/environment";
import { browserIdentity } from "./browser-identity";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

test("a student compares a private goal with their own portfolio evidence on mobile and desktop", async ({ page }, info) => {
  const sql = new Client({ connectionString:process.env.MIGRATION_DATABASE_URL });
  await sql.connect();
  const id = randomUUID();
  const skill = `Fictional circuit modelling ${id.slice(0,8)}`;
  const {rows:users} = await sql.query<{id:string;email:string}>('SELECT id,email FROM "user" WHERE email=ANY($1)',[[demoEmail("student"),demoEmail("admin")]]);
  const student = users.find(u => u.email === demoEmail("student"))!.id;
  const admin = users.find(u => u.email === demoEmail("admin"))!.id;
  const institution = fixtures.institution;
  try {
    await sql.query(`INSERT INTO certificate (institution_id,id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
      VALUES ($1,$2,$3,'attendance','Fictional attendance record','[]','issued',$4,$4,now(),$5)`,
      [institution,id,student,admin,id.replaceAll("-","").slice(0,12).toUpperCase()]);
    await sql.query("INSERT INTO portfolio_item (institution_id,student_id,source,source_id) VALUES ($1,$2,'certificate',$3)",[institution,student,id]);
    await page.setExtraHTTPHeaders(browserIdentity());
    await page.setViewportSize({width:390,height:844});
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/careers?institution=${institution}&role=student`);
    const goals = page.getByRole("region",{name:"My skill goals"});
    await goals.getByLabel("Skill to develop").fill(skill);
    await goals.getByRole("button",{name:"Add skill"}).press("Enter");
    const item = goals.getByRole("listitem").filter({has:page.getByRole("heading",{name:skill,exact:true})});
    await expect(item.getByText("No evidence linked yet")).toBeVisible();
    await item.getByLabel("Portfolio record").selectOption(`certificate|${id}`);
    await item.getByRole("button",{name:"Link evidence"}).press("Enter");
    await expect(item.getByText("Evidence linked: Certificate: attendance")).toBeVisible();
    await item.getByRole("link",{name:`Explore a path for ${skill}`}).press("Enter");
    await expect(goals.getByRole("heading",{name:"Your career path"})).toBeVisible();
    await expect(goals.getByText("No matching enrolled courses.")).toBeVisible();
    await page.reload();
    await expect(item.getByText("Evidence linked: Certificate: attendance")).toBeVisible();
    for(const [width,height] of [[390,844],[1366,768]]) {
      await page.setViewportSize({width,height});
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await goals.screenshot({path:info.outputPath(`career-skills-${width}.png`)});
    }
    await item.getByRole("button",{name:`Remove ${skill}`}).click();
    await expect(item).toHaveCount(0);
  } finally {
    await sql.query("DELETE FROM career_skill_target WHERE institution_id=$1 AND student_id=$2 AND skill=$3",[institution,student,skill]);
    await sql.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND student_id=$2 AND source_id=$3",[institution,student,id]);
    await sql.query("DELETE FROM certificate WHERE institution_id=$1 AND id=$2",[institution,id]);
    await sql.end();
  }
});
