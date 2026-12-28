// covers: ID-012, AD-002 (launch day: staff join QR links, office approval, approve a whole class, attendance without a timetable)
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;

test("a teacher joins by the faculty link, the office approves, the teacher approves a class and records attendance without a timetable", async ({ page }, testInfo) => {
  test.setTimeout(420_000);
  const tag = randomUUID().slice(0, 6);
  const teacherEmail = `qr-teacher-${tag}@nexus.example.invalid`;
  const students = [`qr-a-${tag}@nexus.example.invalid`, `qr-b-${tag}@nexus.example.invalid`];
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const sent = async (email: string) => (await db.query("SELECT count(*)::int AS n FROM dev_mailbox WHERE to_email=$1", [email])).rows[0].n as number;
  const shot = async (p: Page, name: string) => {
    expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await p.screenshot({ path: testInfo.outputPath(`${name}-390.png`), fullPage: true });
  };
  // Each person on their own phone: start every sign-in with no cookies.
  const signOut = () => page.context().clearCookies();
  /** Opens `path` signed out: it asks for an email code first, then returns to `path`. */
  const codeSignInVia = async (path: string, email: string) => {
    await signOut();
    await page.goto(path);
    // Join links send a signed-out visitor to the code page and back; workspace pages go to the sign-in page.
    if (path.startsWith("/join/")) await expect(page).toHaveURL(/\/login\/code\?next=/);
    else await page.goto(`/login/code?next=${encodeURIComponent(path)}`);
    await page.getByLabel("Email").fill(email);
    // The server holds a second code back for a minute; this test signs the same person in again sooner.
    await db.query("UPDATE sign_in_code_request SET requested_at=requested_at-interval '1 minute' WHERE email=lower($1)", [email]);
    const before = await sent(email);
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect.poll(() => sent(email)).toBeGreaterThan(before);
    const code = (await db.query("SELECT body FROM dev_mailbox WHERE to_email=$1 ORDER BY id DESC LIMIT 1", [email])).rows[0].body.match(/\b(\d{6})\b/)[1];
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).not.toHaveURL(/\/login/);
  };
  const adminSignIn = async () => {
    await signOut();
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("admin"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  };
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.20.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });

    console.log("[launch-day] step 1");
    // 1. The faculty QR link: sign in, then ask to join as faculty teaching and mentoring Section B.
    await codeSignInVia(`/join/faculty?institution=${f.institution}`, teacherEmail);
    await expect(page.getByRole("heading", { name: "Join as Faculty" })).toBeVisible();
    await page.getByLabel("Full name").fill(`Kavya Rao ${tag}`);
    await page.getByLabel("Designation (optional)").fill("Assistant Professor");
    await page.getByRole("checkbox", { name: /Section B · Electronics/ }).first().check();
    await page.locator('select[name="mentor"]').selectOption({ label: "Section B · Electronics and Communication Engineering · Term 1" });
    await shot(page, "faculty-join");
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByText("Waiting for the college office to approve")).toBeVisible();

    console.log("[launch-day] step 2");
    // 2. Two students use the Class B link (class picked for them) and ask to join.
    for (const [n, email] of students.entries()) {
      await codeSignInVia(`/join/student?institution=${f.institution}&class=B`, email);
      await page.getByLabel("Full name").fill(`QR Student ${n} ${tag}`);
      await page.getByLabel("USN").fill(`4QR${tag}${n}`.toUpperCase());
      await page.getByLabel("Semester").fill("3");
      await expect(page.locator('select[name="section"]')).toHaveValue(f.otherSection);
      if (n === 0) await shot(page, "student-join-class-b");
      await page.getByRole("button", { name: "Send request" }).click();
      await expect(page.getByText("Waiting for your class mentor or a teacher of your section")).toBeVisible();
    }

    console.log("[launch-day] step 3");
    // 3. The office sees the QR codes and approves the teacher on Staff approvals.
    await adminSignIn();
    await page.goto(at("admin", "/admin") + "&view=joining");
    await expect(page.getByRole("img", { name: "QR code to join as Faculty" })).toBeVisible();
    await page.goto(at("admin", "/approvals/staff"));
    await page.getByRole("checkbox", { name: new RegExp(`Kavya Rao ${tag}`) }).first().check();
    // The office ticks the subject the teacher will take in Section B.
    await page.getByRole("checkbox", { name: "Introduction to Programming · Section B" }).check();
    await shot(page, "staff-approvals");
    await page.getByRole("button", { name: "Approve selected" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
    await expect(page.getByRole("region", { name: "Decided in the last 30 days" })).toContainText(`Kavya Rao ${tag}`);

    console.log("[launch-day] step 4");
    // 4. The new teacher approves the whole waiting list of Section B after reviewing it.
    await codeSignInVia(at("faculty", "/approvals/students"), teacherEmail);
    const all = page.getByRole("button", { name: /^Approve all \d+ in Section B$/ });
    await expect(all).toBeVisible();
    await shot(page, "student-approvals");
    await all.click();
    await page.getByRole("dialog").getByRole("button", { name: /^Approve \d+$/ }).click();
    await expect(page.getByRole("region", { name: "Decided in the last 30 days" })).toContainText(`QR Student 1 ${tag}`);

    console.log("[launch-day] step 5");
    page.setDefaultTimeout(40_000);
    try {
      // 5. No timetable: the teacher records attendance for a class held yesterday morning.
      const { rows: [{ timezone }] } = await db.query("SELECT timezone FROM institution WHERE id=$1", [f.institution]);
      const yesterday = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone }).format(new Date(Date.now() - 24 * 3600_000));
      await page.goto(at("faculty", "/"));
      // A new teacher first sees the short welcome tour; skip it as a teacher would.
      const skip = page.getByRole("button", { name: "Skip" });
      if (await skip.waitFor({ timeout: 8000 }).then(() => true, () => false)) await skip.click();
      const held = page.locator("details", { hasText: "Record attendance for a class you held" });
      if (!await held.evaluate(d => (d as HTMLDetailsElement).open)) await held.locator("summary").click();
      await held.locator('select[name="offering"]').selectOption({ label: "Introduction to Programming · Section B" });
      await held.locator('input[name="date"]').fill(yesterday);
      await held.locator('input[name="start"]').fill("06:05");
      await held.locator('input[name="end"]').fill("06:55");
      await shot(page, "record-held-class");
      console.log("[launch-day] 5a form filled");
      await held.getByRole("button", { name: "Open roll sheet" }).click();
      await expect(page).toHaveURL(/\/attendance\/take\?.*session=/);
      console.log("[launch-day] 5b roll sheet open");
      await page.getByRole("button", { name: "Review", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: /^Save \d+ present, 0 absent$/ }).click();
      await expect(page.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
      await shot(page, "roll-sheet-saved");
    } catch (error) {
      console.log("[launch-day] step 5 failed at", page.url());
      console.log((await page.locator("main").innerText().catch(() => "(no main)")).slice(0, 3000));
      throw error;
    }
    console.log("[launch-day] all steps passed");
  } finally {
    await db.end();
  }
});
