// covers: CR-018, CR-029
import { expect, test, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page:Page,role:"hod"|"student",path:string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(role));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`${path}?institution=${f.institution}&role=${role}`);
}

test("HOD publishes and withdraws a student-facing research opening",async ({browser,baseURL},info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost","127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local fixture required.");
  const db = new Client({connectionString:url});
  await db.connect();
  const project = randomUUID(), title = "Robotics placement " + project.slice(0,8);
  const room = randomUUID();
  const [a,b,c] = randomBytes(3);
  const extraHTTPHeaders = {"x-forwarded-for":`198.${18+a%2}.${b}.${c}`};
  const head = await browser.newPage({baseURL,extraHTTPHeaders});
  const student = await browser.newPage({baseURL,extraHTTPHeaders,viewport:{width:390,height:844}});
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Fictional research room','room','Engineering')",[f.institution,room]);
    await db.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state)
      SELECT $1,$2,$3,id,$4,'Fictional internal project notes','approved' FROM "user" WHERE email=$5`,
    [f.institution,project,f.department,title,demoEmail("faculty")]);
    await signIn(head,"hod","/growth");
    const article = head.getByRole("article",{name:title});
    await article.getByText("Publish a student opening").click();
    await article.getByLabel("Public title").fill(title+" opening");
    await article.getByLabel("Public summary").fill("Help a faculty team with a fictional robotics study.");
    await article.getByLabel("Related campus room (optional)").selectOption(room);
    await article.getByLabel("Closing date").fill("2099-01-01");
    await article.getByRole("button",{name:"Publish opening"}).click();
    await expect(article.getByText("Manage student opening")).toBeVisible();
    await signIn(student,"student","/careers");
    const panel = student.getByRole("region",{name:"Research openings"});
    await expect(panel.getByRole("heading",{name:title+" opening"})).toBeVisible();
    await panel.getByLabel("Find a research project").fill(title);
    await panel.getByRole("button",{name:"Search projects"}).press("Enter");
    await expect(panel.getByText("Related room: Fictional research room", {exact:false})).toBeVisible();
    await expect(panel.getByText("Fictional internal project notes")).toHaveCount(0);
    for (const [width,height] of [[390,844],[1366,768]]) {
      await student.setViewportSize({width,height});
      expect(await student.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await panel.screenshot({path:info.outputPath(`research-opening-${width}.png`)});
    }
    const withdraw = article.getByRole("button",{name:"Withdraw opening"});
    if (!(await withdraw.isVisible())) await article.getByText("Manage student opening").click();
    await withdraw.click();
    await expect(article.getByText("Publish a student opening")).toBeVisible();
    await student.reload();
    await expect(panel.getByRole("heading",{name:title+" opening"})).toHaveCount(0);
  } finally {
    await Promise.all([head.close(),student.close()]);
    try {
      await db.query("DELETE FROM research_opening WHERE institution_id=$1 AND project_id=$2",[f.institution,project]);
      await db.query("DELETE FROM research_project WHERE institution_id=$1 AND id=$2",[f.institution,project]);
      await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2",[f.institution,room]);
    } finally { await db.end(); }
  }
});
