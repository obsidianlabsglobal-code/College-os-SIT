// covers: AD-020, ID-005
// On the ten core pages a person fills a form in and the signal is gone, first with the phone knowing it and then without: the page says in words that
// nothing was sent or that no answer came, and every box still holds what was typed. The records of the test stay as they were.
import { expect, test } from "@playwright/test";
import { at, coreRecords, fillForm, formOf, scriptsRun, signInAs, valuesOf, type CoreRecords } from "./support/core-jobs";

let fx: CoreRecords;
test.beforeAll(async () => { fx = await coreRecords(); });
test.afterAll(async () => { await fx?.clear(); });

// [page, who, role, address, the hidden field or box that marks its form]
const forms: [string, string, string, string, string][] = [
  ["home", "faculty", "faculty", "/", "select[name=offering]"],
  ["timetable", "admin", "admin", "/timetable", "input[name=operation][value=draft]"],
  ["attendance", "faculty", "faculty", "/attendance/take?view=all", "select[name=offering]"],
  ["marks", "faculty", "faculty", "/marks", "input[name=operation][value=marks-start]"],
  ["notices", "faculty", "faculty", "/notices", "input[name=operation][value=draft-notice]"],
  ["requests", "student", "student", "/requests", "input[name=operation][value=create-request]"],
  ["leave", "faculty", "faculty", "/leave", "input[name=operation][value=request]"],
  ["approvals", "admin", "admin", "/approvals/students", "input[name=decision][value=rejected]"],
  ["bus", "student", "student", "/transport", "input[name=operation][value=change-my-bus]"],
];

for (const [name, person, role, path, mark] of forms) test(`${name}: with no signal the page says so and keeps what was typed`, async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, person);
  await page.goto(at(path, role));
  const form = await formOf(page, mark), send = form.locator("button:not([type=button])").last();
  await fillForm(form, `Fictional words ${fx.tag}`);
  const typed = await valuesOf(form);
  expect(typed.some(([, value]) => value && value !== "false"), "something was filled in").toBe(true);

  await context.setOffline(true);
  await send.click();
  const note = page.getByRole("alert").filter({ hasText: "Nothing was sent; what you typed is still here" });
  await expect(note).toBeVisible();
  await expect(note).toBeInViewport();
  expect(await valuesOf(form)).toEqual(typed);

  // The bars are full but nothing arrives: the phone believes it is online.
  await context.setOffline(false);
  await expect(note).toHaveCount(0);
  await page.route("**/*", route => route.request().method() === "POST" ? route.abort("connectionreset") : route.continue());
  await send.click();
  await expect(form.getByRole("alert").filter({ hasText: "The connection was lost before an answer came. What you typed is still here." })).toBeVisible();
  expect(await valuesOf(form)).toEqual(typed);
});

test("ask: with no signal the question stays in the box, the window says why, and it can still be closed", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, "student");
  await page.goto(at("/", "student"));
  await scriptsRun(page);
  await page.keyboard.press("/");
  const sheet = page.getByRole("dialog"), box = sheet.getByRole("textbox");
  await expect(box).toBeFocused();
  await context.setOffline(true);
  await box.fill("when is my next class");
  await expect(sheet.getByRole("alert").filter({ hasText: "could not be reached" })).toBeVisible();
  await box.press("Enter");
  // The note is inside the open window, where it can be seen.
  await expect(sheet.getByRole("alert").filter({ hasText: "Nothing was sent" })).toBeVisible();
  await expect(box).toHaveValue("when is my next class");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText("You're offline.")).toBeVisible();
  await context.setOffline(false);
});
