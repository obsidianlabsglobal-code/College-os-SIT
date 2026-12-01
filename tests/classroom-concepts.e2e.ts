// covers: FC-014
import "../scripts/environment";
import {test,expect} from "@playwright/test";
import {Pool} from "pg";
import {classroomFixture,clearClassroomFixture} from "./classroom-fixture";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
for(const url of [process.env.DATABASE_URL,process.env.MIGRATION_DATABASE_URL])if(!url||!["localhost","127.0.0.1"].includes(new URL(url).hostname))throw new Error("Use a local fictional database.");
test("a teacher identifies most missed classroom concepts from bounded practice evidence on phone and laptop",async({page},info)=>{
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});const x=await classroomFixture(owner);
  try{
    await page.setExtraHTTPHeaders({"x-forwarded-for":"198.18.140.14"});await page.goto('/login');
    await page.getByLabel('Email').fill(demoEmail('faculty'));await page.getByLabel('Password').fill(demoPassword);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible();
    await page.goto(`/outcomes?institution=${f.institution}&role=faculty&offering=${f.offering}`);
    const panel=page.getByRole('region',{name:'Classroom concepts from practice',exact:true});
    await expect(panel).toContainText(x.name);await expect(panel).toContainText('5 of 5 practice responses missed (100%)');
    await panel.getByText('How to interpret this summary',{exact:true}).focus();await page.keyboard.press('Enter');
    await expect(panel).toContainText('Repeated attempts are excluded');await expect(panel).toContainText('never a grade');
    for(const [width,height] of [[390,844],[1366,768]]){
      await page.setViewportSize({width,height});
      const table=panel.getByRole('table',{name:'Classroom concepts from practice',exact:true});
      const cards=panel.getByRole('list',{name:'Classroom concept cards',exact:true});
      if(width===390){await expect(cards).toBeVisible();await expect(table).toBeHidden();await expect(cards).toContainText(x.name);}
      else{await expect(table).toBeVisible();await expect(cards).toBeHidden();await expect(table).toContainText(x.name);}
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await panel.screenshot({path:info.outputPath(`classroom-concepts-${width}.png`)});
    }
    await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'",[f.institution,f.offering,x.students[0]]);
    await page.reload();const row=panel.getByRole('row').filter({hasText:x.name});await expect(row).toContainText('Not enough independent participants');
    await expect(row).not.toContainText('5 of 5');
  }finally{await clearClassroomFixture(owner,x);await owner.end();}
});
