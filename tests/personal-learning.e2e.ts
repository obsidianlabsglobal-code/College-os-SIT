// covers: PL-004, PL-006, PL-008
import { expect,test,type Page } from "@playwright/test";
import { randomBytes,randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail,demoPassword,fixtures as f } from "../scripts/fixtures";

async function open(page:Page,role:"faculty"|"student") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(role));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page.getByRole("button",{name:"Sign out"})).toBeVisible();
  await page.goto(`/learning${role==="faculty"?"/practice":""}?institution=${f.institution}&role=${role}`);
}

test("student uses an existing goal to schedule study and revision, then checks a practice answer",async({browser,baseURL},info)=>{
  const url=process.env.MIGRATION_DATABASE_URL;
  if(!url||!["127.0.0.1","localhost"].includes(new URL(url).hostname))throw Error("Local test fixtures required.");
  const db=new Client({connectionString:url});
  await db.connect();
  const question=randomUUID(),tag=question.slice(0,8),topic="Fictional loops "+tag,goal="Understand loops "+tag;
  const [a,b,c]=randomBytes(3);
  const extraHTTPHeaders={"x-forwarded-for":`198.${18+a%2}.${b}.${c}`};
  const faculty=await browser.newPage({baseURL,extraHTTPHeaders,reducedMotion:"reduce"});
  const student=await browser.newPage({baseURL,extraHTTPHeaders,reducedMotion:"reduce"});
  try{
    await db.query(`INSERT INTO bank_question(institution_id,id,department_id,owner_id,topic,visibility)
      SELECT $1,$2,$3,id,$4,'private' FROM "user" WHERE email=$5`,[f.institution,question,f.department,topic,demoEmail("faculty")]);
    await db.query("INSERT INTO bank_question_version(institution_id,question_id,version,prompt,marks) VALUES($1,$2,1,'What ends a loop?',5)",[f.institution,question]);
    await open(faculty,"faculty");
    await faculty.getByText("Publish a question for practice",{exact:true}).click();
    const editor=faculty.locator("details").filter({has:faculty.locator("summary").getByText(topic+" · v1",{exact:true})}).last();
    await editor.getByText(topic+" · v1",{exact:true}).click();
    await editor.getByLabel("Course offering").selectOption(f.offering);
    await editor.getByLabel("Explanation").fill("A finite boundary condition.");
    await editor.getByRole("button",{name:"Publish practice question"}).click();
    await expect(faculty.getByRole("heading",{name:topic})).toBeVisible();
    await open(student,"student");
    await student.getByText("Add a goal",{exact:true}).click();
    await student.getByRole("textbox",{name:"Goal",exact:true}).fill(goal);
    await student.getByRole("button",{name:"Add goal"}).click();
    await expect(student.getByText(goal,{exact:true}).first()).toBeVisible();
    for(const [summary,label] of [["Schedule study","Add study session"],["Schedule goal revision","Add revision session"]]){
      const section=student.locator("details").filter({has:student.locator("summary").getByText(summary,{exact:true})});
      const toggle=section.locator("summary");
      await toggle.focus();
      await expect(toggle).toBeFocused();
      await toggle.press("Enter");
      await section.getByLabel("Session name").fill(summary+" "+tag);
      await section.getByLabel("Date").fill("2099-05-01");
      await section.getByRole("combobox",{name:"Goal",exact:true}).selectOption({label:goal});
      await section.getByRole("button",{name:label}).click();
      await expect(student.getByText(summary+" "+tag,{exact:true})).toBeVisible();
    }
    const practice=student.getByRole("listitem").filter({has:student.getByRole("heading",{name:topic,exact:true})});
    await expect(practice.getByText("A finite boundary condition.",{exact:false})).toHaveCount(0);
    await practice.getByLabel("Your attempt").fill("When the stopping condition holds.");
    await practice.getByRole("button",{name:"Check answer"}).click();
    await expect(practice.getByText("Explanation: A finite boundary condition.")).toBeVisible();
    for(const width of [390,1366]){
      for(const page of [student,faculty]){
        await page.setViewportSize({width,height:width===390?844:768});
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
        const axeScript=process.env.NEXUS_AXE_SCRIPT;
        if (axeScript) {
          await page.addScriptTag({path:axeScript});
          const result=await page.evaluate(async()=>{
            const axe=(window as unknown as {axe:{run(options:unknown):Promise<{violations:{id:string;nodes:{target:string[]}[]}[]}>}}).axe;
            return (await axe.run({runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa"]}})).violations
              .map(({id,nodes})=>({id,targets:nodes.map(node=>node.target)}));
          });
          await info.attach(`axe-${page===faculty?"faculty":"student"}-${width}.json`,{body:JSON.stringify(result),contentType:"application/json"});
          expect(result).toEqual([]);
        }
      }
      await student.screenshot({path:info.outputPath(`personal-learning-${width}.png`),fullPage:true});
    }
  }finally{
    await Promise.all([student.close(),faculty.close()]);
    try{
      await db.query("DELETE FROM practice_answer a USING practice_question p WHERE (p.institution_id,p.id)=(a.institution_id,a.question_id) AND p.institution_id=$1 AND p.question_id=$2",[f.institution,question]);
      await db.query("DELETE FROM practice_question WHERE institution_id=$1 AND question_id=$2",[f.institution,question]);
      await db.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=$2",[f.institution,question]);
      await db.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=$2",[f.institution,question]);
      await db.query("DELETE FROM learning_plan p USING learning_goal g WHERE (p.institution_id,p.goal_id)=(g.institution_id,g.id) AND g.institution_id=$1 AND g.title=$2",[f.institution,goal]);
      await db.query("DELETE FROM learning_goal WHERE institution_id=$1 AND title=$2",[f.institution,goal]);
    }finally{await db.end();}
  }
});
