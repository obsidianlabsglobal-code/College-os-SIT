import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";
import { toStep } from "./support/size";

// Batch L: teacher creates from the course page, student finds the work in To-do, submits, and sees confirmations.
test.beforeEach(async ({ page }) => {
  const bytes = Buffer.from(randomUUID().replaceAll("-", ""), "hex");
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + bytes[0] % 2}.${bytes[1]}.${bytes[2]}` });
});

async function signIn(page: Page, persona: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(persona));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}
async function signOut(page: Page) {
  await page.context().clearCookies();
}
const workspace = (role: string) => `institution=${fixtures.institution}&role=${role}`;
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
const target44 = async (page: Page, selector: string) => {
  for (const box of await page.locator(selector).evaluateAll(nodes => nodes.filter(n => (n as HTMLElement).offsetParent).map(n => n.getBoundingClientRect().height)))
    expect(toStep(box)).toBeGreaterThanOrEqual(44);
};

for (const [width, height] of [[390, 844], [1366, 768]] as const) {
  test(`course to-do flow at ${width}px`, async ({ page }) => {
    const title = `Polish ${width} ${randomUUID().slice(0, 8)}`;
    await page.setViewportSize({ width, height });
    await signIn(page, "faculty");
    await page.goto(`/courses/${fixtures.offering}?${workspace("faculty")}`);
    const sections = page.getByRole("navigation", { name: "Course sections" });
    await expect(sections.getByRole("link", { name: /Classwork/ })).toBeVisible();
    await target44(page, 'nav[aria-label="Course sections"] a');
    await noOverflow(page);
    await page.getByText("New assignment", { exact: true }).click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill(title);
    await page.getByLabel("Instructions").fill("Measure and explain.");
    const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
      .format(new Date(Date.now() + 3 * 86_400_000)).replace(" ", "T");
    await page.getByLabel(/Deadline/).fill(deadline);
    await page.getByLabel("Maximum marks").fill("10");
    await page.getByRole("button", { name: "Create draft" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Draft saved." })).toBeVisible();
    await page.getByRole("button", { name: "Publish assignment" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Assignment published." })).toBeVisible();
    // Teachers opening To-do land on their own to-do, the evaluation queue.
    await page.goto(`/assignments?${workspace("faculty")}`);
    await expect(page.getByRole("heading", { name: "Check work" })).toBeVisible();
    await signOut(page);

    await signIn(page, "student");
    await page.goto(`/overview?${workspace("student")}&all=1`);
    await page.getByRole("region", { name: "My assignments" }).getByRole("link", { name: /Open To-do/ }).click();
    await expect(page.getByRole("heading", { name: "To-do", level: 1 })).toBeVisible();
    await noOverflow(page);
    await target44(page, 'nav[aria-label="To-do summary"] a');
    const week = page.getByRole("region", { name: /Due this week/ });
    await expect(week.getByRole("link", { name: title, exact: true }).locator("visible=true")).toHaveCount(1);
    await expect(week.getByText("Due in 3 days").locator("visible=true").first()).toBeVisible();
    if (width >= 1366) await expect(week.getByRole("table")).toBeVisible();
    else await expect(week.getByRole("table")).toBeHidden();
    // Keyboard: the summary jumps to its group with visible focus.
    const jump = page.getByRole("navigation", { name: "To-do summary" }).getByRole("link", { name: /Due this week/ });
    // Reach it from the keyboard so :focus-visible applies (a scripted focus after mouse clicks does not show the ring).
    await jump.focus(); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
    await expect(jump).toBeFocused();
    expect(await jump.evaluate(node => getComputedStyle(node).outlineStyle)).not.toBe("none");
    await week.getByRole("link", { name: title, exact: true }).locator("visible=true").click();
    await expect(page.getByText("To do", { exact: true })).toBeVisible();
    await page.getByLabel("Response").fill("Readings attached in the response.");
    await page.getByRole("button", { name: "Submit assignment" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Work submitted." })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Submitted" })).toBeVisible();
    await noOverflow(page);
    // Back navigation goes to the course, where the work now shows as submitted.
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link").click();
    await expect(page.getByRole("heading", { name: "Course assignments" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: title }).getByText("Submitted", { exact: true })).toBeVisible();
    await page.goto(`/assignments?${workspace("student")}`);
    await page.locator("#todo-done summary").click();
    await expect(page.getByRole("region", { name: /Done/ }).getByRole("link", { name: title, exact: true }).locator("visible=true")).toHaveCount(1);
    if (process.env.NEXUS_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.NEXUS_EVIDENCE_DIR}/course-flow-todo-${width}.png`, fullPage: true });
  });
}

test("To-do is closed to roles without coursework and to other colleges' links", async ({ page }) => {
  await signIn(page, "admin");
  expect((await page.goto(`/assignments?${workspace("admin")}`))?.status()).toBe(404);
  await signOut(page);
  await signIn(page, "tenant");
  await page.goto(`/assignments?institution=${fixtures.otherInstitution}&role=student`);
  await expect(page.getByRole("link", { name: /^Polish / })).toHaveCount(0);
});
