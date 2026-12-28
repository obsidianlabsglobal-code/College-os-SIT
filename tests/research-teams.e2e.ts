// covers: CR-019, CR-030
import { expect,test,type Page } from "@playwright/test";
import { randomBytes,randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail,demoPassword,fixtures as f } from "../scripts/fixtures";

async function open(page:Page, role:"faculty"|"student", route:string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(role));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`${route}?institution=${f.institution}&role=${role}`);
}

test("a faculty lead opens a team and a student opts in then leaves",async({browser,baseURL},info)=>{
  const url=process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost","127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local fixtures required.");
  const owner=new Client({connectionString:url});
  await owner.connect();
  const project=randomUUID(),title="Fictional prototype "+project.slice(0,8), team=title+" team";
  const [a,b,c]=randomBytes(3);
  const extraHTTPHeaders={"x-forwarded-for":`198.${18+a%2}.${b}.${c}`};
  const teacher=await browser.newPage({baseURL,extraHTTPHeaders,reducedMotion:"reduce"});
  const student=await browser.newPage({baseURL,extraHTTPHeaders,reducedMotion:"reduce",viewport:{width:390,height:844}});
  try {
    await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state)
      SELECT $1,$2,$3,id,$4,'Fictional internal notes','approved' FROM "user" WHERE email=$5`,
    [f.institution,project,f.department,title,demoEmail("faculty")]);
    await open(teacher,"faculty","/growth");
    const article=teacher.getByRole("article",{name:title});
    await article.getByText("Create an opt-in research team").click();
    await article.getByLabel("Team name").fill(team);
    await article.getByLabel("Number of places").fill("2");
    await article.getByRole("button",{name:"Create research team"}).click();
    await expect(article.getByText("Research team",{exact:true})).toBeVisible();
    await open(student,"student","/careers");
    const panel=student.getByRole("region",{name:"Research teams"});
    await expect(panel.getByRole("list",{name:"Team members"})).toHaveCount(0);
    await panel.getByRole("button",{name:"Allow team invitations"}).press("Enter");
    await expect(panel.getByRole("button",{name:"Stop receiving team invitations"})).toBeVisible();
    await teacher.reload();
    await article.getByText("Research team",{exact:true}).click();
    const {rows:[studentAccount]} = await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("student")]);
    await article.getByLabel("Student who opted in").selectOption(studentAccount.id);
    await article.getByRole("button",{name:"Send team invitation"}).click();
    await expect(article.getByRole("button",{name:"Send team invitation"})).toHaveCount(0);
    await student.reload();
    await panel.getByRole("button",{name:"Accept invitation"}).press("Enter");
    await expect(panel.getByText("No pending team invitations.")).toBeVisible();
    await expect(panel.getByRole("button",{name:"Leave team"})).toBeVisible();
    await expect(panel.getByRole("list",{name:"Team members"})).toBeVisible();
    const axeScript=process.env.NEXUS_AXE_SCRIPT;
    for (const width of [390,1366]) {
      const viewport={width,height:width===390?844:768};
      for (const page of [student,teacher]) {
        await page.setViewportSize(viewport);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
        if (axeScript) {
          await page.addScriptTag({path:axeScript});
          const violations=await page.evaluate(async()=>{
            const axe=(window as unknown as {axe:{run(options:unknown):Promise<{violations:{id:string;nodes:{target:string[];failureSummary?:string}[]}[]}>}}).axe;
            return (await axe.run({runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa"]}})).violations.map(({id,nodes})=>({id,nodes:nodes.map(({target,failureSummary})=>({target,failureSummary}))}));
          });
          await info.attach(`axe-${page===teacher?"faculty":"student"}-${width}.json`,{body:JSON.stringify(violations),contentType:"application/json"});
          expect(violations).toEqual([]);
        }
      }
      await panel.screenshot({path:info.outputPath(`research-team-${width}.png`)});
    }
    await panel.getByRole("button",{name:"Leave team"}).click();
    await expect(panel.getByRole("list",{name:"Team members"})).toHaveCount(0);
  } finally {
    await Promise.all([teacher.close(),student.close()]);
    try {
      await owner.query(`DELETE FROM research_team_opt_in WHERE institution_id=$1 AND student_id IN
        (SELECT id FROM "user" WHERE email=$2)`,[f.institution,demoEmail("student")]);
      for (const [table,column] of [["research_team_invitation","project_id"],["research_team_member","project_id"],["research_team","project_id"],["research_project","id"]]) {
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND ${column}=$2`,[f.institution,project]);
      }
    } finally { await owner.end(); }
  }
});
