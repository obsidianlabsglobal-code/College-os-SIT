// Course feedback in Chromium: a head opens a round, a student answers and changes the answer without scripts, and the teacher reads totals and writes one line
// back. Not run on the building computer (no browser there), so it carries no covers line. The rules themselves are in tests/course-feedback.test.ts.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, alias: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
async function fits(page: Page, path: (name: string) => string, name: string) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: path(`${name}-${width}.png`), fullPage: true });
  }
}

test("a head asks, a student answers in one form and changes it, the teacher reads it after the last day", async ({ browser }, info) => {
  test.setTimeout(150000);
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }), tag = randomUUID().slice(0, 6), course = randomUUID(), offering = randomUUID(), name = `Fictional Machines ${tag}`;
  const mates = Array.from({ length: 8 }, (_, n) => `fb-e2e-${n}-${tag}`), at = (role: string, path = "") => `/feedback${path}?institution=${f.institution}&role=${role}`;
  await db.connect();
  try {
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT a,'Made Up',a||'@nexus.example.invalid',true FROM unnest($1::text[]) a`, [mates]);
    await db.query("INSERT INTO membership (institution_id,account_id,role) SELECT $1,a,'student' FROM unnest($2::text[]) a", [f.institution, mates]);
    await db.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [f.institution, course, f.department, name]);
    await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, offering, course, f.section, f.term]);
    await db.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1::uuid,$2::uuid,a,'student' FROM unnest($3::text[]) a UNION ALL SELECT $1,$2,id,CASE WHEN email=$4 THEN 'student' ELSE 'faculty' END FROM "user" WHERE email IN ($4,$5)`,
      [f.institution, offering, mates, demoEmail("student"), demoEmail("faculty")]);

    const head = await (await browser.newContext()).newPage();
    await signIn(head, "hod");
    await head.goto(at("hod"));
    await head.getByRole("checkbox", { name: new RegExp(name) }).check();
    await head.getByRole("button", { name: "A week" }).click();
    await head.getByRole("button", { name: "Open the round" }).click();
    await expect(head.getByText("0 of 9 answered")).toBeVisible();
    await fits(head, n => info.outputPath(n), "feedback-head");

    // The student's form needs no script: signed in, then opened again with scripts off.
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } }), first = await context.newPage();
    await signIn(first, "student");
    const plain = await browser.newContext({ javaScriptEnabled: false, storageState: await context.storageState(), viewport: { width: 390, height: 844 } }), student = await plain.newPage();
    await student.goto(at("student"));
    await student.getByRole("link", { name: `Answer about ${name}` }).click();
    await expect(student.getByRole("heading", { level: 1, name })).toBeVisible();
    for (const [question, answer] of [["Are the explanations clear?", "Mostly"], ["How is the pace of the class?", "About right"], ["Do your doubts get answered?", "Always"], ["Do marks and comments on your work come back in time?", "Rarely"], ["Is the class time used well?", "Mostly"]]) {
      const box = student.getByRole("group", { name: question }).getByRole("radio", { name: answer, exact: true });
      expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await box.check();
    }
    await student.getByLabel("One thing to keep, one thing to change (optional)").fill("Keep the worked examples");
    await student.getByRole("button", { name: "Save my answers" }).click();
    await expect(student.getByRole("status").filter({ hasText: /^Saved/ })).toBeVisible();
    await student.goto(at("student"));
    await student.getByRole("link", { name: `Change your answer about ${name}` }).click();
    await expect(student.getByRole("group", { name: "How is the pace of the class?" }).getByRole("radio", { name: "About right" })).toBeChecked();
    await student.getByRole("group", { name: "How is the pace of the class?" }).getByRole("radio", { name: "A little fast" }).check();
    await student.getByRole("button", { name: "Save the change" }).click();
    await expect(student.getByRole("link", { name: `Change your answer about ${name}` })).toBeVisible();
    await first.goto(at("student"));
    await first.getByRole("link", { name: `Change your answer about ${name}` }).click();
    await fits(first, n => info.outputPath(n), "feedback-answer");

    // Seven made-up classmates, and the last day passes.
    const { rows: [k] } = await db.query<{ id: string; round_id: string }>("SELECT id,round_id FROM course_feedback_course WHERE offering_id=$1", [offering]);
    await db.query("INSERT INTO course_feedback_answer (institution_id,course_id,code,a1,a2,a3,a4,a5) SELECT $1,$2,md5(n::text)||md5(n::text),1+n%3,3,1,2,1+n%2 FROM generate_series(1,7) n", [f.institution, k.id]);
    await db.query("UPDATE course_feedback_round SET opens_on=opens_on-8,closes_on=closes_on-8 WHERE id=$1", [k.round_id]);

    const teacher = await (await browser.newContext()).newPage();
    await signIn(teacher, "faculty");
    await teacher.goto(at("faculty"));
    await teacher.getByRole("link", { name: new RegExp(`^See the answers about ${name}`) }).click();
    await expect(teacher.getByText("Keep the worked examples")).toBeVisible();
    await teacher.getByRole("textbox", { name: "What I will change" }).fill("I will return marked work within a week.");
    await teacher.getByRole("button", { name: "Tell the class" }).click();
    await expect(teacher.getByText("Saved. Your class can read it now.")).toBeVisible();
    await fits(teacher, n => info.outputPath(n), "feedback-result");
    await first.goto(at("student"));
    await expect(first.getByRole("region", { name: "What your teachers will change" }).getByText("I will return marked work within a week.")).toBeVisible();
    // Not a page for the office.
    const office = await (await browser.newContext()).newPage();
    await signIn(office, "admin");
    expect((await office.goto(at("admin")))!.status()).toBe(404);
  } finally {
    const { rows } = await db.query<{ id: string; round_id: string }>("SELECT id,round_id FROM course_feedback_course WHERE offering_id=$1", [offering]), ids = rows.map(r => r.id), rounds = rows.map(r => r.round_id);
    for (const table of ["answer", "tally", "line", "teacher"]) await db.query(`DELETE FROM course_feedback_${table} WHERE course_id=ANY($1)`, [ids]);
    await db.query("DELETE FROM course_feedback_course WHERE id=ANY($1)", [ids]);
    await db.query("DELETE FROM notification WHERE entity_id=ANY($1)", [rounds]);
    await db.query("DELETE FROM course_feedback_round WHERE id=ANY($1)", [rounds]);
    await db.query("DELETE FROM roster WHERE offering_id=$1", [offering]); await db.query("DELETE FROM offering WHERE id=$1", [offering]); await db.query("DELETE FROM course WHERE id=$1", [course]);
    await db.query("DELETE FROM membership WHERE account_id=ANY($1)", [mates]); await db.query('DELETE FROM "user" WHERE id=ANY($1)', [mates]);
    await db.end();
  }
});
