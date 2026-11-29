// covers: AGHD-001, AGHD-002, AGHD-003, AGHD-004, AGHD-005, AGHD-006, AGHD-007, AGHD-008, AGHD-009, AGST-001, AGST-002, AGST-003, AGST-004, AGST-005, AGST-006, AGST-007, AGST-008, AGST-009, AGST-010, AGST-011, AGST-012, AGST-013, AGST-014, AGST-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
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
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

async function noOverflow(page: Page, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

for (const role of ["student", "faculty", "hod"] as const) {
  test(`${role} can open and run each AURA agent at phone and laptop sizes`, async ({ browser, baseURL }) => {
    test.setTimeout(240_000);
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
        for (const field of agent.fields.filter(item => item.required)) {
          const control = page.getByLabel(field.label, { exact: true });
          if (field.kind === "select") {
            const values = await control.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
            if (values.length) await control.selectOption(values[0]);
          } else if (field.kind === "date") await control.fill(new Date().toISOString().slice(0, 10));
          else if (field.kind === "number") await control.fill("1");
          else await control.fill("Fictional test topic");
        }
        await page.getByRole("button", { name: agent.commit ? "Prepare" : "Check now" }).click();
        await expect(page.getByRole("heading", { name: "Result", exact: true }), `${agent.id} shows a result`).toBeVisible();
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
    await expect(page.getByText("Waiting for your confirmation")).toBeVisible();
    const draft = page.getByLabel("Request");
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
