// covers: ID-004, FC-005
// Living Geometry visual layer: layout contracts at phone and laptop widths, and the phone roll-sheet time budget.
// Set EVIDENCE_DIR to keep the screenshots; otherwise they go to the Playwright output folder.
import {expect,test,type Page,type TestInfo} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {Client} from "pg";
import {fixtures as f,demoEmail,demoPassword} from "../scripts/fixtures";
import { toStep } from "./support/size";

const shot=(info:TestInfo,name:string)=>process.env.EVIDENCE_DIR ? join(process.env.EVIDENCE_DIR,name) : info.outputPath(name);
const overflow=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);

async function signIn(page:Page, persona:string){
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(persona));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

for (const [persona,sizes] of [["student",[[390,844],[1366,768]]],["principal",[[390,844],[1366,768],[1440,900],[1920,1080]]]] as const)
  test(`${persona} home keeps its layout at phone and laptop widths`,async ({page},info)=>{
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.setViewportSize({width:1366,height:768});
    await signIn(page,persona);
    for (const [width,height] of sizes) for (const scheme of ["light","dark"] as const) {
      await page.setViewportSize({width,height});
      await page.emulateMedia({reducedMotion:"reduce",colorScheme:scheme});
      await expect(page.locator("h1")).toBeVisible();
      expect(await overflow(page)).toBe(0);
      await page.screenshot({path:shot(info,`${persona}-home-${width}-${scheme}.png`),fullPage:true});
    }
    // The brand mark is the shipped hexagon asset, not a redrawn one.
    await expect(page.locator(".brand-mark").first()).toBeVisible();
    await page.setViewportSize({width:1366,height:768});
    await page.keyboard.press("Tab");
    const ring=await page.evaluate(()=>{const s=getComputedStyle(document.activeElement!);return s.outlineStyle!=="none"&&parseFloat(s.outlineWidth)>=2;});
    expect(ring).toBe(true);
  });

test("a teacher records a 60-student roll on a phone inside 45 seconds at a human tapping pace",async ({page},info)=>{
  const url=process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1","localhost"].includes(new URL(url).hostname)) throw Error("Use a local fictional migration database.");
  const db=new Client({connectionString:url});
  const session=randomUUID(),room=randomUUID();
  const extra=Array.from({length:59},(_,i)=>({id:`${session}-${i}`,name:`Lab Student ${String(i+1).padStart(2,"0")}`}));
  // One deliberate pause before every tap stands in for a person finding the next control.
  const pause=1200;
  await db.connect();
  try {
    const {rows:[faculty]}=await db.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("faculty")]);
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified")
      SELECT x.id,x.name,x.id||'@nexus.example.invalid',false FROM jsonb_to_recordset($1::jsonb) x(id text,name text)`,[JSON.stringify(extra)]);
    const keys=extra.map(row=>row.id);
    await db.query("INSERT INTO membership(institution_id,account_id,role) SELECT $1,unnest($2::text[]),'student'",[f.institution,keys]);
    await db.query("INSERT INTO roster(institution_id,offering_id,account_id,role) SELECT $1,$2,unnest($3::text[]),'student'",[f.institution,f.offering,keys]);
    await db.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,'Electronics Lab 3','room','Fictional campus')",[f.institution,room]);
    await db.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
      VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()-interval '26 hours',now()-interval '25 hours','[)'),'published',1,$5,now())`,
      [f.institution,session,f.offering,f.section,faculty.id,room]);

    await page.setViewportSize({width:390,height:844});
    await signIn(page,"faculty");
    await page.goto(`/attendance/take?institution=${f.institution}&role=faculty&view=all`);
    const rollLink=page.getByRole("list",{name:"Classes waiting for attendance"}).getByRole("link",{name:/Introduction to Programming/}).first();
    await rollLink.scrollIntoViewIfNeeded();
    const started=Date.now();
    await page.waitForTimeout(pause);
    await rollLink.click();
    const roll=page.getByRole("region",{name:"Take class attendance"}),check=page.getByRole("dialog");
    await expect(roll.getByText("60 present, 0 absent",{exact:true})).toBeVisible();
    // Everyone starts as present: four absentees and one late arrival found by scrolling the list, as in a classroom.
    for (const name of ["Lab Student 07","Lab Student 19","Lab Student 23","Lab Student 41","Lab Student 56"]) {
      const tile=roll.getByRole("checkbox",{name:`${name}, absent`});
      await tile.scrollIntoViewIfNeeded();
      await page.waitForTimeout(pause);
      const box=await tile.boundingBox();
      expect(toStep(Math.min(box!.width,box!.height))).toBeGreaterThanOrEqual(44);
      await tile.click();
    }
    await expect(roll.getByText("55 present, 5 absent",{exact:true})).toBeVisible();
    expect(await overflow(page)).toBe(0);
    await page.screenshot({path:shot(info,"teacher-attendance-390-light.png")});
    await page.screenshot({path:shot(info,"teacher-attendance-390-light-full.png"),fullPage:true});
    await page.waitForTimeout(pause);
    await roll.getByRole("button",{name:"Review",exact:true}).click();
    await page.waitForTimeout(pause);
    await check.getByRole("group",{name:"Lab Student 23"}).getByRole("radio",{name:"Arrived late"}).check();
    await page.waitForTimeout(pause);
    await check.getByRole("button",{name:"Save 55 present, 4 absent, 1 late"}).click();
    await expect(page.getByRole("heading",{name:"Attendance saved"})).toBeVisible();
    const seconds=(Date.now()-started)/1000;
    info.annotations.push({type:"roll-sheet-seconds",description:seconds.toFixed(1)});
    console.log(`roll sheet: 60 students recorded in ${seconds.toFixed(1)} s with 9 taps, one of them for a late student`);
    expect(seconds).toBeLessThan(45);
    const saved=await db.query<{present:number;absent:number;late:number}>(`SELECT count(*) FILTER(WHERE status='present')::int AS present,
      count(*) FILTER(WHERE status='absent')::int AS absent, count(*) FILTER(WHERE status='late')::int AS late FROM class_attendance_mark WHERE session_id=$1`,[session]);
    expect(saved.rows[0].absent).toBe(4);
    expect(saved.rows[0].present+saved.rows[0].late).toBe(56);
    for (const scheme of ["dark","light"] as const) {
      await page.emulateMedia({colorScheme:scheme,reducedMotion:"reduce"});
      await page.screenshot({path:shot(info,`teacher-attendance-recorded-390-${scheme}.png`)});
    }
    await page.setViewportSize({width:1366,height:768});
    expect(await overflow(page)).toBe(0);
    await page.screenshot({path:shot(info,"teacher-attendance-recorded-1366-light.png")});
  } finally {
    await db.query("DELETE FROM class_attendance_mark WHERE session_id=$1",[session]);
    await db.query("DELETE FROM class_attendance_revision WHERE session_id=$1",[session]);
    await db.query("DELETE FROM audit_event WHERE entity_id=$1",[session]);
    await db.query("DELETE FROM class_session WHERE id=$1",[session]);
    await db.query("DELETE FROM campus_resource WHERE id=$1",[room]);
    const keys=extra.map(row=>row.id);
    await db.query("DELETE FROM roster WHERE account_id=ANY($1::text[])",[keys]);
    await db.query("DELETE FROM membership WHERE account_id=ANY($1::text[])",[keys]);
    await db.query('DELETE FROM "user" WHERE id=ANY($1::text[])',[keys]);
    await db.end();
  }
});
