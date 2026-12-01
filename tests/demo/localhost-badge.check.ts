// One-off check (check/demo-dec2-fixes only): sign-in works at http://localhost:3000 while BETTER_AUTH_URL is
// http://127.0.0.1:3000, and no Next.js dev badge is on screen at either address. Fictional demo data only.
import "../../scripts/environment";
import { expect, test } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../../scripts/fixtures";

for (const origin of ["http://localhost:3000", "http://127.0.0.1:3000"]) {
  test(`sign in at ${origin}, no dev badge`, async ({ browser }, info) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    await page.goto(`${origin}/login`);
    await page.getByLabel("Email").fill(demoEmail("principal"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(url => !url.pathname.startsWith("/login"), { timeout: 30000 });
    await page.goto(`${origin}/?institution=${f.institution}&role=principal`);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.waitForTimeout(3000);
    // With devIndicators: false Next keeps the elements in its shadow root but sets display: none; count what is visible.
    const all = page.locator("[data-nextjs-dev-tools-button], [data-next-badge], [data-next-badge-root]");
    let visible = 0;
    for (let index = 0; index < await all.count(); index++) if (await all.nth(index).isVisible()) visible++;
    console.log(`[check] ${origin}: signed in, dev badge elements ${await all.count()}, visible ${visible}`);
    expect(visible).toBe(0);
    await page.screenshot({ path: info.outputPath("principal-today.png"), caret: "initial" });
    await context.close();
  });
}
