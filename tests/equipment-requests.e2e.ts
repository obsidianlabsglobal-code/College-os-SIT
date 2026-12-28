// covers: OP-003, OP-005
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string) => `/facilities?institution=${f.institution}&role=${role}`;
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));
async function fits(page: Page, name: string, info: { outputPath: (p: string) => string }, widths = [[390, 844], [1366, 768]]) {
  for (const [width, height] of widths) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("a student borrows equipment through their teacher and the office, and the office retires and the principal disposes of an item", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), meter = randomUUID(), old = randomUUID();
  const name = `Logic analyser ${tag}`, retired = `Old scope ${tag}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','Fictional store'),($1,$4,$5,'equipment','Fictional store')",
      [f.institution, meter, name, old, retired]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.155" });
    await signIn(page, "student");
    await page.goto(at("student"));
    const borrow = page.getByRole("region", { name: "Borrow equipment" });
    await borrow.getByText("Ask for equipment").click();
    await borrow.getByRole("combobox", { name: /^Equipment\b/ }).selectOption({ label: `${name} · Fictional store` });
    await borrow.getByLabel("Purpose").fill("Digital electronics mini project");
    await borrow.getByLabel("From").fill(day(1));
    await borrow.getByLabel("Return by").fill(day(0));
    await borrow.getByLabel("Supervising teacher").selectOption({ label: "Riya Rao" });
    await borrow.getByRole("button", { name: "Send request" }).click();
    await expect(borrow.getByRole("alert")).toHaveText("The return date must be on or after the start.");
    // The form may clear after a refused submission, so every field is filled again.
    await borrow.getByRole("combobox", { name: /^Equipment\b/ }).selectOption({ label: `${name} · Fictional store` });
    await borrow.getByLabel("Purpose").fill("Digital electronics mini project");
    await borrow.getByLabel("From").fill(day(0));
    await borrow.getByLabel("Return by").fill(day(1));
    await borrow.getByLabel("Supervising teacher").selectOption({ label: "Riya Rao" });
    await borrow.getByRole("button", { name: "Send request" }).click();
    await expect(borrow.getByRole("status")).toHaveText("Request sent.");
    const mine = page.getByRole("article", { name: `${name} · Digital electronics mini project` });
    await expect(mine).toContainText("Waiting for the supervising teacher, then the office.");
    await fits(page, "equipment-request-student", info);

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    const toEndorse = page.getByRole("article", { name: `${name} · Digital electronics mini project` });
    await toEndorse.getByLabel("Reason").fill("I will supervise the project in Lab 2");
    await toEndorse.getByRole("button", { name: "Send to the office" }).click();
    await expect(toEndorse).toContainText("Supervisor: I will supervise the project in Lab 2");

    await signIn(page, "admin");
    await page.goto(at("admin"));
    const ask = page.getByRole("region", { name: "Equipment requests" }).getByRole("article", { name: `${name} · Digital electronics mini project` });
    await ask.getByLabel("Reason").fill("Collect from the store");
    await ask.getByRole("button", { name: "Record decision" }).click();
    await expect(ask).toContainText("Approved");
    await ask.getByRole("button", { name: "Hand over now" }).click();
    await expect(ask).toContainText("Handed over");
    const loan = page.getByRole("region", { name: "Loans and custody" }).getByRole("article", { name: `${name} · Asha Sen` });
    await loan.getByLabel("Condition").selectOption("damaged");
    await loan.getByRole("button", { name: "Record return" }).click();
    await expect(ask).toContainText("Returned · damaged");
    await fits(page, "equipment-request-office", info, [[390, 844], [1366, 768], [1920, 1080]]);

    const register = page.getByRole("region", { name: "Equipment register" });
    await register.getByText("Change an item’s state").click();
    await register.getByRole("combobox", { name: /^Equipment\b/ }).selectOption({ label: `${retired} · In service` });
    await register.getByLabel("Change").selectOption({ label: "Retire" });
    await register.getByLabel("Reason").fill("Display no longer works");
    await register.getByRole("button", { name: "Record change" }).click();
    await expect(register.getByRole("status")).toHaveText("Equipment record updated.");
    await page.reload();
    const again = page.getByRole("region", { name: "Equipment register" });
    await again.getByText("Change an item’s state").click();
    await again.getByRole("combobox", { name: /^Equipment\b/ }).selectOption({ label: `${retired} · Retired` });
    await again.getByLabel("Change").selectOption({ label: "Propose disposal to the principal" });
    await again.getByLabel("Reason").fill("Send to the e-waste recycler");
    await again.getByRole("button", { name: "Record change" }).click();
    await expect(again.getByRole("status")).toHaveText("Equipment record updated.");
    await page.reload();
    await expect(page.getByRole("group", { name: "Disposals waiting for the principal" })).toContainText(retired);

    await signIn(page, "principal");
    await page.goto(at("principal"));
    const disposal = page.getByRole("article", { name: `Disposal of ${retired}` });
    await disposal.getByLabel("Reason").fill("Recycle with a certificate");
    await disposal.getByRole("button", { name: "Record decision" }).click();
    await page.waitForLoadState("networkidle");  // let the decision save before reloading
    await page.reload();
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.getByRole("table", { name: "Equipment register" }).getByRole("row", { name: new RegExp(retired) })).toContainText("Disposed");
    await fits(page, "equipment-register-principal", info, [[390, 844], [1366, 768], [1920, 1080]]);
  } finally {
    await db.query("DELETE FROM equipment_request WHERE institution_id=$1 AND resource_id=ANY($2)", [f.institution, [meter, old]]);
    await db.query("DELETE FROM custody_loan WHERE institution_id=$1 AND resource_id=ANY($2)", [f.institution, [meter, old]]);
    await db.query("DELETE FROM equipment_lifecycle_change WHERE institution_id=$1 AND resource_id=ANY($2)", [f.institution, [meter, old]]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [f.institution, [meter, old]]);
    await db.end();
  }
});
