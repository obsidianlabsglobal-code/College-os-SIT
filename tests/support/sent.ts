import type { Page } from "@playwright/test";

/** Presses a button that saves, and waits for the server's whole answer, so that the page can be loaded again. Waiting for a quiet network instead is over
 * at once when the network was quiet before the press, and the reload then cuts the save off. */
export async function sent(page: Page, press: () => Promise<unknown>) {
  const [answer] = await Promise.all([page.waitForResponse(r => r.request().method() === "POST" && !!r.request().headers()["next-action"]), press()]);
  await answer.finished();
}
