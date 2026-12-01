// covers: ID-004, ID-014, ID-015
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a student searches once across notices, college dates and opportunities", async ({ page }, testInfo) => {
  const tag = `zq${randomUUID().slice(0, 6)}`, notice = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query(`INSERT INTO notice (institution_id,id,author_id,author_role,title,body,published_at)
      SELECT $1,$2,id,'admin',$3,'Fictional circular: internal assessment timetable.',now() FROM "user" WHERE email=$4`, [f.institution, notice, `Circular ${tag}`, demoEmail("admin")]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.211.31" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.goto(`/search?institution=${f.institution}&role=student`);
    await page.getByLabel("Search for").fill(`circular ${tag}`);
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const hit = page.getByRole("article", { name: `Circular ${tag}` });
    await expect(hit).toContainText("Notice");
    const result = hit.getByRole("link", { name: `Circular ${tag}` });
    const href = (await result.getAttribute("href"))!;
    expect(href).toMatch(/\/notices\?.*#notice-/);
    await result.click();
    // This file also runs on the development server, which builds /notices on its first visit and has occasionally
    // stalled an in-page navigation; open the result's own address then (the production run must navigate by click).
    try { await expect(page).toHaveURL(/\/notices\?.*#notice-/, { timeout: 30000 }); }
    catch (error) {
      if (process.env.NEXUS_TRANSPORT_LOCAL_TEST !== "1") throw error;
      testInfo.annotations.push({ type: "navigation-fallback", description: "search result opened by address on the development server" });
      await page.goto(href);
      await expect(page).toHaveURL(/\/notices\?.*#notice-/);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

    // The header bar on any page: "/" focuses it; a typo still finds the circular; results are grouped by type.
    await page.goto(`/timetable?institution=${f.institution}&role=student`);
    const bar = page.getByRole("searchbox", { name: "Search College OS" });
    await expect(bar).toBeVisible();
    await expect(async () => { await page.keyboard.press("/"); await expect(bar).toBeFocused({ timeout: 500 }); }).toPass(); // after hydration
    await bar.fill(`circulr ${tag}`);
    await bar.press("Enter");
    await expect(page.getByRole("region", { name: "Notice" }).getByRole("link", { name: `Circular ${tag}` })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: testInfo.outputPath("search-390.png"), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(async () => { await page.keyboard.press("/"); await expect(page.getByRole("searchbox", { name: "Search College OS" })).toBeFocused({ timeout: 500 }); }).toPass();
    await page.getByRole("searchbox", { name: "Search College OS" }).fill("atendence");
    await page.getByRole("searchbox", { name: "Search College OS" }).press("Enter");
    await expect(page.getByRole("region", { name: "Go to" }).getByRole("link", { name: "My attendance" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
    await page.screenshot({ path: testInfo.outputPath("search-1366.png"), fullPage: true });
  } finally {
    await db.query("DELETE FROM notice WHERE institution_id=$1 AND id=$2", [f.institution, notice]);
    await db.end();
  }
});

// covers: ID-014
for (const width of [390, 1366]) test(`a transport search opens the exact published route and stop at ${width}px`, async ({ page }, testInfo) => {
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const tag = randomUUID().slice(0, 6).toUpperCase(), code = `S${tag}`, stopLabel = `Fictional Riverside ${tag}`, routeLabel = `Fictional Circular ${tag}`;
  const gate = await grantFakeTransportOffice(owner);
  try {
    const office = { institution: f.institution, role: "transport" as const, account: gate.account };
    const route = await changeTransportCatalog(office, { operation: "create-route", code, title: routeLabel, direction: "inbound" });
    await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0,
      stops: [{ label: stopLabel, lat: 12.25, lon: 76.6, offset: 0 }, { label: "Fictional Main Gate", lat: 12.26, lon: 76.61, offset: 10 }] });
    const { rows: [first] } = await owner.query<{ stop_id: string }>("SELECT stop_id FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 AND label=$3", [f.institution, route, stopLabel]);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.goto(`/search?institution=${f.institution}&role=student&q=${encodeURIComponent(routeLabel)}`, { waitUntil: "networkidle" });
    const match = page.getByRole("region", { name: "Bus route", exact: true }).getByRole("link", { name: routeLabel, exact: true });
    await expect(match).toHaveAttribute("href", new RegExp(`#route-${route}$`));
    await match.click();
    await expect(page).toHaveURL(new RegExp(`#route-${route}$`));
    await expect(page.locator(":target").getByRole("heading", { name: routeLabel, exact: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`transport-route-search-${width}.png`), fullPage: true });
    await page.goto(`/search?institution=${f.institution}&role=student&q=${encodeURIComponent(stopLabel)}`, { waitUntil: "networkidle" });
    const stop = page.getByRole("region", { name: "Bus stop", exact: true }).getByRole("link", { name: stopLabel, exact: true });
    await expect(stop).toHaveAttribute("href", new RegExp(`#stop-${route}-${first.stop_id}$`));
    await stop.click();
    await expect(page).toHaveURL(new RegExp(`#stop-${route}-${first.stop_id}$`));
    const destination = page.locator(":target");
    await expect(destination).toContainText(stopLabel);
    await expect(destination).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(`transport-search-${width}.png`), fullPage: true });
  } finally {
    try { await clearTransportFixture(owner, [code], [], gate); } finally { await owner.end(); }
  }
});

// covers: ID-014
for (const width of [390, 1366]) test(`a transport search opens the exact published route and stop anchors at ${width}px`, async ({ page }, testInfo) => {
  test.skip(process.env.NEXUS_TRANSPORT_LOCAL_TEST !== "1", "Explicit fictional transport browser fixture.");
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const tag = randomUUID().slice(0, 6).toUpperCase(), code = `R${tag}`, title = `Fictional Lakeside ${tag}`, stopLabel = `Fictional Hillview ${tag}`;
  const gate = await grantFakeTransportOffice(owner);
  try {
    const office = { institution: f.institution, role: "transport" as const, account: gate.account };
    const route = await changeTransportCatalog(office, { operation: "create-route", code, title, direction: "inbound" });
    await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0,
      stops: [{ label: stopLabel, lat: 12.27, lon: 76.62, offset: 0 }, { label: "Fictional North Gate", lat: 12.28, lon: 76.63, offset: 12 }] });
    const { rows: [first] } = await owner.query<{ stop_id: string }>("SELECT stop_id FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 AND label=$3", [f.institution, route, stopLabel]);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    for (const [kind, name, anchor] of [["Bus route", title, `route-${route}`], ["Bus stop", stopLabel, `stop-${route}-${first.stop_id}`]] as const) {
      await page.goto(`/search?institution=${f.institution}&role=student&q=${encodeURIComponent(name)}`, { waitUntil: "networkidle" });
      const hit = page.getByRole("region", { name: kind, exact: true }).getByRole("link", { name, exact: true });
      await expect(hit).toHaveAttribute("href", new RegExp(`/transport\\?.*#${anchor}$`));
      await hit.click();
      await expect(page).toHaveURL(new RegExp(`/transport\\?.*#${anchor}$`));
      const destination = page.locator(":target");
      await expect(destination).toHaveAttribute("id", anchor);
      await expect(destination).toContainText(name);
      await expect(destination).toBeVisible();
      await expect(destination).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: testInfo.outputPath(`transport-search-${kind === "Bus route" ? "route" : "stop"}-${width}.png`), fullPage: true });
    }
  } finally {
    try { await clearTransportFixture(owner, [code], [], gate); } finally { await owner.end(); }
  }
});
