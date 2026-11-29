// covers: CR-020, OP-002, OP-004, OP-014, SP-012
import "../scripts/environment";
import { browserIdentity } from "./browser-identity";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out" }).isVisible()) await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
// Tomorrow 21:00 in Kolkata: in the future and outside class hours.
const tomorrowNight = `${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 86400000))}T21:00`;
const nextWeek = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 7 * 86400000));

test("a student requests a supervised lab slot the office approves, and borrows a library book", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6), lab = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional',30)", [f.institution, lab, `Lab ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.51" });
    await signIn(page, "student");
    await page.goto(at("student", "/facilities"));
    const form = page.getByRole("region", { name: "Request a room or lab" });
    await form.getByLabel("Room or lab").selectOption({ label: `Lab ${tag}` });
    await form.getByLabel("Purpose").fill(`Robot build ${tag}`);
    await form.getByLabel("People expected").fill("6");
    await form.getByLabel("Supervising teacher").selectOption({ label: "Riya Rao" });
    await form.locator("input[name=start]").fill(tomorrowNight);
    await form.getByRole("button", { name: "Request booking" }).click();
    await expect(page.getByRole("article", { name: `Lab ${tag} · Robot build ${tag}` }).locator(".tag")).toHaveText("Requested");

    await signIn(page, "faculty");
    await page.goto(at("faculty", "/facilities"));
    const supervised = page.getByRole("article", { name: `Lab ${tag} · Robot build ${tag}` });
    await supervised.getByLabel("Reason").fill("I will be present");
    await supervised.getByRole("button", { name: "Send to the office" }).click();
    await expect(supervised).toContainText("Supervisor: I will be present");

    await signIn(page, "admin");
    await page.goto(at("admin", "/facilities"));
    const request = page.getByRole("article", { name: `Lab ${tag} · Robot build ${tag}` });
    await expect(request).toContainText("supervised by Riya Rao");
    await request.getByLabel("Reason").fill("Lab assistant on duty");
    await request.getByRole("button", { name: "Record decision" }).click();
    await expect(request.locator(".tag")).toHaveText("Approved");
    await page.getByText("Add a holding").click();
    await page.getByLabel("Title", { exact: true }).fill(`Microelectronics ${tag}`);
    await page.getByLabel("Author", { exact: true }).fill("Fictional Author");
    await page.getByRole("button", { name: "Add to library" }).click();
    await expect(page.getByRole("region", { name: "Library" }).getByRole("status")).toHaveText("Added to the library.");
    await page.goto(at("admin", "/facilities") + `&q=${tag}`);
    await page.getByText("Issue a book or equipment").click();
    // Scope to the issue form: library records and other forms on the page can also mention "item" or "due".
    const issue = page.locator("details").filter({ has: page.getByText("Issue a book or equipment") }).locator("form");
    await issue.locator('select[name="item"]').selectOption({ label: `Book · Microelectronics ${tag}` });
    await issue.getByLabel("Borrower").selectOption({ label: "Asha Sen" });
    await issue.getByLabel("Due", { exact: true }).fill(nextWeek);
    await issue.getByRole("button", { name: "Issue loan" }).click();
    await expect(page.getByRole("article", { name: `Microelectronics ${tag} · Asha Sen` })).toContainText(`Due ${nextWeek}`);

    await signIn(page, "student");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(at("student", "/facilities") + `&q=${tag}`);
    await expect(page.getByRole("article", { name: `Lab ${tag} · Robot build ${tag}` })).toContainText("Decision: Lab assistant on duty");
    await expect(page.getByRole("article", { name: `Microelectronics ${tag} · Asha Sen` })).toBeVisible();
    await expect(page.getByText("0 of 1 available")).toBeVisible();
    const check = page.getByRole("form", { name: "Check when a room is free" });
    await check.getByLabel("Check room").selectOption({ label: `Lab ${tag}` });
    await check.getByLabel("On").fill(tomorrowNight.slice(0, 10));
    await check.getByRole("button", { name: "Show taken times" }).click();
    await expect(page.getByRole("status", { name: "Taken times" })).toContainText(/9:00\s?pm – 10:00\s?pm · Booked/i);
    await expect(page.getByRole("status", { name: "Taken times" })).not.toContainText("Robot build");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: testInfo.outputPath("facilities-student-390.png"), fullPage: true });
  } finally {
    await db.query("DELETE FROM custody_loan WHERE institution_id=$1 AND book_id IN (SELECT id FROM library_item WHERE institution_id=$1 AND title LIKE $2)", [f.institution, `% ${tag}`]);
    await db.query("DELETE FROM library_item WHERE institution_id=$1 AND title LIKE $2", [f.institution, `% ${tag}`]);
    await db.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=$2", [f.institution, lab]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, lab]);
    await db.end();
  }
});

