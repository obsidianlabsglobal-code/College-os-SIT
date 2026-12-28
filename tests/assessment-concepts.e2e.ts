// covers: FC-008
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("a head approves a concept, a teacher aligns a question to it and composes a draft that states marks per concept", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), outcome = randomUUID();
  const [concept, other, topic, title] = [`Loop tracing ${tag}`, `Recursion ${tag}`, `Loops ${tag}`, `Concept quiz ${tag}`];
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const { rows: [riya] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
    const { rows: [dev] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("hod")]);
    await db.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
      VALUES ($1,$2,$3,'CO87',$4,'approved',$5,$6,'Fictional approval')`, [f.institution, outcome, f.course, `Write iterative programs ${tag}`, riya.id, dev.id]);
    // A second approved concept of the course that the draft will not cover.
    await db.query(`INSERT INTO course_concept (institution_id,course_outcome_id,name,created_by,state,decided_by,decided_at,reason)
      VALUES ($1,$2,$3,$4,'approved',$5,now(),'Fictional approval')`, [f.institution, outcome, other, riya.id, dev.id]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.208.17" });
    // The teacher proposes a concept; it waits for the department head.
    await signIn(page, "faculty");
    await page.goto(at("faculty", "/outcomes"));
    const concepts = page.getByRole("region", { name: "Concepts", exact: true });
    await concepts.getByText("Add a concept", { exact: true }).click();
    const add = concepts.locator("details").filter({ hasText: "Add a concept" });
    await add.getByLabel("Course outcome").selectOption(outcome);
    await add.getByLabel("Concept", { exact: true }).fill(concept);
    await add.getByRole("button", { name: "Add concept" }).click();
    await expect(add.getByRole("status")).toContainText("The department head approves it");
    await expect(page.getByRole("article", { name: `Concept ${concept}` }).locator(".tag")).toHaveText("Awaiting approval");
    // Until it is approved it is not offered on the question bank.
    await page.goto(at("faculty", "/questions"));
    await expect(page.getByRole("region", { name: "Add a question" }).getByLabel(`Introduction to Programming · CO87 · ${other}`)).toBeVisible();
    await expect(page.getByText(`Introduction to Programming · CO87 · ${concept}`)).toHaveCount(0);

    // The head of the department approves it with a reason.
    await signIn(page, "hod");
    await page.goto(at("hod", "/outcomes"));
    const proposal = page.getByRole("article", { name: `Concept ${concept}` });
    await proposal.getByLabel("Decision").selectOption("approved");
    await proposal.getByLabel("Reason").fill("Clear and assessable");
    await proposal.getByRole("button", { name: "Record concept decision" }).click();
    await expect(proposal.locator(".tag")).toHaveText("Approved");
    await expect(proposal).toContainText("Clear and assessable");
    // The head does not keep a question bank.
    await page.goto(at("hod", "/questions"));
    await expect(page.getByRole("heading", { name: "Page unavailable" })).toBeVisible();

    // The teacher tags a question with the approved concept; its outcome comes with it.
    await signIn(page, "faculty");
    await page.goto(at("faculty", "/questions"));
    const form = page.getByRole("region", { name: "Add a question" });
    await form.getByLabel("Topic").fill(topic);
    await form.getByLabel("Question").fill("Trace this loop and give its output.");
    await form.getByLabel("Marks").fill("5");
    await form.getByLabel(`Introduction to Programming · CO87 · ${concept}`).check();
    await form.getByRole("button", { name: "Save question" }).click();
    await expect(form.getByRole("status")).toHaveText("Question saved as a new version.");
    const question = page.getByRole("article", { name: `${topic} question` });
    await expect(question).toContainText(`Concepts: ${concept} (CO87)`);
    await expect(question).toContainText("Assesses Introduction to Programming CO87");

    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty", "/questions"));
      await fits(page, width);
      await page.getByRole("article", { name: `${topic} question` }).screenshot({ path: info.outputPath(`question-concept-${width}.png`) });
    }

    const compose = page.getByRole("region", { name: "Build a draft assignment" });
    await expect(compose).toContainText("A concept no chosen question covers is shown as not assessed.");
    await compose.getByLabel("Course").selectOption(f.offering);
    await compose.getByLabel("Title").fill(title);
    const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 10 * 86400000)) + "T17:00";
    await compose.getByLabel(/^Deadline/).fill(deadline);
    await compose.getByLabel(`${topic} · v1 · 5 marks · CO87 · concepts: ${concept}`).check();
    await compose.getByRole("button", { name: "Create draft assignment" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText(`Concept coverage: ${concept} (CO87) 5 marks · not assessed: ${other} (CO87)`)).toBeVisible();
    const coverage = page.getByRole("region", { name: "Concept coverage" });
    await expect(coverage.getByRole("listitem").filter({ hasText: concept })).toContainText("5 marks");
    await expect(coverage.getByRole("listitem").filter({ hasText: other })).toContainText("Not assessed");
    const draft = page.url();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(draft);
      await expect(page.getByRole("region", { name: "Concept coverage" })).toBeVisible();
      await fits(page, width);
      await page.screenshot({ path: info.outputPath(`assessment-concepts-draft-${width}.png`), fullPage: true });
    }

    // A teacher who does not teach the course sees neither the concept choice nor the draft's coverage.
    await signIn(page, "replacement");
    await page.goto(at("faculty", "/questions"));
    await expect(page.getByText(`Introduction to Programming · CO87 · ${concept}`)).toHaveCount(0);
    await page.goto(draft);
    await expect(page.getByRole("region", { name: "Concept coverage" })).toHaveCount(0);
  } finally {
    await db.query("DELETE FROM assessment_outcome WHERE course_outcome_id=$1", [outcome]);
    await db.query("DELETE FROM assignment WHERE title=$1", [title]);
    await db.query("DELETE FROM bank_question_version WHERE question_id IN (SELECT id FROM bank_question WHERE topic=$1)", [topic]);
    await db.query("DELETE FROM bank_question WHERE topic=$1", [topic]);
    await db.query("DELETE FROM course_concept WHERE institution_id=$1 AND course_outcome_id=$2", [f.institution, outcome]);
    await db.query("DELETE FROM course_outcome WHERE id=$1", [outcome]);
    await db.end();
  }
});
