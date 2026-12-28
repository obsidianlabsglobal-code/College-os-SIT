import type { Page } from "@playwright/test";

/** Signs out as a person does: their own picture at the top right, then Sign out. "Your account" is on every page of someone who is signed in. */
export async function signOut(page: Page) {
  const menu = page.getByRole("dialog", { name: "Your account" });
  if (!await menu.isVisible()) await page.getByRole("button", { name: "Your account" }).click();
  await menu.getByRole("button", { name: "Sign out", exact: true }).click();
}
