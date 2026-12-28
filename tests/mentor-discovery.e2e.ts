// covers: CR-017
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

async function openMentoring(page: Page, role: "faculty"|"student"|"admin") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(role));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`/mentoring?institution=${fixtures.institution}&role=${role}`);
}

test("an approved faculty mentor receives and answers a student's contact request",async ({browser,baseURL},info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1","localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const owner = new Client({connectionString:url});
  await owner.connect();
  const [a,b,c] = randomBytes(3);
  const extraHTTPHeaders = {"x-forwarded-for":`198.${18+a%2}.${b}.${c}`};
  const faculty = await browser.newPage({baseURL,extraHTTPHeaders});
  const admin = await browser.newPage({baseURL,extraHTTPHeaders});
  const student = await browser.newPage({baseURL,extraHTTPHeaders,viewport:{width:390,height:844}});
  const expertise = `Fictional robotics ${randomBytes(4).toString("hex")}`;
  try {
    await openMentoring(faculty,"faculty");
    await faculty.getByLabel("Expertise").fill(expertise);
    await faculty.getByRole("button",{name:"Send listing for review"}).click();
    await expect(faculty.getByText("Listing status: pending")).toBeVisible();
    await openMentoring(student,"student");
    await expect(student.getByText(expertise)).toHaveCount(0);
    await openMentoring(admin,"admin");
    const listing = admin.getByRole("listitem").filter({hasText:expertise});
    await listing.getByRole("button",{name:"Approve mentor listing"}).click();
    await expect(listing).toHaveCount(0);
    await student.reload();
    const mentor = student.getByRole("listitem").filter({hasText:expertise});
    await mentor.getByText("Request a conversation").click();
    await mentor.getByLabel("What would you like to discuss?").fill("Can we discuss designing a robot?");
    await mentor.getByRole("button",{name:"Send contact request"}).click();
    await expect(student.getByText("Status: pending")).toBeVisible();
    await faculty.reload();
    await faculty.getByRole("combobox",{name:"Decision",exact:true}).selectOption("accepted");
    await faculty.getByRole("button",{name:"Record decision"}).click();
    await expect(faculty.getByText("Status: accepted")).toBeVisible();
    await student.reload();
    await expect(student.getByText("Status: accepted")).toBeVisible();
    for (const width of [390,1280]) {
      await student.setViewportSize({width,height:900});
      expect(await student.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await student.screenshot({path:info.outputPath(`mentor-discovery-${width}.png`),fullPage:true});
    }
  } finally {
    await Promise.all([faculty.close(),admin.close(),student.close()]);
    try {
      const args = [fixtures.institution,demoEmail("faculty"),expertise];
      await owner.query(`DELETE FROM mentor_contact_request r USING mentor_listing l,"user" u
        WHERE (r.institution_id,r.faculty_id)=(l.institution_id,l.faculty_id) AND l.faculty_id=u.id
          AND l.institution_id=$1 AND u.email=$2 AND l.expertise=$3`,args);
      await owner.query(`DELETE FROM mentor_listing l USING "user" u WHERE l.faculty_id=u.id
        AND l.institution_id=$1 AND u.email=$2 AND l.expertise=$3`,args);
    } finally { await owner.end(); }
  }
});
