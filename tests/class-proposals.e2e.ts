// covers: FC-004
import "../scripts/environment";
import { test,expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail,demoPassword,fixtures as f } from "../scripts/fixtures";

for (const url of [process.env.DATABASE_URL,process.env.MIGRATION_DATABASE_URL]) {
  if (!url || !["127.0.0.1","localhost"].includes(new URL(url).hostname)) throw new Error("Use a local fictional test database.");
}
test("teacher proposes a class move and the office approves it in the single class-change queue",async({browser,baseURL},info)=>{
  const owner=new Client({connectionString:process.env.MIGRATION_DATABASE_URL});await owner.connect();
  const room=randomUUID(),session=randomUUID();
  const day=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
  const teacher=await browser.newPage({baseURL,viewport:{width:390,height:844},extraHTTPHeaders:{"x-forwarded-for":"198.18.120.1"}});
  const office=await browser.newPage({baseURL,viewport:{width:1366,height:768},extraHTTPHeaders:{"x-forwarded-for":"198.18.120.2"}});
  const query=`institution=${f.institution}`;
  try{
    const {rows:[faculty]}=await owner.query('SELECT id FROM "user" WHERE email=$1',[demoEmail("faculty")]);
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Fictional proposal room','room','Test campus')",[f.institution,room]);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,created_by,state,published_at,revision)
      SELECT institution_id,$2,$2,id,section_id,$3,$4,tstzrange(($5::date+time '02:00') AT TIME ZONE 'Asia/Kolkata',($5::date+time '02:30') AT TIME ZONE 'Asia/Kolkata','[)'),$3,'published',now(),1
      FROM offering WHERE institution_id=$1 AND id=$6`,[f.institution,session,faculty.id,room,day,f.offering]);
    for(const [page,alias,role] of [[teacher,"faculty","faculty"],[office,"admin","admin"]] as const){
      await page.goto('/login');await page.getByLabel('Email').fill(demoEmail(alias));await page.getByLabel('Password').fill(demoPassword);
      await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible();
      await page.goto(`/timetable?${query}&role=${role}&day=${day}&session=${session}`);
    }
    const summary=teacher.getByText('Propose a time change',{exact:true});await summary.focus();await summary.press('Enter');
    await teacher.getByLabel('Proposed start').fill(day+'T03:00');await teacher.getByLabel('Proposed end').fill(day+'T03:30');
    await teacher.getByLabel('Reason',{exact:true}).fill('Fictional teaching commitment');await teacher.getByRole('button',{name:'Send time proposal',exact:true}).click();
    await expect(teacher.getByText('Awaiting office review',{exact:true})).toBeVisible();
    expect((await owner.query('SELECT revision FROM class_session WHERE institution_id=$1 AND id=$2',[f.institution,session])).rows[0].revision).toBe(1);
    await teacher.screenshot({path:info.outputPath('proposal-390.png'),fullPage:true});
    expect(await teacher.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // The proposal is in the office's single class-change queue; the class page itself has no second office decision form.
    await office.reload();
    await expect(office.getByRole('button',{name:'Approve time change',exact:true})).toHaveCount(0);
    const row=office.getByRole('region',{name:'Class-change requests'}).getByRole('row',{name:/Fictional teaching commitment/});
    await row.getByRole('combobox',{name:/^Decision/}).selectOption('approved');
    await row.getByRole('button',{name:'Record decision',exact:true}).click();
    await expect(office.getByRole('row',{name:/Fictional teaching commitment/}).getByText('Approved, class moved')).toBeVisible();
    await office.screenshot({path:info.outputPath('proposal-1366.png'),fullPage:true});
    expect(await office.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
    await teacher.reload();await expect(teacher.getByText('Approved',{exact:true})).toBeVisible();
    expect((await owner.query('SELECT revision FROM class_session WHERE institution_id=$1 AND id=$2',[f.institution,session])).rows[0].revision).toBe(2);
  }finally{
    await Promise.all([teacher.close(),office.close()]);
    await owner.query('DELETE FROM class_change_request WHERE institution_id=$1 AND session_id=$2',[f.institution,session]);
    await owner.query('DELETE FROM class_session WHERE institution_id=$1 AND id=$2',[f.institution,session]);
    await owner.query('DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2',[f.institution,room]);await owner.end();
  }
});
