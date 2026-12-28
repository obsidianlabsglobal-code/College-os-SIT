// Screen check for every AURA catalog agent (AGST, AGFT, AGHD). Add a covers line once a recorded Chromium run of this file passes.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { catalogFor } from "../lib/aura/catalog/runtime";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

// Every catalog agent a role can use opens, runs with its default inputs and shows a cited result at phone and laptop
// sizes without sideways scrolling. A confirmed write is exercised end to end on the student services agent.
const evidence = "docs/evidence/aura-catalog-2026-11-29";
mkdirSync(evidence, { recursive: true });

async function signIn(page: Page, alias: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

async function noOverflow(page: Page, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

// The seed has no room that can be booked, and the room agent answers only when there is one: this file brings its own.
const room = randomUUID();
async function records(sql: string, values: unknown[]) {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try { await db.query(sql, values); } finally { await db.end(); }
}
test.beforeAll(() => records("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',60)", [fixtures.institution, room, `Agent lab ${room.slice(0, 6)}`]));
test.afterAll(() => records("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [fixtures.institution, room]));

for (const role of ["student", "faculty", "hod"] as const) {
  test(`${role} can open and run each AURA agent at phone and laptop sizes`, async ({ browser, baseURL }) => {
    test.setTimeout(600_000);
    const agents = catalogFor(role);
    test.skip(!agents.length, `No catalog agents for ${role}`);
    const [a, b, c] = randomBytes(3);
    const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, viewport: { width: 1366, height: 768 } });
    const query = `institution=${fixtures.institution}&role=${role}`;
    try {
      await signIn(page, role);
      await page.goto(`/aura/agents?${query}`);
      await expect(page.getByRole("heading", { name: "AURA agents" })).toBeVisible();
      for (const agent of agents) await expect(page.getByRole("link", { name: agent.label, exact: true })).toBeVisible();
      await noOverflow(page, 390);
      await page.screenshot({ path: `${evidence}/${role}-agents-390.png`, fullPage: true });
      await noOverflow(page, 1366);
      await page.screenshot({ path: `${evidence}/${role}-agents-1366.png`, fullPage: true });
      for (const agent of agents) {
        await page.setViewportSize({ width: 1366, height: 768 });
        await page.goto(`/aura/agents/${agent.key}?${query}`);
        await expect(page.getByRole("heading", { level: 1, name: agent.label })).toBeVisible();
        for (const field of agent.fields.filter(item => item.required || item.example !== undefined)) {
          // Labels can carry help text, so the control is found by its field name.
          const control = page.locator(`form [name="${field.name}"]`);
          if (field.example !== undefined && field.kind === "select") await control.selectOption(field.example);
          else if (field.kind === "select") {
            const values = await control.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
            if (values.length) await control.selectOption(values[0]);
          } else if (field.example !== undefined) await control.fill(field.example);
          // A date two weeks ahead suits planning fields that refuse past or same-day dates.
          else if (field.kind === "date") await control.fill(new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10));
          else if (field.kind === "datetime") await control.fill(`${new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)}T10:00`);
          else if (field.kind === "number") await control.fill("1");
          else await control.fill("Fictional test topic");
        }
        const run = page.getByRole("button", { name: agent.commit ? "Prepare" : "Check now" });
        if (await page.getByRole("note").filter({ hasText: "Nothing to choose yet" }).count()) {
          // A required choice has no options in the fictional seed; the page says so and keeps the button off.
          await expect(run).toBeDisabled();
          await noOverflow(page, 390);
          continue;
        }
        await run.click();
        // Form errors render as p.error; Next's route announcer also has role "alert", so match the form's own error.
        const failed = page.locator("form p.error");
        await expect(page.getByRole("heading", { name: "Result", exact: true }).or(failed), `${agent.id} answers`).toBeVisible();
        expect(await failed.allTextContents(), `${agent.id} shows no error`).toEqual([]);
        await expect(page.getByText(agent.mode === "model" ? /No AI model used|AI model call/ : "No AI model used")).toBeVisible();
        await noOverflow(page, 390);
        await page.screenshot({ path: `${evidence}/${agent.id}-390.png`, fullPage: true });
        await noOverflow(page, 1366);
        await page.screenshot({ path: `${evidence}/${agent.id}-1366.png`, fullPage: true });
      }
    } finally {
      await page.close();
    }
  });
}

test("a student confirms a prepared service request and can open it", async ({ browser, baseURL }) => {
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, viewport: { width: 390, height: 844 } });
  const marker = `Fictional transcript copy ${randomBytes(3).toString("hex")}`;
  try {
    await signIn(page, "student");
    await page.goto(`/aura/agents/student-services?institution=${fixtures.institution}&role=student`);
    await page.getByLabel("What is it about").selectOption("records");
    await page.getByLabel("Describe what you need").fill(marker);
    await page.getByRole("button", { name: "Prepare" }).click();
    const failed = page.locator("form p.error");
    await expect(page.getByText("Waiting for your confirmation", { exact: true }).or(failed)).toBeVisible();
    expect(await failed.allTextContents()).toEqual([]);
    const draft = page.getByRole("textbox", { name: "Request", exact: true });
    await expect(draft).toHaveValue(`Academic records: ${marker}`);
    await draft.fill(`Academic records: ${marker}, sealed`);
    await page.getByRole("button", { name: "Confirm and save" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Request sent to the office.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
    await page.getByRole("link", { name: "Open what was saved" }).click();
    await expect(page.getByText(`${marker}, sealed`)).toBeVisible();
    await noOverflow(page, 390);
  } finally {
    await page.close();
  }
});
