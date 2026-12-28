// The script rule (proxy.ts) in a real browser: the app's own scripts run, a script put into the page does not, and the service
// worker still registers. Written on a computer without a browser: runs in CI.
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) test(`only the app's own scripts run at ${viewport.width} px`, async ({ page }) => {
  await page.setViewportSize(viewport);
  const blocked: string[] = [];
  page.on("console", message => { if (/Content Security Policy/i.test(message.text())) blocked.push(message.text()); });
  const [a, b, c] = randomBytes(3);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("student"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  for (const path of ["/", "/transport", "/timetable", "/settings", "/driver"]) {
    const response = await page.goto(`${path}?institution=${f.institution}&role=student`);
    const number = /'nonce-([^']+)'/.exec(response?.headers()["content-security-policy"] ?? "")?.[1];
    expect(number, `${path} has a one-time number`).toBeTruthy();
    const html = await response!.text();
    const without = [...html.matchAll(/<script\b[^>]*>/g)].map(match => match[0]).filter(tag => !tag.includes(`nonce="${number}"`));
    expect(without, `${path} has no script without the number`).toEqual([]);
    await page.waitForLoadState("networkidle");
  }
  expect(blocked, "nothing of the app was blocked").toEqual([]);
  await page.goto("/login");
  expect(await page.evaluate(() => navigator.serviceWorker.register("/sw.js").then(() => true))).toBe(true);
  const ran = await page.evaluate(() => {
    document.body.insertAdjacentHTML("beforeend", "<img src=\"x:\" onerror=\"window.stranger=1\">");
    const script = document.createElement("div");
    script.innerHTML = "<a href=\"javascript:window.stranger=1\">x</a>";
    document.body.append(script);
    (script.firstChild as HTMLAnchorElement).click();
    return new Promise(resolve => setTimeout(() => resolve((window as { stranger?: number }).stranger ?? 0), 500));
  });
  expect(ran, "a script that was put into the page did not run").toBe(0);
});
