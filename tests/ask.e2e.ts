// covers: ID-004, ID-014
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { classroom } from "./aura-attendance-support";
import { heightOf } from "./support/size";

// The ask box: on the Search page at phone and laptop size, and from any page (app/search/ask-anywhere.tsx).
async function signIn(page: Page, alias: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const box = (page: Page) => page.getByRole("textbox", { name: "Ask or search in your own words" });
/** A stand-in for the browser's speech recognition: it "hears" one sentence, or refuses the microphone. */
const speech = (page: Page, heard: string | null) => page.addInitScript(words => {
  class Fake { lang = ""; onresult: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null; onend: (() => void) | null = null;
    start() { setTimeout(() => { if (words) this.onresult?.({ results: [[{ transcript: words }]] }); else this.onerror?.({ error: "not-allowed" }); this.onend?.(); }, 300); } stop() {} abort() {} }
  Object.assign(window, { SpeechRecognition: Fake, webkitSpeechRecognition: Fake });
}, heard);
const noSpeech = (page: Page) => page.addInitScript(() => { for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { value: undefined, configurable: true }); });

for (const [width, height] of [[390, 844], [1366, 768]]) {
  test(`a teacher asks for leave in their own words and gets the form filled in, unsent, at ${width}px`, async ({ page }, testInfo) => {
    await noSpeech(page);
    await page.setViewportSize({ width, height });
    await signIn(page, "faculty");
    await page.goto(`/search?institution=${f.institution}&role=faculty`);
    await expect(page.getByRole("main").getByRole("button", { name: "Speak instead of typing" })).toHaveCount(0);
    const main = page.getByRole("main"), field = box(page).last();
    await field.fill("apply casual leave friday");
    await main.getByRole("button", { name: "Find", exact: true }).click();
    const choice = main.getByRole("region", { name: "Do" }).getByRole("link", { name: /^Ask for leave/ });
    await expect(choice).toContainText("Casual leave");
    expect(await heightOf(choice)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath(`ask-${width}.png`), fullPage: true });
    const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    try {
      const count = async () => (await db.query("SELECT count(*)::int AS n FROM staff_leave WHERE institution_id=$1", [f.institution])).rows[0].n;
      const before = await count();
      await choice.click();
      await expect(page).toHaveURL(/\/leave\?/);
      await expect(page.getByText("Started from what you asked. Nothing is sent yet.")).toBeVisible();
      await expect(page.getByLabel("First day", { exact: true })).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      await expect(page.getByLabel("Reason", { exact: true })).toHaveValue("");
      await page.screenshot({ path: testInfo.outputPath(`ask-leave-${width}.png`), fullPage: true });
      expect(await count()).toBe(before);
    } finally { await db.end(); }
  });

  test(`words that fit nothing well are asked back, and an own-record question is answered, at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await signIn(page, "student");
    await page.goto(`/search?institution=${f.institution}&role=student&q=${encodeURIComponent("cancel my leave")}`);
    await expect(page.getByText("I'm not sure what you want. Did you mean one of these?")).toBeVisible();
    await page.goto(`/search?institution=${f.institution}&role=student&q=${encodeURIComponent("library book due")}`);
    await expect(page.getByRole("region", { name: "Your library books" })).toContainText("From: The library's loan records");
    // Two questions in one line: an answer under each of the two headings.
    await page.goto(`/search?institution=${f.institution}&role=student&q=${encodeURIComponent("library book due and next holiday")}`);
    await expect(page.getByRole("region", { name: "Your library books" })).toBeVisible(); await expect(page.getByRole("region", { name: "Next holiday" })).toBeVisible();
    await page.goto(`/search?institution=${f.institution}&role=student&q=${encodeURIComponent("approve students")}`);
    await expect(page.getByRole("link", { name: /Student approvals/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath(`ask-back-${width}.png`), fullPage: true });
  });

  test(`the box opens from any page by keyboard or one tap at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await signIn(page, "student");
    await page.goto(`/timetable?institution=${f.institution}&role=student`);
    const button = page.getByRole("link", { name: "Ask or search", exact: true });
    const dialog = page.getByRole("dialog", { name: "What do you need?" });
    if (width === 390) { expect(await heightOf(button)).toBeGreaterThanOrEqual(44); await button.click(); }
    else await expect(async () => { await page.keyboard.press("/"); await expect(dialog).toBeVisible({ timeout: 500 }); }).toPass();
    await expect(box(page)).toBeFocused();
    await box(page).fill("i need bonafide certificate");
    await expect(dialog.getByRole("region", { name: "Do" }).getByRole("link", { name: /^Ask for a bonafide certificate/ })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(dialog.getByRole("link", { name: /^Ask for a bonafide certificate/ })).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath(`ask-anywhere-${width}.png`) });
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/requests\?/);
    await expect(dialog).toBeHidden();
    // Kept on this device only, and without what was filled in.
    await page.keyboard.press("Control+k");
    await expect(dialog.getByRole("region", { name: "Recent on this device" }).getByRole("link", { name: /bonafide/ })).toHaveAttribute("href", /^(?!.*fill=)/);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
}

test("a student says they were present but marked absent, and that class opens with the request started, unsent", async ({ page }) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await db.connect();
  const student = (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0].id as string, room = await classroom([{ name: "Fictional Hydraulics", present: 3, absent: 1, left: 2 }], { student });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "student");
    await page.goto(`/search?institution=${f.institution}&role=student&q=${encodeURIComponent("i was present in hydraulics but marked absent")}`);
    await page.getByRole("main").getByRole("link", { name: /^Ask for an absence to be corrected, Fictional Hydraulics/ }).click();
    await expect(page).toHaveURL(/\/timetable\?.*session=/);
    await expect(page.getByLabel("Why should this mark change?")).toHaveValue("I was present in this class.");
    expect((await db.query("SELECT count(*)::int AS n FROM attendance_correction WHERE student_id=$1 AND session_id=ANY(SELECT id FROM class_session WHERE section_id=$2)", [student, room.section])).rows[0].n).toBe(0);
  } finally { await room.done(); await db.end(); }
});

test("speaking: told once who hears it, the words are shown and wait for Find", async ({ page }) => {
  await speech(page, "apply leave friday");
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "student");
  await page.goto(`/search?institution=${f.institution}&role=student`);
  const main = page.getByRole("main"), mic = main.getByRole("button", { name: "Speak instead of typing" });
  await mic.click();
  await expect(main.getByText(/the company that makes it, turns your voice into words/)).toBeVisible();
  await main.getByRole("button", { name: "Start listening" }).click();
  await expect(main.getByText("Listening. Speak now.")).toBeVisible();
  await expect(main.getByText("Check the words, then press Find.")).toBeVisible();
  await expect(box(page).last()).toHaveValue("apply leave friday");
  await expect(page).not.toHaveURL(/q=/);
  await main.getByRole("button", { name: "Find", exact: true }).click();
  await expect(main.getByRole("link", { name: /^Write a leave letter/ })).toBeVisible();
  await mic.click();
  await expect(main.getByText("Listening. Speak now.")).toBeVisible();
});

test("speaking: a refused microphone says what to do", async ({ page }) => {
  await speech(page, null);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "student");
  await page.goto(`/search?institution=${f.institution}&role=student`);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Speak instead of typing" }).click();
  await main.getByRole("button", { name: "Start listening" }).click();
  await expect(main.getByText("The microphone is not allowed here.")).toBeVisible();
});
