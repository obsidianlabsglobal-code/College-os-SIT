// covers: CR-003, CR-009, CR-010, CR-012, CR-013, CR-015, CR-033
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { browserIdentity } from "./browser-identity";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;

test("a student compares listings, sees what an application still needs, and gets a mentor's résumé review", async ({ browser, baseURL }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6);
  const [course, fellow] = [randomUUID(), randomUUID()];
  const { rows: users } = await db.query<{ id: string; email: string }>('SELECT id,email FROM "user" WHERE email=ANY($1)',
    [[demoEmail("student"), demoEmail("faculty"), demoEmail("admin")]]);
  const id = (alias: string) => users.find(u => u.email === demoEmail(alias))!.id;
  const student = await browser.newPage({ baseURL, extraHTTPHeaders: browserIdentity(), viewport: { width: 390, height: 844 } });
  const mentor = await browser.newPage({ baseURL, extraHTTPHeaders: browserIdentity(), viewport: { width: 1366, height: 768 } });
  let assignment: string | undefined;
  try {
    await db.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by,course_provider)
      VALUES ($1,$2,'course',$3,'Fictional provider','Prerequisite: fictional calculus','https://onlinecourses.nptel.ac.in/fictional',current_date+9,$4,'nptel')`,
    [f.institution, course, `Signals course ${tag}`, id("admin")]);
    await db.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by,funding_terms)
      VALUES ($1,$2,'fellowship',$3,'Fictional trust','Open to current students','https://example.org/fellowship',current_date+9,$4,'Fictional monthly stipend')`,
    [f.institution, fellow, `Fellowship ${tag}`, id("admin")]);
    await db.query("INSERT INTO opportunity_required_material (institution_id,listing_id,position,label) VALUES ($1,$2,1,'Fictional reference letter')",
      [f.institution, fellow]);
    const { rows: [existing] } = await db.query("SELECT 1 FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL", [f.institution, id("student")]);
    if (!existing) assignment = (await db.query<{ id: string }>(`INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by)
      VALUES ($1,$2,$3,$4) RETURNING id`, [f.institution, id("faculty"), id("student"), id("admin")])).rows[0].id;

    await signIn(student, "student");
    await student.goto(at("student", "/opportunities") + `&query=${tag}`);
    await student.getByLabel(`Compare Signals course ${tag}`).check();
    await student.getByLabel(`Compare Fellowship ${tag}`).check();
    await student.getByRole("button", { name: "Compare selected" }).click();
    const compare = student.getByRole("region", { name: "Compare listings" });
    await expect(compare).toContainText("Prerequisite: fictional calculus");
    await expect(compare).toContainText("Fictional monthly stipend");
    await expect(compare).toContainText("Fictional reference letter");
    await expect(compare.getByRole("link", { name: "onlinecourses.nptel.ac.in" })).toBeVisible();
    expect(await student.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await student.screenshot({ path: info.outputPath("compare-listings-390.png"), fullPage: true });

    const listing = student.locator(".listing-card").filter({ hasText: `Fellowship ${tag}` });
    await listing.getByRole("button", { name: "Track" }).click();
    // Wait for the save before leaving, or /careers can load (and later refresh) without the application.
    await expect(listing.getByRole("status")).toHaveText("Saved to My applications.");
    await student.goto(at("student", "/careers"));
    const app = student.getByRole("article", { name: `Fellowship ${tag}` });
    const needs = app.getByRole("region", { name: "What this application needs" });
    await expect(needs).toContainText("Missing · Fictional reference letter");
    await expect(needs).toContainText("How to fix: Prepare it, then mark it ready in the materials checklist.");
    await app.getByText(/Materials checklist/).click();
    await expect(app).toContainText("Required by the listing");
    await expect(app.getByRole("button", { name: "Remove Fictional reference letter" })).toHaveCount(0);
    await app.getByRole("button", { name: "Mark ready" }).click();
    await expect(needs).toContainText("Met · Fictional reference letter");

    await student.getByLabel("Résumé text").fill(`Asha Sen\nFictional résumé ${tag}`);
    await student.getByRole("button", { name: "Save résumé draft" }).click();
    await expect(student.getByRole("region", { name: "Résumé draft" }).getByRole("status")).toHaveText("Résumé draft saved.");
    await student.reload();
    const review = student.getByRole("region", { name: "Résumé review" });
    await review.getByLabel("Mentor").selectOption({ label: "Riya Rao" });
    await review.getByRole("button", { name: "Ask for review" }).click();
    await expect(review).toContainText("Waiting");

    await signIn(mentor, "faculty");
    await mentor.goto(at("faculty", "/mentoring"));
    const queue = mentor.getByRole("article", { name: "Résumé from Asha Sen" });
    await expect(queue).toContainText(`Fictional résumé ${tag}`);
    await queue.getByLabel("Your comments").fill("Lead with the fictional robotics project.");
    await queue.getByRole("button", { name: "Send review" }).click();
    await expect(mentor.getByRole("region", { name: "Résumés to review" })).toContainText("No résumés are waiting for your review.");
    await mentor.screenshot({ path: info.outputPath("resume-review-1366.png"), fullPage: true });

    await student.reload();
    await expect(review).toContainText("Lead with the fictional robotics project.");
    await student.screenshot({ path: info.outputPath("career-readiness-390.png"), fullPage: true });
  } finally {
    await db.query("DELETE FROM resume_review WHERE institution_id=$1 AND student_id=$2", [f.institution, id("student")]);
    await db.query("DELETE FROM resume_draft WHERE institution_id=$1 AND student_id=$2", [f.institution, id("student")]);
    if (assignment) await db.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND id=$2", [f.institution, assignment]);
    await db.query("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=ANY($2)", [f.institution, [course, fellow]]);
    await db.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)", [f.institution, [course, fellow]]);
    await db.end();
  }
});

