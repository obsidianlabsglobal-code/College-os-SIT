// covers: ID-015
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// People must never read internal codes: registry IDs (PL-007), raw keys (trip_started, SERVICE_REQUEST), migration names
// or debug values. Walks the pages each role can reach from its home. Text inside <code>, <kbd> and <pre> is exempt
// (for example the CSV column names a roster file needs). Record titles are data, so random test titles are not checked here.
const checks: [string, RegExp][] = [
  ["registry ID", /\b(?:PL|CR|FC|SL|ID|DH|LE|AD|SP|OP|SA|TR|CL|TO|INV|AI|AG[A-Z]{2})-\d{3}\b/],
  ["raw key", /\b[a-z]+(?:_[a-z0-9]+)+\b/],
  ["constant", /\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/],
  ["migration", /\b0\d\d_[a-z]/],
  ["debug value", /\b(?:undefined|NaN|null)\b|\[object Object\]/],
];
const people: [string, string][] = [["student", "student"], ["faculty", "faculty"], ["hod", "hod"], ["admin", "admin"], ["principal", "principal"]];

for (const [person, role] of people) test(`${person} pages show plain language, not internal codes`, async ({ page }) => {
  test.setTimeout(240000);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  const query = `institution=${f.institution}&role=${role}`;
  const queue = [`/?${query}`], seen = new Set<string>(), shapes = new Map<string, number>(), found: string[] = [];
  while (queue.length && seen.size < 60) {
    const path = queue.shift()!.split("#")[0];
    if (seen.has(path)) continue;
    seen.add(path);
    // Visit at most two pages of the same shape (for example two assignments), to keep the walk short.
    const shape = path.split("?")[0].replace(/[0-9a-f-]{36}/g, ":id");
    shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
    if (shapes.get(shape)! > 2) continue;
    for (const width of shapes.get(shape) === 1 ? [390, 1366] : [1366]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      const response = await page.goto(path);
      if (!response || response.status() !== 200 || !(response.headers()["content-type"] ?? "").includes("text/html")) break;
      const text = await page.evaluate(() => {
        const copy = document.body.cloneNode(true) as HTMLElement;
        copy.querySelectorAll("code, kbd, pre, script, style, template, [hidden]").forEach(node => node.remove());
        return copy.innerText;
      });
      for (const [label, pattern] of checks) {
        const match = text.match(pattern);
        if (match) found.push(`${shape} at ${width}px: ${label} "${match[0]}" in "…${text.slice(Math.max(0, match.index! - 40), match.index! + 40).replace(/\s+/g, " ")}…"`);
      }
    }
    for (const href of await page.$$eval("a[href]:not([download])", links => links.map(link => link.getAttribute("href") ?? "")))
      if (href.startsWith("/") && !/^\/notices\/files\//.test(href) && !/^\/(api|login|files|resources|records\/export|driver)/.test(href) && !href.includes("download")
        && !/\.(ics|csv|pdf)(\?|$)|\/export(\?|\/|$)/.test(href)) queue.push(href);
  }
  expect([...new Set(found)]).toEqual([]);
});
