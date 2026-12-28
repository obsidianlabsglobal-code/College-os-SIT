// covers: SA-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

const evidence = "docs/evidence/internal-marks-2026-12-07";
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
mkdirSync(evidence, { recursive: true });
const at = (role: string) => `/marks?institution=${f.institution}&role=${role}${role === "faculty" ? `&offering=${f.offering}` : ""}`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("a teacher adds IA-1, enters marks from the keyboard and publishes; the student sees them on phone and laptop", async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const { rows: [neel] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("outsider")]);
  const clean = async () => {
    await db.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id IN (SELECT id FROM internal_assessment WHERE institution_id=$1 AND offering_id=$2)", [f.institution, f.offering]);
    await db.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND offering_id=$2", [f.institution, f.offering]);
    await db.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'", [f.institution, f.offering, neel.id]);
  };
  try {
    await clean();
    // A second fictional student on the course, so Enter can be seen moving down the grid.
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [f.institution, f.offering, neel.id]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.240.61" });

    await signIn(page, "faculty");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(at("faculty"));
    // With no test yet the page opens on a new one that already has a name; saving the first marks adds it.
    const fresh = page.getByRole("region", { name: "New test" });
    await expect(fresh.getByLabel("Test name")).toHaveValue("IA-1");
    await fresh.getByRole("button", { name: "Save marks" }).click();
    await expect(fresh.getByText("Say how many marks the test is out of.")).toBeVisible();
    await expect(fresh.getByLabel("Out of (maximum marks)")).toBeFocused();
    await fresh.getByLabel("Out of (maximum marks)").fill("30");
    await fresh.getByRole("textbox", { name: "Marks for Asha Sen" }).fill("31");
    await fresh.getByRole("button", { name: "Save marks" }).click();
    await expect(fresh.getByRole("alert")).toContainText("from 0 to 30");
    await expect(fresh.getByRole("textbox", { name: "Marks for Asha Sen" })).toBeFocused();
    await fresh.getByRole("textbox", { name: "Marks for Asha Sen" }).fill("17");
    await fresh.getByRole("button", { name: "Save marks" }).click();
    await expect(page.getByText("Test added and 1 mark saved.")).toBeVisible();

    const entry = page.getByRole("region", { name: /IA-1 marks/ });
    await expect(entry).toContainText("Draft");
    const asha = entry.getByRole("textbox", { name: "Marks for Asha Sen" });
    await asha.fill("18.5");
    await asha.press("Enter");
    await expect(entry.getByRole("textbox", { name: "Marks for Neel Das" })).toBeFocused();
    await page.keyboard.type("ab");
    await entry.getByRole("button", { name: "Save marks" }).click();
    await expect(entry.getByRole("status")).toContainText("Saved 2 marks.");
    await expect(entry).toContainText("Entered 2 of 2 · 1 absent");

    // Drafts stay private until published.
    await signIn(page, "student");
    await page.goto(at("student"));
    await expect(page.getByText("No internal marks have been published yet")).toBeVisible();

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    await entry.getByRole("button", { name: "Publish to students" }).click();
    const dialog = page.getByRole("dialog", { name: "Publish IA-1 marks?" });
    await expect(dialog).toContainText("Every student of");
    await expect(dialog).toContainText("18.5");
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page.getByText("Published. Students on this course")).toBeVisible();
    await expect(entry).toContainText("Published to students");
    await expect(entry.getByRole("button", { name: "Save corrections" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download marks sheet (CSV)" })).toBeVisible();
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty"));
      await page.getByRole("link", { name: "See or correct for IA-1" }).click();
      await expect(entry.getByRole("textbox", { name: "Marks for Asha Sen" })).toHaveValue("18.5");
      await fits(page, width);
      await page.screenshot({ path: `${evidence}/teacher-${width}.png`, fullPage: true });
    }

    await signIn(page, "student");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      await expect(page.getByRole("table", { name: "Internal marks by subject" })).toContainText("18.5 of 30");
      const subject = page.getByRole("article", { name: "Internal marks for Introduction to Programming" });
      await expect(subject).toContainText("IA-1");
      await expect(subject).toContainText("18.5 / 30");
      await fits(page, width);
      await page.screenshot({ path: `${evidence}/student-${width}.png`, fullPage: true });
    }
    expect((await page.request.get(`/marks/export?institution=${f.institution}&role=student&offering=${f.offering}`)).status()).toBe(404);

    await signIn(page, "replacement");
    await page.goto(at("faculty"));
    // Another browser test may give this teacher a class of their own, so check only that this course stays closed to them.
    await expect(page.getByRole("link", { name: "See or correct for IA-1" })).toHaveCount(0);
    expect((await page.request.get(`/marks/export?institution=${f.institution}&role=faculty&offering=${f.offering}`)).status()).toBe(404);
  } finally {
    await clean();
    await db.end();
  }
});

