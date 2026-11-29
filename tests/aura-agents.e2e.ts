// Screen check for every AURA catalog agent (AGST, AGFT, AGHD). Add a covers line once a recorded Chromium run of this file passes.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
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

// The agent list comes from the rendered catalog page, not from lib/aura/catalog: Playwright loads test files with plain Node,
// and the catalog's domain services import next/headers, which only resolves inside the Next.js build.
for (const role of ["student", "faculty", "hod"] as const) {
  test(`${role} can open and run each AURA agent at phone and laptop sizes`, async ({ browser, baseURL }) => {
    test.setTimeout(240_000);
    const [a, b, c] = randomBytes(3);
    const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, viewport: { width: 1366, height: 768 } });
    const query = `institution=${fixtures.institution}&role=${role}`;
    try {
      await signIn(page, role);
      await page.goto(`/aura/agents?${query}`);
      await expect(page.getByRole("heading", { name: "AURA agents" })).toBeVisible();
      const agents = await page.locator(".agent-list a[href^='/aura/agents/']").evaluateAll(links =>
        links.map(link => ({ label: (link.textContent ?? "").trim(), key: new URL((link as HTMLAnchorElement).href).pathname.split("/").pop()! })));
      test.skip(!agents.length, `No catalog agents for ${role}`);
      await noOverflow(page, 390);
      await page.screenshot({ path: `${evidence}/${role}-agents-390.png`, fullPage: true });
      await noOverflow(page, 1366);
      await page.screenshot({ path: `${evidence}/${role}-agents-1366.png`, fullPage: true });
      for (const agent of agents) {
        await page.setViewportSize({ width: 1366, height: 768 });
        await page.goto(`/aura/agents/${agent.key}?${query}`);
        await expect(page.getByRole("heading", { level: 1, name: agent.label })).toBeVisible();
        const form = page.locator("form").filter({ has: page.getByRole("button", { name: /^(Prepare|Check now)$/ }) }).first();
        for (const control of await form.locator("[required]").all()) {
          const tag = await control.evaluate(node => node.tagName.toLowerCase()), type = await control.getAttribute("type");
          if (tag === "select") {
            const values = await control.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
            if (values.length) await control.selectOption(values[0]);
          } else if (type === "date") await control.fill(new Date().toISOString().slice(0, 10));
          else if (type === "datetime-local") await control.fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 16));
          else if (type === "number") await control.fill("1");
          else await control.fill("Fictional test topic");
        }
<<<<<<< HEAD
        const run = page.getByRole("button", { name: agent.commit ? "Prepare" : "Check now" });
        if (await page.getByRole("note").filter({ hasText: "Nothing to choose yet" }).count()) {
          // A required choice has no options in the fictional seed; the page says so and keeps the button off.
          await expect(run).toBeDisabled();
          await noOverflow(page, 390);
          continue;
        }
        await run.click();
        await expect(page.getByRole("heading", { name: "Result", exact: true }).or(page.getByRole("alert")), `${agent.id} answers`).toBeVisible();
        expect(await page.getByRole("alert").allTextContents(), `${agent.id} shows no error`).toEqual([]);
        await expect(page.getByText(agent.mode === "model" ? /No AI model used|AI model call/ : "No AI model used")).toBeVisible();
=======
        // An agent whose required choice has nothing to offer this person (for example no team they coach) cannot be submitted;
        // record it and still check the page layout.
        if (!(await form.evaluate(node => (node as HTMLFormElement).checkValidity()))) {
          test.info().annotations.push({ type: "needs data", description: agent.key });
          await noOverflow(page, 390);
          await noOverflow(page, 1366);
          continue;
        }
        await form.getByRole("button", { name: /^(Prepare|Check now)$/ }).click();
        // Generic input either runs the agent or is refused with a plain-language reason (for example a field pair to choose
        // between); both show the page works. The full prepare, confirm and save path is checked in the next test.
        const result = page.getByRole("heading", { name: "Result", exact: true }), refusal = page.getByRole("alert").filter({ hasText: /\w/ });
        await expect(result.or(refusal).first(), `${agent.key} responds`).toBeVisible();
        if (await result.isVisible()) await expect(page.getByText(/No AI model used|AI model call/).first()).toBeVisible();
        else expect(await refusal.first().textContent(), `${agent.key} refusal`).not.toMatch(/Unrecognized|\$ACTION|undefined|could not finish/);
>>>>>>> cc/int-aura
        await noOverflow(page, 390);
        await page.screenshot({ path: `${evidence}/${agent.key}-390.png`, fullPage: true });
        await noOverflow(page, 1366);
        await page.screenshot({ path: `${evidence}/${agent.key}-1366.png`, fullPage: true });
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
<<<<<<< HEAD
    await expect(page.getByText("Waiting for your confirmation").or(page.getByRole("alert"))).toBeVisible();
    expect(await page.getByRole("alert").allTextContents()).toEqual([]);
    const draft = page.getByLabel("Request");
=======
    await expect(page.getByText("Waiting for your confirmation", { exact: true })).toBeVisible();
    const draft = page.getByRole("textbox", { name: "Request", exact: true });
>>>>>>> cc/int-aura
    await expect(draft).toHaveValue(`Academic records: ${marker}`);
    await draft.fill(`Academic records: ${marker}, sealed`);
    await page.getByRole("button", { name: "Confirm and save" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await page.reload();
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
    await page.getByRole("link", { name: "Open what was saved" }).click();
    await expect(page.getByText(`${marker}, sealed`)).toBeVisible();
    await noOverflow(page, 390);
  } finally {
    await page.close();
  }
});
