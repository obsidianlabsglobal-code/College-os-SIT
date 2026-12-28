// covers: ID-004, SL-011, SA-010
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { heightOf } from "./support/size";

// Three plain questions answered first, the two new phone choices, and the private calendar address, at phone and laptop size.
async function signIn(page: Page, alias: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (path: string) => `${path}${path.includes("?") ? "&" : "?"}institution=${f.institution}&role=student`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

for (const [width, height] of [[390, 844], [1366, 768]]) {
  test(`a student asks three plain questions and gets the answer first at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await signIn(page, "student");
    for (const [words, name, source] of [["how much fee is due", "Your fees", "The college office's fee records"], ["who is my mentor", "Your mentor", "The college's mentor list"], ["is tomorrow a holiday", "Is it a holiday tomorrow?", "The college calendar"]]) {
      await page.goto(at(`/search?q=${encodeURIComponent(words)}`));
      const answer = page.getByRole("region", { name, exact: true });
      await expect(answer).toContainText(`From: ${source}`);
      await expect(answer.getByRole("link").first()).toHaveAttribute("href", new RegExp(`institution=${f.institution}`));
      await fits(page, width);
      await page.screenshot({ path: testInfo.outputPath(`question-${name.replace(/\W+/g, "-")}-${width}.png`), fullPage: true });
    }
    await page.goto(at("/academics"));
    const facts = page.getByRole("region", { name: "Also yours" });
    for (const label of ["Bus stop", "Money due", "Next deadline", "Latest mark", "Your last request"]) await expect(facts.getByText(label, { exact: true })).toBeVisible();
    for (const link of await facts.getByRole("link").all()) expect(await heightOf(link)).toBeGreaterThanOrEqual(44);
    await fits(page, width);
    await page.screenshot({ path: testInfo.outputPath(`academics-facts-${width}.png`), fullPage: true });
  });

  test(`a student chooses class and work alerts, and makes and stops a calendar address at ${width}px`, async ({ page, playwright, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height });
    await signIn(page, "student");
    await page.goto(at("/notifications"));
    const receive = page.getByRole("region", { name: "What you receive" });
    for (const name of ["Class changes", "Work due soon"]) await expect(receive.getByRole("group", { name }).getByLabel("On your phone")).toBeChecked();
    await receive.getByRole("group", { name: "Work due soon" }).getByLabel("On your phone").uncheck();
    await receive.getByRole("button", { name: "Save notification choices" }).click();
    await expect(receive.getByRole("status")).toHaveText("Notification choices saved.");
    await page.reload();
    await expect(receive.getByRole("group", { name: "Work due soon" }).getByLabel("On your phone")).not.toBeChecked();
    await receive.getByRole("group", { name: "Work due soon" }).getByLabel("On your phone").check();
    await receive.getByRole("button", { name: "Save notification choices" }).click();
    await expect(receive.getByRole("status")).toHaveText("Notification choices saved.");

    await page.goto(at("/settings"));
    const calendar = page.getByRole("region", { name: "Your classes in your phone's calendar" });
    await calendar.getByRole("button", { name: /^Make (my calendar|a new) address$/ }).click();
    const address = await calendar.getByLabel("Your calendar address (shown once)").inputValue();
    expect(address).toMatch(/\/calendar\/feed\/[A-Za-z0-9_-]{43}\.ics$/);
    await expect(calendar.getByRole("link", { name: "Add on iPhone" })).toHaveAttribute("href", /^webcal:/);
    for (const button of await calendar.getByRole("button").all()) expect(await heightOf(button)).toBeGreaterThanOrEqual(44);
    await fits(page, width);
    await page.screenshot({ path: testInfo.outputPath(`calendar-address-${width}.png`), fullPage: true });
    // A phone's calendar has no sign-in: the address alone opens the file, until it is stopped.
    const phone = await playwright.request.newContext({ baseURL });
    try {
      const path = new URL(address, baseURL).pathname, file = await phone.get(path);
      expect(file.status()).toBe(200);
      expect(file.headers()["content-type"]).toContain("text/calendar");
      expect(await file.text()).toContain("BEGIN:VCALENDAR");
      await calendar.getByRole("button", { name: "Stop this address" }).click();
      await expect(calendar.getByRole("status")).toContainText("Stopped. The address no longer works.");
      expect((await phone.get(path)).status()).toBe(404);
    } finally { await phone.dispose(); }
    await page.reload();
    await expect(calendar.getByLabel("Your calendar address (shown once)")).toHaveCount(0);
    await expect(calendar.getByRole("button", { name: "Make my calendar address" })).toBeVisible();
  });
}
