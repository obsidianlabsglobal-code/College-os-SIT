// Walks docs/DEMO_DEC2.md step by step on the fictional demo data. Run once on a fresh demo database before presenting.
import "../../scripts/environment";
import { expect, test, type Page, type Browser } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../../scripts/fixtures";
import { openWorkflow } from "../workspace-navigation";
import { signOut } from "../sign-out";

const demoBaseURL = `http://127.0.0.1:${process.env.NEXUS_DEMO_PORT ?? 3000}`;
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) {
    await signOut(page);
    await page.waitForURL(url => url.pathname.startsWith("/login"));
  }
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(url => !url.pathname.startsWith("/login"));
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
// At 1366, after several steps in one tab, the development server's in-page navigation has stalled after a link click
// (the same click on a fresh page opens in seconds). Follow the link, and open its own address if it has not moved in 20 s;
// each fallback is recorded on the step and in docs/DEMO_DEC2.md's demo-day notes.
const fallbacks: string[] = [];
async function follow(page: Page, link: ReturnType<Page["locator"]>) {
  // The install banner is drawn in the browser after the page loads and pushes the page down; a click made in that moment
  // can land beside the link (seen at 1366 on Today's classes). Wait for it, as a person sees the page settle first.
  await page.getByRole("complementary", { name: "Install College OS" }).waitFor({ timeout: 5000 }).catch(() => {});
  const href = (await link.getAttribute("href"))!;
  const before = page.url();
  await link.click();
  try { await page.waitForURL(url => url.href !== before, { timeout: 20000 }); }
  catch { fallbacks.push(href.split("?")[0]); await page.goto(href); }
}
const tomorrowEvening = `${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 86400000))}T19:00`;


