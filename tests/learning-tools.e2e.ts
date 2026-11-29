// Exercises PL-009, PL-010, PL-012 and PL-013 in the browser (not run on the build computer: Chromium cannot be downloaded there).
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, alias: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
async function noOverflow(page: Page, name: string, path: (name: string) => string) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: path(`${name}-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

test("a student maps concepts, keeps a knowledge hub, corrects a suggestion and completes recovery practice", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6);
  const query = `institution=${f.institution}&role=student`;
  const id = async (alias: string) => (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  const [student, faculty, hod] = [await id("student"), await id("faculty"), await id("hod")];
  // A low outcome with a tagged practice quiz of four teacher-written questions.
  const used = new Set((await db.query<{ code: string }>("SELECT code FROM course_outcome WHERE institution_id=$1 AND course_id=$2", [f.institution, f.course])).rows.map(r => r.code));
  const code = Array.from({ length: 50 }, (_, n) => `CO${40 + n}`).find(c => !used.has(c))!;
  const outcome = (await db.query<{ id: string }>(`INSERT INTO course_outcome (institution_id,course_id,code,statement,state,proposed_by,decided_by,reason)
    VALUES ($1,$2,$3,$4,'approved',$5,$6,'Fictional approval') RETURNING id`, [f.institution, f.course, code, `Explain sampling ${tag}`, faculty, hod])).rows[0].id;
  const assignment = randomUUID();
  await db.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,$4,'Fictional',now()-interval '2 days',10,now()-interval '5 days')`, [f.institution, assignment, f.offering, `Recovery browser ${tag}`]);
  const submission = (await db.query<{ id: string }>(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
    VALUES ($1,$2,$3,'Fictional',now()-interval '3 days',gen_random_uuid()) RETURNING id`, [f.institution, assignment, student])).rows[0].id;
  await db.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,2,'Fictional',now())", [f.institution, submission]);
  await db.query("INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4)", [f.institution, assignment, outcome, faculty]);
  const quiz = (await db.query<{ id: string }>("INSERT INTO practice_quiz (institution_id,offering_id,author_id,title,published_at) VALUES ($1,$2,$3,$4,now()) RETURNING id",
    [f.institution, f.offering, faculty, `Sampling browser ${tag}`])).rows[0].id;
  for (const n of [1, 2, 3, 4]) await db.query(`INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation) VALUES ($1,$2,$3,$4,$5,0,$6)`,
    [f.institution, quiz, n, `Question ${n} ${tag}`, ["Right", "Wrong"], `Explanation ${n}.`]);
  try {
    // Teacher tags the quiz with the outcome on the quiz page.
    await signIn(page, "faculty");
    await page.goto(`/courses/${f.offering}/quizzes/${quiz}?institution=${f.institution}&role=faculty`);
    await page.getByRole("button", { name: `Tag ${code}` }).click();
    await expect(page.getByRole("button", { name: `Untag ${code}` })).toBeVisible();
    await noOverflow(page, "quiz-outcomes", n => info.outputPath(n));
    await page.getByRole("button", { name: "Sign out", exact: true }).click();

    await signIn(page, "student");
    // Concept map (PL-009)
    await page.goto(`/learning?${query}`);
    await page.getByRole("link", { name: "Concept map" }).click();
    await expect(page.getByRole("heading", { name: "Concept map", level: 1 })).toBeVisible();
    for (const title of [`Sampling ${tag}`, `Aliasing ${tag}`]) {
      await page.getByLabel("Concept", { exact: true }).first().fill(title);
      await page.getByRole("button", { name: "Add concept" }).click();
      await expect(page.getByRole("article", { name: `Concept: ${title}` })).toBeVisible();
    }
    const sampling = page.getByRole("article", { name: `Concept: Sampling ${tag}` });
    await sampling.getByText(`Link or change Sampling ${tag}`).click();
    await sampling.getByLabel("Links to").selectOption({ label: `Aliasing ${tag}` });
    await sampling.getByLabel("How they relate (optional)").fill("causes");
    await sampling.getByRole("button", { name: "Link concepts" }).click();
    await expect(sampling.getByText(`→ causes Aliasing ${tag}`)).toBeVisible();
    await expect(page.getByRole("img", { name: "Map picture" })).toBeVisible();
    await noOverflow(page, "concepts", n => info.outputPath(n));

    // Knowledge hub (PL-010)
    await page.goto(`/learning/hub?${query}`);
    await page.getByLabel("Collection name").fill(`Signals ${tag}`);
    await page.getByRole("button", { name: "Add collection" }).click();
    await page.getByText(`Add to Signals ${tag}`).click();
    await page.getByLabel("Link title").fill(`Fourier primer ${tag}`);
    await page.getByLabel("Web address (starts with https:// or http://)").fill("https://example.org/fourier");
    await page.getByLabel("Tags, separated by commas (optional)").last().fill("fourier");
    await page.getByRole("button", { name: "Add link" }).click();
    await expect(page.getByRole("link", { name: `Fourier primer ${tag}` })).toBeVisible();
    await page.getByLabel("Words in a title, note or tag").fill("primer");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByRole("link", { name: `Fourier primer ${tag}` })).toBeVisible();
    await noOverflow(page, "hub", n => info.outputPath(n));

    // Suggestions (PL-012): the low outcome is suggested with its reason; marking it understood hides it; undo brings it back.
    await page.goto(`/learning/suggestions?${query}`);
    const reason = page.getByRole("article").filter({ hasText: `tagged ${code}` });
    await expect(reason.getByText("20%, below the 60% needed to attain it.", { exact: false })).toBeVisible();
    await reason.getByRole("button", { name: "I already understand this" }).click();
    await expect(page.getByRole("article").filter({ hasText: `tagged ${code}` })).toHaveCount(0);
    const correction = page.getByRole("listitem").filter({ hasText: `Already understood: Introduction to Programming · ${code}` });
    await correction.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("article").filter({ hasText: `tagged ${code}` })).toHaveCount(1);
    await noOverflow(page, "suggestions", n => info.outputPath(n));

    // Recovery (PL-013): start, practise, reassess on different questions.
    await page.goto(`/learning/recovery?${query}`);
    await page.getByRole("button", { name: `Start practice for ${code}` }).click();
    await expect(page.getByRole("heading", { name: "Practise" })).toBeVisible();
    for (const radio of await page.getByRole("radio", { name: "Right", exact: true }).all()) await radio.check();
    await page.getByRole("button", { name: "Check my practice" }).click();
    await expect(page.getByText("2 of 2")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Check yourself on new questions" })).toBeVisible();
    for (const radio of await page.getByRole("radio", { name: "Wrong", exact: true }).all()) await radio.check();
    await page.getByRole("button", { name: "Check my answers" }).click();
    await expect(page.getByText("0 of 2 (0%)")).toBeVisible();
    await noOverflow(page, "recovery-detail", n => info.outputPath(n));
    await page.goto(`/learning/recovery?${query}`);
    await expect(page.getByText("Completed").first()).toBeVisible();
    await noOverflow(page, "recovery", n => info.outputPath(n));
    // Marks are unchanged.
    expect((await db.query<{ marks: number }>("SELECT marks::float8 AS marks FROM grade WHERE institution_id=$1 AND submission_id=$2", [f.institution, submission])).rows).toEqual([{ marks: 2 }]);
  } finally {
    await db.query("DELETE FROM learning_recovery_item WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM learning_recovery WHERE institution_id=$1 AND course_outcome_id=$2", [f.institution, outcome]);
    await db.query("DELETE FROM recommendation_correction WHERE institution_id=$1 AND student_id=$2", [f.institution, student]);
    await db.query("DELETE FROM practice_quiz_outcome WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=$2", [f.institution, assignment]);
    await db.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id=$2", [f.institution, submission]);
    await db.query("DELETE FROM submission WHERE institution_id=$1 AND id=$2", [f.institution, submission]);
    await db.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [f.institution, assignment]);
    await db.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=$2", [f.institution, outcome]);
    await db.query("DELETE FROM concept_link WHERE institution_id=$1 AND student_id=$2", [f.institution, student]);
    await db.query("DELETE FROM concept WHERE institution_id=$1 AND student_id=$2 AND title LIKE $3", [f.institution, student, `% ${tag}`]);
    await db.query("DELETE FROM knowledge_tag WHERE institution_id=$1 AND reference_id IN (SELECT id FROM knowledge_reference WHERE institution_id=$1 AND student_id=$2)", [f.institution, student]);
    await db.query("DELETE FROM knowledge_reference WHERE institution_id=$1 AND student_id=$2", [f.institution, student]);
    await db.query("DELETE FROM knowledge_collection WHERE institution_id=$1 AND student_id=$2", [f.institution, student]);
    await db.end();
  }
});