test("a new test goes out in one step from a phone: type, save and publish, confirm the summary", async ({ page }) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const name = `One step ${randomUUID().slice(0, 6)}`;
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.240.64" });
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "faculty");
    await page.goto(`${at("faculty")}&offering=${f.offering}&new=1`);
    const fresh = page.getByRole("region", { name: "New test" });
    await fresh.getByLabel("Test name").fill(name);
    await fresh.getByLabel("Out of (maximum marks)").fill("30");
    await fresh.getByRole("button", { name: "Save and publish" }).click();
    await expect(fresh.getByRole("alert")).toContainText("Type at least one mark first.");
    await fresh.getByRole("textbox", { name: "Marks for Asha Sen" }).fill("21");
    await fresh.getByRole("button", { name: "Save and publish" }).click();
    const dialog = page.getByRole("dialog", { name: `Publish ${name} marks?` });
    await expect(dialog).toContainText("Highest");
    await fits(page, 390);
    await page.screenshot({ path: `${evidence}/publish-summary-390.png` });
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page.getByText("Published. Students on this course")).toBeVisible();
    await expect(page.getByRole("region", { name: `${name} marks` })).toContainText("Published to students");
  } finally {
    await db.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id IN (SELECT id FROM internal_assessment WHERE institution_id=$1 AND name=$2)", [f.institution, name]);
    await db.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND name=$2", [f.institution, name]);
    await db.end();
  }
});

// Two pages open on the same test, as when a teacher has it on a phone and on a laptop.
for (const [width, height, ip] of [[390, 844, 62], [1366, 768, 63]]) test(`an older marks page keeps newer marks and asks about the one both changed, at ${width}px`, async ({ page, context }) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const assessment = randomUUID(), name = `Two pages ${assessment.slice(0, 6)}`;
  const { rows: [neel] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("outsider")]);
  try {
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student') ON CONFLICT DO NOTHING", [f.institution, f.offering, neel.id]);
    await db.query(`INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by) SELECT $1,$2,$3,$4,30,id FROM "user" WHERE email=$5`,
      [f.institution, assessment, f.offering, name, demoEmail("faculty")]);
    await context.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.240.${ip}` });
    await page.setViewportSize({ width, height });
    await signIn(page, "faculty");
    const url = `${at("faculty")}&assessment=${assessment}`, newer = await context.newPage();
    await newer.setViewportSize({ width, height });
    await page.goto(url);
    await newer.goto(url);
    const box = (where: Page, student: string) => where.getByRole("textbox", { name: `Marks for ${student}` });
    await box(newer, "Asha Sen").fill("20");
    await newer.getByRole("button", { name: "Neel Das was absent" }).click();
    await newer.getByRole("button", { name: "Save marks" }).click();
    await expect(newer.getByRole("status")).toContainText("Saved 2 marks.");
    // The older page still shows empty boxes. It changes one of them.
    await box(page, "Asha Sen").fill("12");
    await page.getByRole("button", { name: "Save marks" }).click();
    await expect(page.getByRole("status")).toContainText("1 mark not saved");
    const choice = page.getByRole("group", { name: "Two marks for Asha Sen" });
    await expect(choice).toContainText("saved 20 after you opened this page");
    await fits(page, width);
    await page.screenshot({ path: `${evidence}/two-pages-${width}.png`, fullPage: true });
    await expect(box(page, "Neel Das")).toHaveValue("AB");
    await choice.getByRole("button", { name: "Use my 12" }).click();
    await page.getByRole("button", { name: "Save marks" }).click();
    await expect(page.getByRole("status")).toContainText("Saved 1 mark.");
    await page.reload();
    await expect(box(page, "Asha Sen")).toHaveValue("12");
    await expect(box(page, "Neel Das")).toHaveValue("AB");
    // An emptied box alone removes nothing.
    await box(page, "Asha Sen").fill("");
    await expect(page.getByText("The saved mark 12 stays.")).toBeVisible();
  } finally {
    await db.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id=$2", [f.institution, assessment]);
    await db.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND id=$2", [f.institution, assessment]);
    await db.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'", [f.institution, f.offering, neel.id]);
    await db.end();
  }
});
