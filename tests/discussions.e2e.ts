// covers: SL-017
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";
import { heightOf } from "./support/size";

// A student posts in a course discussion and a teacher on the course hides it, on a phone and a laptop.

const marker = `Phasor question ${randomUUID().slice(0, 8)}`;
const url = (role: string) => `/courses/${fixtures.offering}/discussion?institution=${fixtures.institution}&role=${role}`;

test.afterAll(async () => {
  await import("../scripts/environment");
  const { Pool } = await import("pg");
  const db = process.env.MIGRATION_DATABASE_URL;
  if (!db || !["localhost", "127.0.0.1"].includes(new URL(db).hostname)) throw Error("Use a local test database.");
  const owner = new Pool({ connectionString: db });
  try {
    const { rows } = await owner.query<{ id: string }>("SELECT id FROM course_discussion WHERE institution_id=$1 AND title LIKE $2", [fixtures.institution, `${marker}%`]);
    const ids = rows.map(row => row.id);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [fixtures.institution, ids]);
    await owner.query("DELETE FROM course_discussion WHERE institution_id=$1 AND id=ANY($2::uuid[])", [fixtures.institution, ids]);
  } finally {
    await owner.end();
  }
});

async function signIn(page: Page, persona: string) {
  // Its own test address, as the other browser tests do, so these sign-ins do not share the per-address sign-in limit.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(persona));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

for (const [width, height] of [[390, 844], [1366, 768]] as const) {
  test(`a student posts and a teacher moderates the course discussion at ${width}px`, async ({ browser }, info) => {
    const title = `${marker} ${width}`;
    const student = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signIn(student, "student");
    await student.goto(`/courses/${fixtures.offering}?institution=${fixtures.institution}&role=student`);
    await student.getByRole("link", { name: "Course discussion" }).click();
    await expect(student.getByRole("heading", { name: "Course discussion" })).toBeVisible();
    await student.getByLabel("Title").fill(title);
    await student.getByLabel("Message").fill("Is the current leading or lagging in part (b)?");
    const post = student.getByRole("button", { name: "Post thread" });
    expect(await heightOf(post)).toBeGreaterThanOrEqual(44);
    await post.focus();
    await student.keyboard.press("Enter");
    await expect(student.getByText("Thread posted to the course.")).toBeVisible();
    const thread = student.getByRole("article", { name: title });
    await expect(thread.getByText("Is the current leading or lagging in part (b)?")).toBeVisible();
    expect(await student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await student.screenshot({ path: info.outputPath(`discussion-student-${width}.png`), fullPage: true });

    const teacher = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signIn(teacher, "faculty");
    await teacher.goto(url("faculty"));
    const moderated = teacher.getByRole("article", { name: title });
    await moderated.getByText("Hide this post").first().click();
    await moderated.getByLabel("Reason (students do not see it)").first().fill("Ask this in the lab session instead.");
    await moderated.getByRole("button", { name: "Hide from students" }).first().click();
    await expect(moderated.getByText("Reason: Ask this in the lab session instead.")).toBeVisible();
    expect(await teacher.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await teacher.screenshot({ path: info.outputPath(`discussion-teacher-${width}.png`), fullPage: true });

    await student.reload();
    await expect(student.getByRole("article", { name: title })).toHaveCount(0);
    await expect(student.getByText("Removed by the course teacher").first()).toBeVisible();
    await expect(student.getByText("Ask this in the lab session instead.")).toHaveCount(0);
  });
}
