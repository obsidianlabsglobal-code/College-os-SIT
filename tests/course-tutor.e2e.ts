// Exercises PL-001, PL-002 and PL-003 in Chromium (course tutor and guided questions pages). Not run on the build computer.
import "../scripts/environment";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// A form that changes a record's state can leave the page with its confirmation. Wait for the request to finish, then accept
// the confirmation or, if its form has gone, the absence of any error; later steps check the saved state itself.
async function settled(message: Locator) {
  const page = message.page();
  await page.waitForLoadState("networkidle");
  await expect(async () => {
    if (await message.isVisible()) return;
    const errors = (await page.locator("p.error, [role=alert]").allTextContents()).map(text => text.trim()).filter(text => text && !/^NEXUS/.test(text));
    expect(errors, "no error is shown").toEqual([]);
  }).toPass({ timeout: 8000 });
}

async function signIn(page: Page, alias: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
async function noOverflow(page: Page, info: { outputPath(name: string): string }, name: string) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("a student asks about course materials, reads the teacher's explanation and works through guided questions", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = `Tutor walk ${randomUUID().slice(0, 6)}`;
  const resource = randomUUID(), note = randomUUID(), set = randomUUID();
  try {
    const faculty = (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")])).rows[0].id;
    await db.query("INSERT INTO course_resource (institution_id,id,offering_id,title,created_by) VALUES ($1,$2,$3,$4,$5)", [f.institution, resource, f.offering, `${tag} handout`, faculty]);
    await db.query(`INSERT INTO course_resource_version (institution_id,resource_id,version,filename,mime,bytes,uploaded_by) VALUES ($1,$2,1,'notes.txt','text/plain',$3,$4)`,
      [f.institution, resource, Buffer.from("Pointers hold addresses.\n\nA null pointer points to nothing; dereferencing it crashes the program."), faculty]);
    await db.query(`INSERT INTO concept_note (institution_id,id,offering_id,author_id,concept,explanation,published_at) VALUES ($1,$2,$3,$4,$5,'A null pointer holds no address.',now())`,
      [f.institution, note, f.offering, faculty, `${tag} null pointer`]);
    await db.query("INSERT INTO concept_note_source (institution_id,note_id,resource_id) VALUES ($1,$2,$3)", [f.institution, note, resource]);
    await db.query("INSERT INTO guided_set (institution_id,id,offering_id,author_id,topic,steps,published_at) VALUES ($1,$2,$3,$4,$5,1,now())", [f.institution, set, f.offering, faculty, `${tag} recursion`]);
    await db.query("INSERT INTO guided_step (institution_id,set_id,position,prompt,hint) VALUES ($1,$2,1,'What stops a recursive function?','Think about the smallest input.')", [f.institution, set]);
    await db.query(`INSERT INTO guided_key_point (institution_id,set_id,position,point,label,phrases) VALUES ($1,$2,1,1,'Names the base case','{base case}'),
      ($1,$2,1,2,'Says it returns without recursing','{returns directly}')`, [f.institution, set]);

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "student");
    const query = `institution=${f.institution}&role=student`;
    await page.goto(`/aura?${query}`);
    await page.getByRole("link", { name: "Course tutor" }).click();
    await page.getByRole("textbox", { name: "Question", exact: true }).fill("What happens with a null pointer?");
    await page.getByRole("button", { name: "Search my materials" }).click();
    const answer = page.getByRole("region", { name: "Passages that answer your question" }).or(page.locator("#answer"));
    await expect(answer.getByText("dereferencing it crashes the program")).toBeVisible();
    await expect(answer.getByText(`${tag} handout, version 1, paragraph 2`, { exact: false })).toBeVisible();
    await expect(answer.getByText("No AI model approved")).toBeVisible();
    await noOverflow(page, info, "tutor-answer");
    await answer.getByRole("button", { name: "Keep this question" }).click();
    await settled(answer.getByText("Kept in your questions."));
    await page.reload();
    await expect(page.getByRole("region", { name: "Your kept questions" }).getByText("What happens with a null pointer?")).toBeVisible();

    await page.getByRole("textbox", { name: "Explain a concept" }).fill("null pointer");
    await page.getByRole("button", { name: "Explain", exact: true }).click();
    await expect(page.getByRole("article", { name: `Teacher's explanation: ${tag} null pointer` })).toBeVisible();
    await expect(page.getByText("A null pointer holds no address.").first()).toBeVisible();

    await page.getByRole("link", { name: `${tag} recursion` }).click();
    await page.getByRole("button", { name: "Start" }).click();
    await page.getByLabel("Your answer").fill("It needs a base case.");
    await page.getByRole("button", { name: "Check my answer" }).click();
    await expect(page.getByText("1 reasoning gap to review")).toBeVisible();
    await expect(page.getByText("Covered", { exact: true })).toBeVisible();
    await expect(page.getByText("Missed", { exact: true })).toBeVisible();
    await expect(page.getByText("Hint: Think about the smallest input.")).toBeVisible();
    await noOverflow(page, info, "guided-review");
  } finally {
    await db.query("DELETE FROM tutor_question WHERE institution_id=$1 AND question='What happens with a null pointer?'", [f.institution]);
    await db.query("DELETE FROM guided_response WHERE institution_id=$1 AND attempt_id IN (SELECT id FROM guided_attempt WHERE institution_id=$1 AND set_id=$2)", [f.institution, set]);
    for (const table of ["guided_attempt", "guided_key_point", "guided_step"]) await db.query(`DELETE FROM ${table} WHERE institution_id=$1 AND set_id=$2`, [f.institution, set]);
    await db.query("DELETE FROM guided_set WHERE institution_id=$1 AND id=$2", [f.institution, set]);
    await db.query("DELETE FROM concept_note_source WHERE institution_id=$1 AND note_id=$2", [f.institution, note]);
    await db.query("DELETE FROM concept_note WHERE institution_id=$1 AND id=$2", [f.institution, note]);
    await db.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [f.institution, resource]);
    await db.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [f.institution, resource]);
    await db.end();
  }
});

test("a teacher writes a draft explanation and publishes it from a laptop", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const concept = `Explanation walk ${randomUUID().slice(0, 6)}`;
  try {
    await page.setViewportSize({ width: 1366, height: 768 });
    await signIn(page, "faculty");
    await page.goto(`/aura/tutor?institution=${f.institution}&role=faculty&course=${f.offering}`);
    await page.getByText("Write an explanation").click();
    await page.getByLabel("Concept", { exact: true }).last().fill(concept);
    await page.getByLabel("Explanation", { exact: true }).last().fill("Plain words about the concept.");
    await page.getByRole("button", { name: "Save draft explanation" }).click();
    await settled(page.getByText("Draft explanation saved."));
    await page.reload();
    await page.getByRole("button", { name: `Publish ${concept}` }).click();
    await expect(page.getByText("Published", { exact: true }).first()).toBeVisible();  // the publish button leaves with its message
    await noOverflow(page, info, "tutor-teacher");
  } finally {
    await db.query("DELETE FROM concept_note_source WHERE institution_id=$1 AND note_id IN (SELECT id FROM concept_note WHERE institution_id=$1 AND concept=$2)", [f.institution, concept]);
    await db.query("DELETE FROM concept_note WHERE institution_id=$1 AND concept=$2", [f.institution, concept]);
    await db.end();
  }
});
