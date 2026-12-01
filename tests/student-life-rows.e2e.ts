// covers: SL-007, SL-013, SL-014, SL-016, SL-017, SL-004
import "../scripts/environment";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

const signIn = async (page: Page, alias: string) => {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
};
const at = (role: string, path: string, extra = "") => `${path}?institution=${f.institution}&role=${role}${extra}`;
async function bothSizes(page: Page, info: TestInfo, name: string) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}
const idOf = async (db: Client, alias: string) => (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;

test("SL-007: the office lists an office; a student finds it with its requirements and channel", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const name = `Scholarship desk ${randomUUID().slice(0, 6)}`;
  try {
    await page.setViewportSize({ width: 1366, height: 768 });
    await signIn(page, "admin");
    await page.goto(at("admin", "/policies"));
    const offices = page.getByRole("region", { name: "Offices and how to reach them" });
    await offices.getByText("Add an office").click();
    await offices.getByLabel("Office name").fill(name);
    await offices.getByLabel("Where it is").fill("Ground floor, Admin block");
    await offices.getByLabel("Hours").fill("Mon–Fri, 10:00–16:00");
    await offices.getByLabel("What to bring").fill("Income certificate and fee receipt");
    await offices.getByRole("combobox", { name: /^How it takes requests/ }).selectOption("request");
    await offices.getByLabel("Contact details").fill("Send a scholarship request");
    await offices.getByRole("button", { name: "Add office" }).click();
    await expect(offices.getByRole("table", { name: "College offices" })).toContainText(name);

    await signIn(page, "student");
    await page.goto(at("student", "/policies"));
    await expect(page.getByRole("table", { name: "College offices" })).toContainText("Income certificate and fee receipt");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("article", { name })).toContainText("Through a NEXUS request");
    await bothSizes(page, info, "office-directory");
  } finally {
    await db.query("DELETE FROM audit_event WHERE entity_id IN (SELECT id FROM office_directory_entry WHERE name=$1)", [name]);
    await db.query("DELETE FROM office_directory_entry WHERE name=$1", [name]);
    await db.end();
  }
});

test("SL-014 and SL-016: a student asks the office for a mentor; the office approves and records a representative", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const neel = await idOf(db, "outsider");
  const position = `Class representative ${randomUUID().slice(0, 6)}`;
  const before = (await db.query("SELECT id FROM mentor_assignment WHERE student_id=$1 AND ended_at IS NULL", [neel])).rows.map(r => r.id);
  try {
    await signIn(page, "outsider");
    await page.goto(at("student", "/mentoring"));
    const ask = page.getByRole("region", { name: "Ask for a mentor" });
    await ask.getByLabel("Why you would like a mentor").fill("Choosing electives for next year");
    await ask.getByRole("button", { name: "Send mentor request" }).click();
    await expect(ask.getByText("Waiting for a decision")).toBeVisible();

    await signIn(page, "admin");
    await page.goto(at("admin", "/mentoring"));
    const request = page.getByRole("article", { name: "Mentor request from Neel Das" }).first();
    await request.getByRole("combobox", { name: /^Decision/ }).selectOption("approve");
    await request.getByRole("combobox", { name: /^Mentor to assign/ }).selectOption({ label: "Riya Rao" });
    await request.getByLabel("Note to the student").fill("Riya advises first years");
    await request.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("region", { name: "Assign a mentor" })).toContainText("Neel Das · mentored by Riya Rao");
    await bothSizes(page, info, "mentor-requests");

    await page.goto(at("admin", "/cases", "&kind=representation"));
    const reps = page.getByRole("region", { name: "Student representatives" });
    await reps.getByText("Record a representative").click();
    await reps.getByRole("combobox", { name: /^Student/ }).selectOption({ label: "Neel Das" });
    await reps.getByLabel("Position").fill(position);
    await reps.getByLabel("Reason").fill("Elected in the class vote");
    await reps.getByRole("button", { name: "Record representative" }).click();
    await expect(reps.getByRole("table", { name: "Student representatives" })).toContainText(position);

    await signIn(page, "student");
    await page.goto(at("student", "/cases", "&kind=representation"));
    await expect(page.getByRole("table", { name: "Student representatives" })).toContainText("Elected in the class vote");
    await bothSizes(page, info, "representatives");
  } finally {
    const reqs = (await db.query("SELECT id FROM mentorship_request WHERE student_id=$1", [neel])).rows.map(r => r.id);
    const pairs = (await db.query("SELECT id FROM mentor_assignment WHERE student_id=$1 AND id<>ALL($2::uuid[])", [neel, before])).rows.map(r => r.id);
    const reps = (await db.query("SELECT id FROM student_representative WHERE position=$1", [position])).rows.map(r => r.id);
    await db.query("DELETE FROM audit_event WHERE entity_id=ANY($1::uuid[])", [[...reqs, ...pairs, ...reps, ...before]]);
    await db.query("DELETE FROM mentorship_request WHERE id=ANY($1::uuid[])", [reqs]);
    await db.query("DELETE FROM mentor_assignment WHERE id=ANY($1::uuid[])", [pairs]);
    await db.query("UPDATE mentor_assignment SET ended_at=NULL WHERE id=ANY($1::uuid[])", [before]);
    await db.query("DELETE FROM student_representative WHERE id=ANY($1::uuid[])", [reps]);
    await db.end();
  }
});