test("the office maps a skill and records verified graduate outcomes shown with their definitions", async ({ browser, baseURL }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6);
  const skill = `Fictional firmware ${tag}`;
  const { rows: [student] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  const office = await browser.newPage({ baseURL, extraHTTPHeaders: browserIdentity(), viewport: { width: 1366, height: 768 } });
  const learner = await browser.newPage({ baseURL, extraHTTPHeaders: browserIdentity(), viewport: { width: 390, height: 844 } });
  await db.query("DELETE FROM graduate_cohort_member WHERE institution_id=$1 AND student_id=$2", [f.institution, student.id]);
  try {
    await signIn(office, "admin");
    await office.goto(at("admin", "/careers"));
    const map = office.getByRole("region", { name: "Skill map" });
    await map.getByLabel("Skill").fill(skill);
    await map.getByLabel("Record").selectOption({ index: 1 });
    await map.getByRole("button", { name: "Map skill" }).click();
    await expect(map).toContainText(skill);

    const outcomes = office.getByRole("region", { name: "Graduate outcomes" });
    await outcomes.getByLabel("Student").selectOption({ label: "Asha Sen" });
    await outcomes.getByLabel("Graduating year").fill("2096");
    await outcomes.getByRole("button", { name: "Add graduate" }).click();
    const graduate = outcomes.getByRole("article", { name: "Asha Sen · 2096" });
    await graduate.getByLabel("Outcome").selectOption({ label: "Higher studies" });
    await graduate.getByLabel("Evidence checked").fill("Fictional admission letter seen");
    await graduate.getByRole("button", { name: "Record verified outcome" }).click();
    await expect(graduate).toContainText("Higher studies · Fictional admission letter seen");
    const year = outcomes.getByRole("row", { name: /2096/ });
    await expect(year).toContainText("1 (100%)");
    await expect(outcomes).toContainText("Each graduate counts at most once in each column.");
    await office.screenshot({ path: info.outputPath("graduate-outcomes-1366.png"), fullPage: true });

    await signIn(learner, "student");
    await learner.goto(at("student", "/careers"));
    const goals = learner.getByRole("region", { name: "My skill goals" });
    await goals.getByLabel("Skill to develop").fill(skill);
    await goals.getByRole("button", { name: "Add skill" }).click();
    await goals.getByRole("link", { name: `Explore a path for ${skill}` }).click();
    await expect(learner.getByRole("heading", { name: "Mapped by the office" })).toBeVisible();
    await expect(goals).toContainText(`You have not linked evidence for ${skill} yet.`);
    expect(await learner.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await learner.screenshot({ path: info.outputPath("skill-map-390.png"), fullPage: true });
  } finally {
    await db.query("DELETE FROM graduate_cohort_member WHERE institution_id=$1 AND student_id=$2", [f.institution, student.id]);
    await db.query("DELETE FROM career_skill_map WHERE institution_id=$1 AND skill_key=lower($2)", [f.institution, skill]);
    await db.query("DELETE FROM career_skill_target WHERE institution_id=$1 AND student_id=$2 AND skill=$3", [f.institution, student.id, skill]);
    await db.end();
  }
});