// covers: CR-020
test("the office records a lab induction and the student requests access", async ({ browser,baseURL },info)=>{
  const db=new Client({connectionString:process.env.MIGRATION_DATABASE_URL});
  await db.connect();
  const room=randomUUID(), lab=`Fictional supervised lab ${room.slice(0,8)}`;
  const office=await browser.newPage({baseURL,extraHTTPHeaders:browserIdentity(),viewport:{width:1366,height:768}});
  const student=await browser.newPage({baseURL,extraHTTPHeaders:browserIdentity(),viewport:{width:390,height:844}});
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES($1,$2,$3,'room','Fictional')",[f.institution,room,lab]);
    await signIn(office,"admin");
    await office.goto(at("admin","/facilities"));
    const panel=office.getByRole("region",{name:"Lab safety induction"});
    await panel.getByText("Require induction for a lab",{exact:true}).press("Enter");
    await panel.getByRole("combobox",{name:/Lab room/}).selectOption(room);
    await panel.getByRole("combobox",{name:/Department/}).selectOption(f.department);
    await panel.getByRole("button",{name:"Save lab requirement"}).click();
    await expect(panel.getByText(lab,{exact:true}).first()).toBeVisible();
    await signIn(student,"student");
    await student.goto(at("student","/facilities"));
    const request=student.getByRole("region",{name:"Request a room or lab"});
    const fill=async()=>{
      await request.getByLabel("Room or lab").selectOption(room);
      await request.getByLabel("Purpose").fill("Fictional supervised project");
      await request.getByLabel("People expected").fill("4");  // OP-009 room allocation asks for the group size
      await request.getByLabel("Supervising teacher").selectOption({label:"Riya Rao"});
      await request.locator('input[name="start"]').fill(tomorrowNight);
    };
    await fill();
    await request.getByRole("button",{name:"Request booking"}).click();
    await expect(request.getByRole("alert")).toContainText("valid lab safety induction");
    await panel.getByText("Record or revoke an induction",{exact:true}).click();
    const form=panel.locator("form").filter({has:office.getByRole("button",{name:"Record induction",exact:true})});
    await form.getByRole("combobox",{name:/^Lab/}).selectOption(room);
    await form.getByRole("combobox",{name:/Student/}).selectOption({label:"Asha Sen"});
    await form.getByLabel("Valid through").fill(nextWeek);
    await form.getByRole("button",{name:"Record induction"}).click();
    await expect(form.getByRole("status")).toHaveText("Induction recorded.");
    await student.reload();
    await expect(student.getByRole("region",{name:"Lab safety induction"})).toContainText("Induction recorded through");
    await fill();
    await request.getByRole("button",{name:"Request booking"}).click();
    await expect(student.getByRole("article",{name:`${lab} · Fictional supervised project`})).toContainText("Requested");
    for(const [width,height] of [[390,844],[1366,768]]){
      await student.setViewportSize({width,height});
      expect(await student.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await student.getByRole("region",{name:"Lab safety induction"}).screenshot({path:info.outputPath(`lab-induction-${width}.png`)});
    }
  }finally{
    await Promise.all([student.close(),office.close()]);
    try{
      await db.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=$2",[f.institution,room]);
      await db.query("DELETE FROM lab_induction WHERE institution_id=$1 AND room_id=$2",[f.institution,room]);
      await db.query("DELETE FROM lab_induction_policy WHERE institution_id=$1 AND room_id=$2",[f.institution,room]);
      await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2",[f.institution,room]);
    }finally{await db.end();}
  }
});