test("SL-017, SL-004 and SL-013: campus discussion report and moderation; join a society; a verified club achievement in the portfolio", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6), club = randomUUID(), event = randomUUID(), achievement = randomUUID();
  const [asha, admin] = [await idOf(db, "student"), await idOf(db, "admin")];
  const title = `Hostel wifi ${tag}`;
  try {
    await db.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
      VALUES ($1,$2,$3,'academic',$4,'Talks on power electronics','Fictional','open','campus','approved')`, [f.institution, club, admin, `Power Electronics Society ${tag}`]);
    await db.query("INSERT INTO club (institution_id,id) VALUES ($1,$2)", [f.institution, club]);

    await signIn(page, "faculty");
    await page.goto(at("faculty", "/discussions"));
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Message").fill("Selling hostel wifi passwords");
    await page.getByRole("button", { name: "Post thread" }).click();
    const thread = page.getByRole("article", { name: title, exact: true });
    await expect(thread).toBeVisible();

    await signIn(page, "student");
    await page.goto(at("student", "/discussions"));
    await page.getByRole("article", { name: title, exact: true }).getByText("Report this post").click();
    await page.getByRole("article", { name: title, exact: true }).getByLabel("What is wrong with it?").fill("Sharing network passwords");
    await page.getByRole("article", { name: title, exact: true }).getByRole("button", { name: "Send report" }).click();
    await expect(page.getByRole("article", { name: title, exact: true }).getByText("You reported this post.")).toBeVisible();

    await signIn(page, "admin");
    await page.goto(at("admin", "/discussions"));
    const report = page.getByRole("article", { name: `Report on ${title}` });
    await report.getByRole("combobox", { name: /^Decision/ }).selectOption("hidden");
    await report.getByLabel("Reason or note").fill("Network passwords are not shared here");
    await report.getByRole("button", { name: "Record moderation" }).click();
    await expect(page.getByRole("article", { name: title, exact: true }).getByText("Removed by a moderator")).toBeVisible();
    await bothSizes(page, info, "campus-discussions");

    await signIn(page, "student");
    await page.goto(at("student", "/groups"));
    const society = page.getByRole("article", { name: `Power Electronics Society ${tag}` });
    await society.getByRole("button", { name: `Join Power Electronics Society ${tag}` }).click();
    await expect(society.getByText("You are a member")).toBeVisible();
    await bothSizes(page, info, "academic-societies");

    await db.query(`INSERT INTO club_event (institution_id,id,club_id,author_id,title,location,requirements,audience,starts_at,ends_at,capacity,state)
      VALUES ($1,$2,$3,$4,'Inverter teardown','Fictional lab','None','club',now()-interval '2 days',now()-interval '2 days'+interval '1 hour',30,'completed')`, [f.institution, event, club, admin]);
    await db.query(`INSERT INTO club_achievement (institution_id,club_id,id,account_id,event_id,title,checked_by,checked_at,decision)
      VALUES ($1,$2,$3,$4,$5,'Presented the inverter teardown',$6,now(),'verified')`, [f.institution, club, achievement, asha, event, admin]);
    await page.goto(at("student", "/profile"));
    const portfolio = page.getByRole("region", { name: "Portfolio", exact: true });
    const item = portfolio.getByRole("listitem").filter({ hasText: "Club achievement: Presented the inverter teardown" });
    await item.getByRole("button", { name: "Include" }).click();
    await expect(item.getByRole("button", { name: "Remove" })).toBeVisible();
    await bothSizes(page, info, "portfolio-club");
  } finally {
    const posts = (await db.query("SELECT id FROM community_discussion WHERE title=$1", [title])).rows.map(r => r.id);
    const reports = (await db.query("SELECT id FROM discussion_report WHERE community_post_id=ANY($1::uuid[])", [posts])).rows.map(r => r.id);
    await db.query("DELETE FROM audit_event WHERE entity_id=ANY($1::uuid[])", [[...posts, ...reports, club, achievement]]);
    await db.query("DELETE FROM discussion_report WHERE id=ANY($1::uuid[])", [reports]);
    await db.query("DELETE FROM community_discussion WHERE id=ANY($1::uuid[])", [posts]);
    await db.query("DELETE FROM portfolio_item WHERE source='club' AND source_id=$1", [achievement]);
    await db.query("DELETE FROM club_achievement WHERE club_id=$1", [club]);
    await db.query("DELETE FROM club_event WHERE club_id=$1", [club]);
    await db.query("DELETE FROM club_member WHERE club_id=$1", [club]);
    await db.query("DELETE FROM club WHERE id=$1", [club]);
    await db.query("DELETE FROM club_proposal WHERE id=$1", [club]);
    await db.end();
  }
});
