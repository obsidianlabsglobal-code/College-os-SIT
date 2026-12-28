// covers: CR-013, CR-014, CR-015
import "../scripts/environment";
import { browserIdentity } from "./browser-identity";
import { expect,test,type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail,demoPassword,fixtures } from "../scripts/fixtures";

async function signIn(page:Page,role:"student"|"faculty") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(role));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("a student saves private materials and revokes a teacher’s portfolio link",async({browser,baseURL},info)=>{
  const db=new Client({connectionString:process.env.MIGRATION_DATABASE_URL});
  await db.connect();
  const institution=fixtures.institution;
  const listing=randomUUID(),certificate=randomUUID();
  const tag=listing.slice(0,8);
  const student=await browser.newPage({baseURL,extraHTTPHeaders:browserIdentity(),viewport:{width:390,height:844}});
  const faculty=await browser.newPage({baseURL,extraHTTPHeaders:browserIdentity(),viewport:{width:1366,height:768}});
  const {rows: users}=await db.query<{id:string;email:string}>('SELECT id,email FROM "user" WHERE email=ANY($1)',[[demoEmail("student"),demoEmail("admin")]]);
  const owner=users.find(row=>row.email===demoEmail("student"))!.id;
  const reviewer=users.find(row=>row.email===demoEmail("admin"))!.id;
  const profileKey=[institution,owner];
  const {rows:[previous]}=await db.query<{bio:string;interests:string;visibility:string}>(
    "SELECT bio,interests,visibility FROM student_profile WHERE institution_id=$1 AND student_id=$2",profileKey);
  try{
    await db.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by)
      VALUES ($1,$2,'internship',$3,'Fictional','Sample','https://example.org',current_date+9,$4)`,[institution,listing,`Fictional application ${tag}`,reviewer]);
    await db.query("INSERT INTO opportunity_application (institution_id,listing_id,student_id) VALUES ($1,$2,$3)",[institution,listing,owner]);
    await db.query(`INSERT INTO certificate (institution_id,id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
      VALUES ($1,$2,$3,'attendance','Fictional certificate','[]','issued',$4,$4,now(),$5)`,
      [institution,certificate,owner,reviewer,certificate.replaceAll("-","").slice(0,12).toUpperCase()]);
    await signIn(student,"student");
    const query=`institution=${institution}&role=student`;
    await student.goto(`/profile?${query}`);
    const profile=student.getByRole("region",{name:"Edit profile"});
    await profile.getByRole("combobox",{name:/Who can see/}).selectOption("teachers");
    await profile.getByRole("button",{name:"Save profile"}).click();
    const portfolio=student.getByRole("region",{name:"Portfolio",exact:true});
    await portfolio.getByRole("listitem").filter({has:student.locator(`input[name="id"][value="${certificate}"]`)})
      .getByRole("button",{name:"Include",exact:true}).click();
    await portfolio.getByText("Copy an authorized portfolio link",{exact:true}).press("Enter");
    const share=await portfolio.getByRole("textbox",{name:"Teacher or mentor address"}).inputValue();
    await signIn(faculty,"faculty");
    await faculty.goto(share);
    await expect(faculty.getByRole("region",{name:"Portfolio highlights"}).getByText("Certificate: attendance",{exact:true})).toBeVisible();
    await profile.getByRole("combobox",{name:/Who can see/}).selectOption("private");
    await profile.getByRole("button",{name:"Save profile"}).click();
    await expect(portfolio.getByText("Sharing: Only me")).toBeVisible();
    await expect(portfolio.getByText("Copy an authorized portfolio link",{exact:true})).toHaveCount(0);
    await faculty.reload();
    await expect(faculty.getByRole("region",{name:"Portfolio highlights"})).toHaveCount(0);
    await expect(faculty.getByText("Certificate: attendance",{exact:true})).toHaveCount(0);
    await student.goto(`/careers?${query}`);
    const resume=student.getByRole("region",{name:"Résumé draft"});
    await expect(resume.getByRole("textbox",{name:"Résumé text"})).toHaveValue(/Certificate: attendance/);
    await resume.getByRole("textbox",{name:"Résumé text"}).fill("A curated fictional résumé");
    await resume.getByRole("button",{name:"Save résumé draft"}).press("Enter");
    await expect(resume.getByText("Résumé draft saved.")).toBeVisible();
    const card=student.getByRole("article",{name:`Fictional application ${tag}`});
    await card.getByText(/Materials checklist/).click();
    await card.getByLabel("Material to prepare").fill("Select portfolio examples");
    await card.getByRole("button",{name:"Add checklist item"}).click();
    await card.getByRole("button",{name:"Mark ready"}).click();
    await expect(card.getByText("Materials checklist (1 of 1 ready)")).toBeVisible();
    await student.reload();
    await expect(resume.getByRole("textbox",{name:"Résumé text"})).toHaveValue("A curated fictional résumé");
    for(const [width,height] of [[390,844],[1366,768]]){
      await student.setViewportSize({width,height});
      expect(await student.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await resume.screenshot({path:info.outputPath(`career-drafts-${width}.png`)});
    }
  }finally{
    await Promise.all([student.close(),faculty.close()]);
    try{
      await db.query("DELETE FROM resume_draft WHERE institution_id=$1 AND student_id=$2",profileKey);
      await db.query("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=$2",[institution,listing]);
      await db.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=$2",[institution,listing]);
      await db.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND source_id=$2",[institution,certificate]);
      await db.query("DELETE FROM certificate WHERE institution_id=$1 AND id=$2",[institution,certificate]);
      if(previous)await db.query("UPDATE student_profile SET bio=$3,interests=$4,visibility=$5 WHERE institution_id=$1 AND student_id=$2",
        [...profileKey,previous.bio,previous.interests,previous.visibility]);
      else await db.query("DELETE FROM student_profile WHERE institution_id=$1 AND student_id=$2",profileKey);
    }finally{await db.end();}
  }
});
