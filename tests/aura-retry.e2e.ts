// covers: AI-020
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

// A faculty officer sees closed AURA previews flagged and prepares one again from the keyboard, on a phone and a laptop.

const title = `Retry evening ${randomUUID().slice(0, 8)}`;

async function scopeFor(role: "faculty" | "admin") {
  const { db } = await import("../lib/db");
  const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(role)]);
  return { role, account: row.id, institution: fixtures.institution };
}

async function cancelledPreview(name: string) {
  await import("../scripts/environment");
  const { changeClub } = await import("../lib/clubverse");
  const { prepareEventPlan, decideEventPlan } = await import("../lib/aura/tasks");
  const [faculty, admin] = await Promise.all([scopeFor("faculty"), scopeFor("admin")]);
  const club = await changeClub(faculty, { operation: "draft", name: `Retry club ${randomUUID()}`, purpose: "Plan campus activities.",
    rules: "Attend orientation.", joining: "open", category: "technical", audience: "campus" });
  await changeClub(faculty, { operation: "proposal", id: club, revision: 0, next: "submitted" });
  await changeClub(admin, { operation: "proposal", id: club, revision: 1, next: "under_review" });
  await changeClub(admin, { operation: "proposal", id: club, revision: 2, next: "approved" });
  const at = (offset: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
    .format(new Date(Date.now() + offset)).replace(" ", "T");
  const task = await prepareEventPlan(faculty, { club, title: name, location: "EEE lab", requirements: "Bring a breadboard.",
    starts: at(86400000), ends: at(90000000), audience: "eligible", capacity: 30 });
  await decideEventPlan(faculty, task, "cancelled");
}

test.afterAll(async () => {
  const { db } = await import("../lib/db");
  await db.end();
});

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("faculty"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

for (const [width, height] of [[390, 844], [1366, 768]] as const) {
  test(`a cancelled AURA preview is flagged and prepared again at ${width}px`, async ({ page }, info) => {
    const name = `${title} ${width}`;
    await cancelledPreview(name);
    await page.setViewportSize({ width, height });
    await signIn(page);
    await page.goto(`/aura?institution=${fixtures.institution}&role=faculty`);
    await expect(page.getByRole("status", { name: "Needs your attention" })).toContainText(/expired or cancelled preview/);
    const card = page.locator("article", { has: page.getByRole("heading", { name, exact: true }) });
    await expect(card.getByText("Cancelled")).toBeVisible();
    const retry = card.getByRole("button", { name: "Prepare again" });
    expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Preview saved for your confirmation.")).toBeVisible();
    await expect(card.getByText("Prepared again as a new preview.")).toBeVisible();
    await expect(page.locator("article", { has: page.getByRole("heading", { name, exact: true }) })
      .filter({ hasText: "Awaiting your confirmation" })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`aura-retry-${width}.png`), fullPage: true });
  });
}