test.describe.serial("Dec 2 fictional campus day", () => {
  let page: Page;
  let browser: Browser;
  let privateFileURL: string;
  test.beforeAll(async ({ browser: activeBrowser }) => { browser = activeBrowser; page = await browser.newPage({ baseURL: demoBaseURL, viewport: { width: Number(process.env.NEXUS_DEMO_WIDTH ?? 390), height: process.env.NEXUS_DEMO_WIDTH === "1366" ? 768 : 844 } });
    page.on("pageerror", error => console.log(`[demo page error] ${String(error).slice(0, 300)}`));
    await page.setExtraHTTPHeaders({ "x-forwarded-for": process.env.NEXUS_DEMO_WIDTH === "1366" ? "198.19.240.12" : "198.19.240.11" });
  });
  test.afterAll(async () => {
    if (fallbacks.length) console.log(`[demo] link clicks opened by address after 20 s: ${fallbacks.join(", ")}`);
    await page?.close();
  });
  test.afterEach(async ({}, info) => {
    if (info.status === "passed") {
      // A step can end while its last action is still navigating (issuing a certificate redirects); measure once it settles.
      let width = 0;
      for (let attempt = 0; ; attempt++) {
        await page.waitForLoadState("load");
        try { width = await page.evaluate(() => document.documentElement.scrollWidth); break; }
        catch (error) { if (attempt >= 10 || !String(error).includes("Execution context was destroyed")) throw error; }
      }
      expect(width).toBeLessThanOrEqual(Number(process.env.NEXUS_DEMO_WIDTH ?? 390));
      await page.screenshot({ path: info.outputPath("step-result.png"), fullPage: true, caret: "initial" });
    }
  });

  // covers: TR-001, TR-003, TR-010
  test("0. The bus (headline). Transport office starts the simulated Cedar line trip and publishes one fictional position;", async ({}, testInfo) => {
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
    // 0. The bus (headline). Transport office starts the simulated Cedar line trip and publishes one fictional position;
    // Asha sees her bus, its distance to Fern Square and the estimate, clearly labelled as simulated.
    await signIn(page, "replacement");
    await page.goto(at("transport", "/transport"));
    const trip = page.locator("li").filter({ hasText: "Fictional Cedar line" }).filter({ hasText: "2026-12-02" }).first();
    await trip.getByRole("button", { name: "Start trip" }).click();
    const active = trip;
    await expect(active.getByRole("button", { name: "Complete trip" })).toBeVisible();
    await active.getByText("Publish fictional position").click();
    await active.getByLabel("Fixture latitude").fill("12.25");
    await active.getByLabel("Fixture longitude").fill("76.62");
    await active.getByLabel(/speed/).fill("28");
    await active.getByRole("button", { name: "Publish simulated location" }).click();
    await expect(page.getByText("Simulation report: accepted.")).toBeVisible();
    await shot("00-transport-office");
    await signIn(page, "student");
    await page.goto(at("student", "/transport"));
    await expect(page.getByRole("heading", { name: "My bus", level: 1 })).toBeVisible();
    await expect(page.getByText("Fictional trip, not real bus tracking.")).toBeVisible();
    await expect(page.getByText(/estimated about \d+ minutes? away/)).toBeVisible();
    await shot("00-student-my-bus");


  });

  // covers: TO-004, TO-019, ID-004
  test("0b. Assigned driver enrolls the phone and opens the active fictional bus", async ({}, info) => {
    const office = await browser.newPage({ baseURL: demoBaseURL, viewport: page.viewportSize()! });
    const context = await browser.newContext({ baseURL: demoBaseURL, viewport: page.viewportSize()!, serviceWorkers: "allow" });
    const driver = await context.newPage();
    try {
      await signIn(office, "replacement");
      await office.goto(at("transport", "/transport"));
      const setup = office.locator("details").filter({ has: office.getByText("Set up a NEXUS Driver phone", { exact: true }) });
      await setup.getByText("Set up a NEXUS Driver phone", { exact: true }).click();
      await setup.locator("select[name=vehicle]").selectOption({ label: "Fictional Bus 1" });
      await setup.locator("select[name=driver]").selectOption("DEMO-DRIVER-1");
      await setup.getByLabel("Driver PIN (4 digits)", { exact: true }).fill("4973");
      await setup.getByRole("button", { name: "Issue driver phone enrollment code" }).click();
      const result = setup.getByRole("status").filter({ hasText: "one-time enrollment code" });
      await expect(result).toBeVisible();
      const enrollment = (await result.textContent())!.split(": ").at(-1)!.trim();
      await driver.goto("/driver");
      await driver.getByRole("button", { name: "English", exact: true }).click();
      await driver.getByLabel("Office enrollment code").fill(enrollment);
      await driver.getByRole("button", { name: "Bind phone", exact: true }).click();
      await driver.getByLabel("Four-digit PIN").fill("4973");
      await driver.getByRole("button", { name: "Unlock", exact: true }).click();
      await expect(driver.getByText("Fictional Bus 1", { exact: false })).toBeVisible();
      await expect(driver.getByText("Fictional Cedar line", { exact: false })).toBeVisible();
      expect(await driver.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
      await driver.screenshot({ path: info.outputPath("driver-assigned-bus.png"), fullPage: true, caret: "initial" });
    } catch (error) {
      console.log("Driver screen at failure", await driver.locator("main").innerText().catch(() => "Driver page unavailable"));
      throw error;
    } finally { await office.close(); await context.close(); }
  });

  // covers: SA-001
  test("1. Student morning", async ({}, testInfo) => {
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
    // 1. Student morning
    await signIn(page, "student");
    await page.goto(at("student", "/"));
    await expect(page.getByRole("heading", { name: "Good to see you, Asha." })).toBeVisible();
    await page.goto(at("student", "/overview"));
    await expect(page.getByText("Lab 3 · Signals and sampling").first()).toBeVisible();
    await shot("01-student-today");


  });

  // covers: AI-011, AI-017
  test("1b. Ask AURA", async () => {
    // 1b. Ask AURA
    await page.goto(at("student", "/aura/ask"));
    await page.getByRole("textbox", { name: "Question" }).fill("What's due this week and where is my lab?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByRole("region", { name: "Due in the next seven days" })).toContainText("Lab 3 · Signals and sampling");
    await expect(page.getByRole("region", { name: "Your next classes and rooms" })).toContainText("Room 101");
    await page.getByRole("textbox", { name: "Question" }).fill("How do I get a bonafide letter?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByRole("region", { name: "Letters and certificates" })).toContainText("version 1");
    await expect(page.getByRole("link", { name: "Request a letter" })).toBeVisible();
    await page.goto(at("student", "/"));


  });

  // covers: ID-014, ID-004
  test("1c. Search", async () => {
    // 1c. Search
    await page.goto(at("student", "/search") + "&q=assessment");
    await expect(page.getByRole("article", { name: "Internal assessment circular" })).toContainText("Notice");
    await expect(page.getByRole("article", { name: "Internal assessment week" })).toContainText("College date");
    await page.goto(at("student", "/overview"));


  });

  // covers: SA-012
  test("2. Submit work", async () => {
    // 2. Submit work
    await follow(page, page.getByRole("region", { name: "My assignments", exact: true }).getByRole("link", { name: "Lab 3 · Signals and sampling", exact: true }));
    await page.getByLabel("Response").fill("Sampling below the Nyquist rate folds high frequencies onto low ones.");
    await page.getByLabel("File (PDF or TXT, 4 MB)").setInputFiles({ name: "fictional-sampling.txt", mimeType: "text/plain", buffer: Buffer.from("Fictional sampling notes for the Dec 2 rehearsal.\n") });
    await page.getByRole("button", { name: "Submit assignment" }).click();
    await expect(page.getByRole("heading", { name: "Submitted" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Submitted" })).toBeVisible();
    await expect(page.getByText("Sampling below the Nyquist rate folds high frequencies onto low ones.", { exact: true })).toBeVisible();
    privateFileURL = (await page.getByRole("link", { name: "fictional-sampling.txt", exact: true }).getAttribute("href"))!;
    const download = await page.request.get(privateFileURL);
    expect(download.status()).toBe(200);
    expect(download.headers()["cache-control"]).toBe("private, no-store");
    expect(download.headers()["content-disposition"]).toMatch(/^attachment;/);
    expect(await download.text()).toBe("Fictional sampling notes for the Dec 2 rehearsal.\n");


  });

  // covers: SA-021, SA-008
  test("3. Attendance correction", async () => {
    // 3. Attendance correction
    await page.goto(at("student", "/overview"));
    await follow(page, page.getByRole("region", { name: /Today.s classes/ }).getByRole("link", { name: "Introduction to Programming" }).first());
    const detail = page.locator("#class-details");
    await expect(detail.getByText("Your attendance: absent")).toBeVisible();
    await detail.getByText("Request an attendance correction").click();
    await detail.getByLabel("Why should this mark change?").fill("I was present and signed late");
    await detail.getByRole("button", { name: "Send correction request" }).click();
    await expect(page.getByRole("region", { name: "Attendance corrections", exact: true }).getByText("Awaiting decision")).toBeVisible();


  });

  // covers: SA-008
  test("3b. Student tries a private attendance scenario", async () => {
    await page.goto(at("student", "/timetable") + "#attendance");
    const forecast = page.locator("details").filter({ has: page.getByText("Try an attendance scenario", { exact: true }) }).first();
    await forecast.getByText("Try an attendance scenario", { exact: true }).click();
    await forecast.getByLabel("Future recorded classes").fill("4");
    await forecast.getByLabel("Classes you would attend").fill("3");
    await expect(forecast.getByRole("status").first()).toHaveText("Projected 60.0% · 3 of 5 classes");
  });

  // covers: SP-004, CR-002, OP-002, AD-010
  test("4. Campus life", async () => {
    // 4. Campus life
    await page.goto(at("student", "/sports"));
    await page.getByRole("article", { name: "ECE XI", exact: true }).getByRole("button", { name: "Request a trial" }).click();
    await expect(page.getByRole("article", { name: "ECE XI", exact: true })).toContainText("Trial requested");
    await page.goto(at("student", "/opportunities"));
    const drive = page.locator(".listing-card").filter({ hasText: "Graduate engineer · campus drive" });
    await expect(drive).toContainText("Only for students taking a Electronics and Communication Engineering course");
    await drive.getByRole("button", { name: "Track" }).click();
    await expect(drive.getByRole("status")).toHaveText("Saved to My applications.");
    await page.goto(at("student", "/careers"));
    const application = page.getByRole("article", { name: "Graduate engineer · campus drive" });
    await application.getByText("Mark as submitted").click();
    await application.getByLabel("Final statement").fill("I built a fictional line-following robot in the ECE lab.");
    await application.getByRole("button", { name: "Submit application" }).click();
    await expect(application.locator(".tag")).toHaveText("Submitted");
    await page.goto(at("student", "/facilities"));
    const booking = page.getByRole("region", { name: "Request a room or lab" });
    await booking.getByLabel("Room or lab").selectOption({ label: "ECE Lab 2" });
    await booking.getByLabel("Purpose").fill("Robot build");
    await booking.getByLabel("People expected").fill("4");
    await booking.getByLabel("Supervising teacher").selectOption({ label: "Riya Rao" });
    await booking.locator("input[name=start]").fill(tomorrowEvening);
    await booking.getByRole("button", { name: "Request booking" }).click();
    await expect(page.getByRole("article", { name: "ECE Lab 2 · Robot build" }).locator(".tag")).toHaveText("Requested");
    await page.goto(at("student", "/"));
    await openWorkflow(page, "Service requests");
    await page.getByLabel("Purpose and delivery needs").fill("Bonafide letter for a bank account");
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.getByText("Bonafide letter for a bank account")).toBeVisible();


  });

  // covers: FC-001, FC-011, FC-012
  test("5. Teacher grades and publishes Lab 2", async ({}, testInfo) => {
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
    // 5. Teacher grades and publishes Lab 2
    await signIn(page, "faculty");
    await page.goto(at("faculty", "/overview"));
    await expect(page.getByText("2 submissions awaiting evaluation").first()).toBeVisible();
    await shot("05-faculty-home");
    await page.goto(at("faculty", "/grading"));
    await follow(page, page.getByRole("link", { name: "Evaluate submission by Asha Sen for Lab 2 · Sorting algorithms" }));
    await page.getByLabel("Marks", { exact: true }).fill("17");
    await page.getByLabel("Feedback").fill("Correct merge step; explain the stability property.");
    await page.getByRole("button", { name: "Save grade draft" }).click();
    await expect(page.getByText("Draft awaiting publication", { exact: true })).toBeVisible();
    const draftViewer = await browser.newPage({ baseURL: demoBaseURL, viewport: page.viewportSize()! });
    try {
      await signIn(draftViewer, "student");
      await draftViewer.goto(at("student", "/assignments/d0000000-0000-4000-8000-000000000021"));
      await expect(draftViewer.getByText("Correct merge step; explain the stability property.")).toHaveCount(0);
      await expect(draftViewer.getByText(/17\/20/)).toHaveCount(0);
    } finally { await draftViewer.close(); }
    await page.getByRole("button", { name: "Publish feedback" }).click();
    await expect(page.getByText("Published result · 17/20")).toBeVisible();


  });

  // covers: SA-021, SP-004, DH-012
  test("6. Teacher decides the correction and the trial, and tags Lab 2 with CO1", async () => {
    // 6. Teacher decides the correction and the trial, and tags Lab 2 with CO1
    await page.goto(at("faculty", "/timetable") + "#corrections");
    const item = page.getByRole("region", { name: "Attendance correction requests" }).getByRole("listitem").filter({ hasText: "I was present and signed late" });
    await item.getByLabel("Decision").selectOption("accept");
    await item.getByLabel("Reason").fill("Register signature verified");
    await item.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByText("I was present and signed late")).toHaveCount(0);
    await page.goto(at("faculty", "/sports"));
    const team = page.getByRole("article", { name: "ECE XI", exact: true });
    await team.getByText("Decide trial: Asha Sen").click();
    await team.getByLabel("Reason").fill("Quick and composed");
    await team.getByRole("button", { name: "Record decision" }).click();
    await expect(team).toContainText("Squad: Asha Sen");
    await page.goto(at("faculty", "/outcomes"));
    const lab2 = page.getByRole("article", { name: "Lab 2 · Sorting algorithms" });
    await lab2.getByRole("button", { name: "Tag CO1" }).click();
    await expect(lab2.getByRole("button", { name: "Untag CO1" })).toBeVisible();
    await page.goto(at("faculty", "/facilities"));
    const labBooking = page.getByRole("article", { name: "ECE Lab 2 · Robot build" });
    await labBooking.getByLabel("Your decision").selectOption("endorsed");
    await labBooking.getByLabel("Reason").fill("I will supervise the fictional robot build");
    await labBooking.getByRole("button", { name: "Send to the office" }).click();
    await expect(labBooking).toContainText("Supervisor: I will supervise the fictional robot build");


  });

  // covers: DH-012
  test("7. HOD approves CO2 and reads attainment", async ({}, testInfo) => {
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
    // 7. HOD approves CO2 and reads attainment
    await signIn(page, "hod");
    await page.goto(at("hod", "/outcomes"));
    const co2 = page.getByRole("article", { name: "Introduction to Programming CO2" });
    await co2.getByLabel("Reason").fill("Measurable");
    await co2.getByRole("button", { name: "Record decision" }).click();
    await expect(co2.locator(".tag")).toHaveText("Approved");
    await page.goto(at("hod", "/outcomes") + `&offering=${f.offering}`);
    await expect(page.getByRole("table", { name: "Course outcome attainment" }).getByRole("row", { name: /^CO1 1 1 100 3$/ })).toBeVisible();
    await shot("07-hod-outcomes");


  });

  // covers: FC-012, SA-021, SP-007
  test("8. Student sees the results", async ({}, testInfo) => {
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
    // 8. Student sees the results
    await signIn(page, "student");
    await page.goto(at("student", "/overview"));
    await expect(page.getByRole("link", { name: "Result published: Lab 2 · Sorting algorithms", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /Attendance correction accepted:/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "You were selected for ECE XI", exact: true })).toBeVisible();
    await page.goto(at("student", "/assignments/d0000000-0000-4000-8000-000000000021"));
    await expect(page.getByText("Correct merge step; explain the stability property.", { exact: true })).toBeVisible();
    await page.goto(at("student", "/sports"));
    await expect(page.getByRole("article", { name: "ECE XI", exact: true })).toContainText("Selected · Quick and composed");
    await expect(page.getByRole("table", { name: "Standings for Inter-department Football 2026" }).getByRole("row", { name: /^ECE XI 1 1 0 0 2 1 3$/ })).toBeVisible();
    await page.goto(at("student", "/overview"));
    await follow(page, page.getByRole("region", { name: /Today.s classes/ }).getByRole("link", { name: "Introduction to Programming" }).first());
    await expect(page.locator("#class-details").getByText("Your attendance: present")).toBeVisible();
    await expect(page.getByRole("region", { name: "Attendance corrections", exact: true }).getByText("Decision: Register signature verified")).toBeVisible();
    await page.goto(at("student", "/history"));
    await expect(page.getByText("Lab 2 · Sorting algorithms").first()).toBeVisible();
    await shot("08-student-results");


  });

  // covers: AD-010
  test("9. Office queue", async () => {
    // 9. Office queue
    await signIn(page, "admin");
    await page.goto(at("admin", "/"));
    await openWorkflow(page, "Service requests");
    const record = page.getByRole("article").filter({ hasText: "Bonafide letter for a bank account" });
    await record.getByRole("button", { name: "Start review" }).click();
    await record.getByLabel("Outcome").fill("Letter is ready at the academic office.");
    await record.getByRole("button", { name: "Record outcome" }).click();
    await expect(record.getByText("Resolved", { exact: true })).toBeVisible();


  });

  // covers: AD-011, AD-012
  test("10. Certificate and public verification", async ({}, info) => {
    // 10. Certificate and public verification
    await page.goto(at("admin", "/certificates"));
    await page.locator("select[name=student]").selectOption({ label: "Asha Sen" });
    await page.getByRole("button", { name: "Prepare draft" }).click();
    const cert = page.getByRole("article", { name: "Bonafide (enrollment) for Asha Sen" }).first();
    await cert.getByRole("button", { name: "Issue certificate" }).click();
    await page.getByRole("dialog", { name: "Issue certificate" }).getByRole("button", { name: "Issue" }).click();
    const code = (await cert.getByText(/Verification code/).textContent())!.match(/[0-9A-F]{12}/)![0];
    const publicContext = await browser.newContext({ baseURL: demoBaseURL, viewport: page.viewportSize()! });
    try {
      const visitor = await publicContext.newPage();
      await visitor.goto(`/verify?code=${code}`);
      const result = visitor.getByRole("region", { name: "Verification result" });
      await expect(result.getByRole("heading", { name: "Valid certificate" })).toBeVisible();
      await expect(result).toContainText("Bonafide (enrollment) certificate issued by Northfield Institute · Fictional demo");
      await expect(result).toContainText("A. S.");
      await expect(result).toContainText(/on \d{2} [A-Z][a-z]{2} \d{4} to/);
      await expect(visitor.getByText("Asha Sen", { exact: false })).toHaveCount(0);
      expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
      await visitor.screenshot({ path: info.outputPath("public-certificate-verification.png"), fullPage: true, caret: "initial" });
    } finally { await publicContext.close(); }


  });

  // covers: CR-002, CR-032
  test("11. Placement outcome", async () => {
    // 11. Placement outcome
    await page.goto(at("admin", "/careers"));
    const applicant = page.getByRole("article", { name: "Asha Sen · Graduate engineer · campus drive" });
    await applicant.getByLabel("Note").fill("Interview on Monday");
    await applicant.getByRole("button", { name: "Record outcome" }).click();
    await expect(applicant.locator(".tag")).toHaveText("Shortlisted");
    await applicant.getByLabel("Outcome").selectOption({ label: "Offer recorded" });
    await applicant.getByLabel("Note").fill("Offer letter issued");
    await applicant.getByRole("button", { name: "Record outcome" }).click();
    await expect(applicant.locator(".tag")).toHaveText("Offer recorded");


  });

  // covers: OP-002
  test("12. Lab booking approval", async () => {
    // 12. Lab booking approval
    await page.goto(at("admin", "/facilities"));
    const request = page.getByRole("article", { name: "ECE Lab 2 · Robot build" });
    await request.getByLabel("Reason").fill("Lab assistant on duty");
    await request.getByRole("button", { name: "Record decision" }).click();
    await expect(request.locator(".tag")).toHaveText("Approved");


  });

  // covers: LE-001, LE-004, LE-018
  test("13. Principal", async ({}, testInfo) => {
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
    // 13. Principal
    await signIn(page, "principal");
    await page.goto(at("principal", "/overview"));
    for (const heading of ["Departments compared", "Academic progress by cohort", "Campus operations", "Room use · next 7 days", "Quality indicators"]) {
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }
    const quality = page.getByRole("region", { name: "Quality indicator table" });
    await expect(quality.getByRole("columnheader", { name: "Definition", exact: true })).toBeVisible();
    await expect(quality.getByRole("columnheader", { name: "Limitation", exact: true })).toBeVisible();
    await shot("13-principal");
    await page.goto(at("principal", "/decisions"));
    await expect(page.getByRole("heading", { name: "Decision simulation" })).toBeVisible();
    for (const minimum of [75, 85]) {
      const scenario = page.getByRole("form", { name: "Scenario", exact: true });
      await scenario.getByLabel("Proposed minimum (%)").fill(String(minimum));
      await scenario.getByRole("button", { name: "Compare", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`threshold=${minimum}`));
      await expect(page.getByText("Nothing here changes any record.", { exact: false })).toBeVisible();
    }


  });

  // covers: ID-004
  test("14. Isolation", async () => {
    // 14. Isolation
    await signIn(page, "tenant");
    const privateDownload = await page.request.get(privateFileURL.replace(`institution=${f.institution}`, `institution=${f.otherInstitution}`));
    expect(privateDownload.status()).toBe(404);
    expect(await privateDownload.text()).not.toContain("Fictional sampling notes");
    const foreign = await page.goto(`/assignments/d0000000-0000-4000-8000-000000000020?institution=${f.otherInstitution}&role=student`);
    expect(foreign?.status()).toBe(404);
    await expect(page.getByText("Lab 3 · Signals and sampling", { exact: true })).toHaveCount(0);
    for (const path of ["/sports", "/careers", "/outcomes"]) {
      await page.goto(`${path}?institution=${f.otherInstitution}&role=student`);
      await expect(page.getByText(/ECE XI|Graduate engineer|CO1/)).toHaveCount(0);
    }
  });
});
