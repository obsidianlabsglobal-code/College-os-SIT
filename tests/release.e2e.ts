// covers: ID-001, ID-002, ID-003, ID-004, ID-005, SA-001, SA-003, SA-004, SA-011, SA-012, SA-013, SA-014, SA-020, SL-001, SL-008, SL-012, FC-002, FC-007, FC-012, FC-013, FC-026, DH-001, DH-010, LE-001, AD-001, AD-003, AD-004, AD-006, AD-007, AD-010, CL-001, CL-017, CL-018, CL-019, CL-021, CL-022, CL-029, CL-030, CL-031, CL-038, CL-041, CL-043, AI-004, AI-006, AI-007, AI-008
import { openWorkflow, openOverview } from "./workspace-navigation";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { demoEmail, demoPassword } from "../scripts/fixtures";
import { signOut as pressSignOut } from "./sign-out";

function testClientHeaders() {
  const bytes = Buffer.from(randomUUID().replaceAll("-", ""), "hex");
  return { "x-forwarded-for": `198.${18 + bytes[0] % 2}.${bytes[1]}.${bytes[2]}` };
}

test.beforeEach(async ({ page }) => {
  await page.setExtraHTTPHeaders(testClientHeaders());
});

async function signIn(page: Page, persona: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(persona));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

async function signOut(page: Page) {
  await pressSignOut(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
}

test("faculty, student and HOD use the persisted assignment workflow", async ({ page }) => {
  const title = `Programming exercise ${randomUUID().slice(0,8)}`;
  await signIn(page,"faculty");
  await openOverview(page);
  await page.getByRole("textbox",{ name:"Title", exact:true }).fill(title);
  await page.getByLabel("Instructions").fill("Explain why a loop terminates.");
  const tomorrow = new Date(Date.now() + 86_400_000);
  const deadline = new Intl.DateTimeFormat("sv-SE",{ dateStyle:"short", timeStyle:"short", timeZone:"Asia/Kolkata" }).format(tomorrow).replace(" ","T");
  await page.getByLabel(/Deadline/).fill(deadline);
  await page.getByLabel("Maximum marks").fill("20");
  await page.getByLabel(/Attachment/).setInputFiles({ name: "instructions.txt", mimeType: "text/plain", buffer: Buffer.from("Extra notes") });
  await page.getByRole("button",{ name: "Create draft" }).click();
  await expect(page.getByRole("heading",{ name:title })).toBeVisible();
  const facultyUrl = page.url();
  await page.getByRole("button",{ name: "Publish assignment" }).click();
  await expect(page.getByText("Published",{ exact:true })).toBeVisible();
  await signOut(page);

  await signIn(page,"outsider");
  await expect(page.getByRole("link",{ name:title })).toHaveCount(0);
  await openOverview(page);
  await expect(page.getByRole("link",{ name:title })).toHaveCount(0);
  const denied = await page.goto(facultyUrl.replace("role=faculty","role=student"));
  expect(denied?.status()).toBe(404);
  await page.goto("/");
  await signOut(page);

  await signIn(page,"student");
  await openOverview(page);
  const homeAssignment = page.getByRole("listitem").filter({hasText:title});
  await expect(homeAssignment.getByText("Ready to submit",{exact:true})).toBeVisible();
  await page.getByRole("link",{name:"Introduction to Programming · Section A · Term 1"}).click();
  await expect(page.getByRole("heading",{name:"Course assignments"})).toBeVisible();
  await expect(page.getByText(/Fictional Engineering Scheme/)).toBeVisible();
  await page.getByRole("link",{ name:title,exact:true }).click();
  await expect(page.getByRole("heading",{ name:title, exact:true })).toBeVisible();
  const studentUrl = page.url();
  const download = page.waitForEvent("download");
  await page.getByRole("link",{ name:"instructions.txt" }).click();
  expect((await download).suggestedFilename()).toBe("instructions.txt");
  await page.getByLabel("Response").fill("The loop counter reaches the bound.");
  let savedResponse: number | undefined;
  await page.route(studentUrl, async route => {
    const response = await route.fetch();
    await route.abort("connectionreset");
    savedResponse = response.status();
  }, { times: 1 });
  await page.getByRole("button",{ name:"Submit assignment" }).click();
  await expect.poll(() => savedResponse).toBe(200);
  await page.reload();
  await expect(page.getByRole("heading",{ name:"Submitted" })).toBeVisible();
  await signOut(page);

  await signIn(page,"faculty");
  await page.goto(facultyUrl);
  await page.getByLabel("Marks",{ exact:true }).fill("17");
  await page.getByLabel("Feedback").fill("Explain what happens at the boundary.");
  await page.getByRole("button",{ name:"Save grade draft" }).click();
  await expect(page.getByRole("button",{ name:"Publish feedback" })).toBeVisible();
  await signOut(page);

  await signIn(page,"student");
  await openOverview(page);
  await page.getByText(/Submitted and past assignments/).click();
  await expect(homeAssignment.getByText("Submitted",{exact:true})).toBeVisible();
  await page.goto(studentUrl);
  await expect(page.getByText("Feedback has yet to be published.")).toBeVisible();
  await expect(page.getByText("Explain what happens at the boundary.")).toHaveCount(0);
  await signOut(page);

  await signIn(page,"faculty");
  await page.goto(facultyUrl);
  await page.getByRole("button",{ name:"Publish feedback" }).click();
  await expect(page.getByRole("heading",{ name:"Published result · 17/20" })).toBeVisible();
  await page.getByLabel("Marks",{ exact:true }).fill("18");
  await page.getByLabel("Correction reason").fill("Rubric reconciliation");
  await page.getByRole("button",{ name:"Save correction draft" }).click();
  await expect(page.getByRole("button",{ name:"Publish correction" })).toBeVisible();
  await page.getByRole("button",{ name:"Publish correction" }).click();
  await expect(page.getByRole("heading",{ name:"Published result · 18/20" })).toBeVisible();
  await signOut(page);

  await signIn(page,"student");
  await openOverview(page);
  await page.getByText(/Submitted and past assignments/).click();
  await expect(homeAssignment.getByText("Result published",{exact:true})).toBeVisible();
  await page.goto(studentUrl);
  await expect(page.getByRole("heading",{ name:"Published result · 18/20" })).toBeVisible();
  await signOut(page);

  await signIn(page,"hod");
  await openOverview(page);
  const report = page.getByRole("row",{ name:/Electronics and Communication Engineering/ });
  await expect(report).toBeVisible();
  for (let column = 0; column < 3; column++) {
    expect(Number(await report.getByRole("cell").nth(column).innerText())).toBeGreaterThan(0);
  }
  await expect(page.getByRole("row",{ name:/Mechanical Engineering/ })).toHaveCount(0);
});

test("a course notice and enrollment letter request reach the right users", async ({ page }) => {
  const unique = randomUUID().slice(0,8);
  const title = `Course notice ${unique}`;
  const request = `Scholarship application ${unique}`;
  await signIn(page,"faculty");
  await openWorkflow(page,"Notices");
  await expect(page.getByRole("heading",{ name:"Notices", exact:true })).toBeVisible();
  await page.getByRole("textbox",{ name:"Title", exact:true }).fill(title);
  await page.getByLabel("Notice",{ exact:true }).fill("Bring your lab notebook.");
  await expect(page.getByLabel("Title",{ exact:true })).toHaveValue(title);
  await page.getByText("More choices: files, an end date, a draft").click();
  await page.getByLabel(/Save as a draft instead/).check();
  await page.getByRole("button", { name: "Post notice" }).click();
  await expect(page.getByRole("status").filter({hasText:"Saved as a draft."})).toBeVisible();
  const notice = page.getByRole("article").filter({ hasText:title });
  await notice.getByRole("button",{ name:"Publish notice" }).click();
  await expect(notice.getByRole("button",{ name:"Publish notice" })).toHaveCount(0);
  await signOut(page);

  await signIn(page,"outsider");
  await expect(page.getByRole("link",{name:title,exact:true})).toHaveCount(0);
  await page.getByRole("link",{ name:"Notices", exact:true }).click();
  await expect(page.getByRole("heading",{ name:title })).toHaveCount(0);
  await signOut(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page,"student");
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link",{ name:"Skip to content" })).toBeFocused();
  await openOverview(page);
  await page.getByRole("link",{name:title,exact:true}).click();
  await expect(page).toHaveURL(/#notice-/);
  await expect(page.getByRole("heading",{ name:title })).toBeVisible();
  await openWorkflow(page, "Today");
  await openWorkflow(page,"Service requests");
  await page.getByLabel("Purpose and delivery needs").fill(request);
  await page.getByRole("button",{ name:"Submit request" }).click();
  await expect(page.getByText(request)).toBeVisible();
  await signOut(page);

  await signIn(page,"admin");
  await openWorkflow(page,"Service requests");
  const record = page.getByRole("article").filter({ hasText:request });
  await record.getByRole("button",{ name:"Start review" }).click();
  await record.getByLabel("Outcome").fill("Letter is ready at the academic office.");
  await record.getByRole("button",{ name:"Record outcome" }).click();
  await expect(record.getByText("Resolved",{ exact:true })).toBeVisible();
  await signOut(page);

  await signIn(page,"student");
  await openWorkflow(page,"Service requests");
  await expect(record.getByText("Letter is ready at the academic office.")).toBeVisible();
  await signOut(page);

  await signIn(page,"principal");
  await openOverview(page);
  await expect(page.getByRole("heading",{ name:"College activity" })).toBeVisible();
  await expect(page.getByText("Open service requests",{ exact:true })).toBeVisible();
});

// The next test gives the student a second role and takes it back. If it stops half way, the role goes too: the tests after it need Asha as a student only.
test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus || !info.title.startsWith("administrators configure")) return;
  const { Client } = await import("pg"), db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  await db.query(`UPDATE membership SET ended_at=now() WHERE role='hod' AND ended_at IS NULL AND account_id=(SELECT id FROM "user" WHERE email=$1)`, [demoEmail("student")]);
  await db.end();
});
test("administrators configure academic records and manage delegated roles", async ({ page }) => {
  const suffix = randomUUID().slice(0,8);
  await signIn(page,"admin");
  await openWorkflow(page,"College setup");
  const setup = page.getByRole("list",{ name:"Parts of College setup" }), part = async (name: string) => { await openWorkflow(page,"College setup"); await setup.getByRole("link",{ name }).click(); };
  await expect(setup.getByRole("link")).toHaveCount(6);
  await setup.getByRole("link",{ name:"Subjects and terms" }).click();
  await page.getByLabel("Department name").fill(`Engineering ${suffix}`);
  await page.getByRole("button",{ name:"Add department" }).click();
  const department = page.getByRole("combobox",{ name:"Department", exact:true });
  await department.selectOption({ label:`Engineering ${suffix}` });

  await page.getByLabel("Scheme name").fill(`Scheme ${suffix}`);
  await page.getByRole("button",{ name:"Add academic scheme" }).click();
  await page.getByRole("combobox",{ name:"Academic scheme", exact:true }).selectOption({ label:`Scheme ${suffix}` });
  await page.getByLabel("Term name").fill(`Term ${suffix}`);
  await page.getByRole("button",{ name:"Add term" }).click();
  await page.getByRole("combobox",{ name:"Term", exact:true }).selectOption({ label:`Term ${suffix}` });

  await department.selectOption({ label:`Engineering ${suffix}` });
  await page.getByLabel("Course name").fill(`Course ${suffix}`);
  await page.getByRole("button",{ name:"Add course" }).click();
  await page.getByLabel("Section name").fill(`Section ${suffix}`);
  await page.getByRole("button",{ name:"Add section" }).click();
  await page.getByRole("combobox",{ name:"Course", exact:true }).selectOption({ label:`Course ${suffix}` });
  await page.getByRole("combobox",{ name:"Section", exact:true }).selectOption({ label:`Section ${suffix}` });
  await page.getByRole("combobox",{ name:"Term", exact:true }).selectOption({ label:`Term ${suffix}` });
  await page.getByRole("button",{ name:"Add subject to class" }).click();

  // One class at a time: put a student in it, see the name, take the student out again.
  const label = `Course ${suffix} · Section ${suffix} · Term ${suffix}`;
  await part("Classes");
  const add = page.getByRole("region",{ name:"Add a person to a class" });
  await add.getByLabel("Class and subject").selectOption({ label });
  await add.getByLabel("Person").selectOption({ label:"Asha Sen" });
  await add.getByLabel("Joins as").selectOption("student");
  await add.getByRole("button",{ name:"Add to class" }).click();
  await expect(add.getByRole("status")).toHaveText("Saved.");
  await page.getByRole("main").getByLabel("Class and subject").first().selectOption({ label });
  await page.getByRole("button",{ name:"Show people" }).click();
  await expect(page.getByRole("heading",{ name:label })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText:"Asha Sen" })).toBeVisible();
  await page.getByText("Take a student out of this class").click();
  await page.getByRole("combobox",{ name:"Student", exact:true }).selectOption({ label:"Asha Sen" });
  await page.getByRole("button",{ name:"End access" }).click();
  await page.getByRole("dialog",{name:"Review access change"}).getByRole("button",{name:"Confirm change"}).click();
  await page.getByText("Taken out earlier (1)").click();
  await expect(page.getByRole("listitem").filter({ hasText:"Asha Sen" }).getByText("Ended",{ exact:true })).toBeVisible();

  await part("People and roles");
  const rolePerson = page.getByRole("combobox",{ name:"Person", exact:true });
  await rolePerson.selectOption({ label:"Asha Sen" });
  await page.getByRole("combobox",{ name:"Role", exact:true }).first().selectOption("hod");
  await page.getByRole("combobox",{ name:"Department (department head only)", exact:true }).selectOption({ label:`Engineering ${suffix}` });
  await page.getByRole("button",{ name:"Assign role" }).click();
  const review = page.getByRole("dialog",{name:"Review access change"});
  await expect(review).toContainText("Asha Sen");
  await review.getByRole("button",{name:"Cancel"}).click();
  await expect(rolePerson.locator("option:checked")).toHaveText("Asha Sen");
  const grant = page.getByRole("listitem").filter({ hasText:`Asha Sen · Department head · Engineering ${suffix}` });
  await expect(grant).toHaveCount(0);
  await page.getByRole("button",{ name:"Assign role" }).click();
  await page.getByRole("dialog",{name:"Review access change"}).getByRole("button",{name:"Confirm change"}).click();
  await expect(grant).toBeVisible();
  const adminUrl = page.url();
  await signOut(page);
  await signIn(page, "student");
  // The list of workspaces is in the person's own menu; the role in use is written at the top and marked among the roles.
  const account = page.getByRole("dialog", { name: "Your account" }), inUse = page.getByRole("navigation", { name: "Your roles" }).locator('[aria-current="true"]');
  await page.getByRole("button", { name: "Your account" }).click();
  await account.getByRole("combobox", { name: "Workspace" }).selectOption({ label: "Northfield Institute · Fictional demo · Department head" });
  await account.getByRole("button", { name: "Switch", exact: true }).click();
  await expect(inUse).toHaveText("Department head");
  await expect(page.getByRole("banner").getByText("· Department head")).toBeVisible();
  await page.goto("/");
  await expect(inUse).toHaveText("Department head");
  await expect(page.getByRole("banner").getByText("· Department head")).toBeVisible();
  await signOut(page);
  await signIn(page, "admin");
  await page.goto(adminUrl);
  await page.getByText("End one role").click();
  await page.getByLabel("Person and role").selectOption({ label:`Asha Sen · Department head · Engineering ${suffix}` });
  await page.getByRole("button",{ name:"End role" }).click();
  await page.getByRole("dialog",{name:"Review access change"}).getByRole("button",{name:"Confirm change"}).click();
  await page.getByText(/^Roles that have ended/).click();
  await expect(grant.getByText("Ended",{ exact:true })).toBeVisible();
  await signOut(page);
  await signIn(page, "student");
  await expect(page.getByRole("heading", { name: "Good to see you, Asha.", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Your roles" })).toHaveCount(0);
  await page.getByRole("button", { name: "Your account" }).click();
  await expect(account).toBeVisible();
  await expect(account.getByRole("combobox", { name: "Workspace" })).toHaveCount(0);
});

test("the sign-in form observes PostgreSQL-backed throttling", async ({ page, playwright, baseURL }) => {
  const extraHTTPHeaders = testClientHeaders();
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders });
  try {
    // 60 password tries a minute per address (lib/auth.ts): a class on one Wi-Fi shares an address. Each try names another email, because
    // the wait after six wrong passwords on one email (lib/sign-in-lock.ts) is a separate rule and would shut out the demo student.
    const marker = randomUUID().slice(0,8);
    for (let attempt = 0; attempt < 60; attempt++) {
      const response = await api.post("/api/auth/sign-in/email", {
        data: { email: `throttle-${marker}-${attempt}@nexus.example.invalid`, password: "wrong-for-test" },
      });
      expect(response.status()).toBe(401);
    }
    await page.setExtraHTTPHeaders(extraHTTPHeaders);
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name:"Sign in" }).click();
    await expect(page.getByText("Too many attempts. Try again shortly.")).toBeVisible();
  } finally {
    await api.dispose();
  }
});

test("workspace navigation is scoped, keyboard-operable and responsive", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "student");
  const navigation = page.getByRole("navigation", { name: "Campus workflows" });
  await expect(navigation.getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");
  await expect(navigation.getByRole("link", { name: "College setup" })).toHaveCount(0);
  const toggle = page.getByRole("button", { name: "Hide navigation" });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(navigation).toBeHidden();
  await expect(page.getByRole("button", { name: "Show navigation" })).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 390, height: 844 });
  const timetable = navigation.getByRole("link", { name: "Timetable" });
  await expect(timetable).toBeVisible();
  expect(await timetable.evaluate(link => getComputedStyle(link).transitionDuration)).toBe("0s");
  await navigation.getByRole("button", { name: "More" }).click();
  await page.keyboard.press("Escape");
  await openWorkflow(page, "Service requests");
  await expect(page).toHaveURL(/\/requests\?/);
  await expect(navigation.getByRole("button", { name: "More" })).toHaveAttribute("data-current", "true");
  // The menu leads back to Today, so the page does not repeat that link above its name; help and the person's own menu are one tap away.
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Help", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("CLUBVERSE recognition, membership, event and leadership journeys persist", async ({ page }) => {
  const name = `Robotics workshop club ${randomUUID().slice(0,8)}`;
  const title = "Planetary rover workshop";
  const visitDirectory = async () => {
    await openWorkflow(page,"CLUBVERSE");
    await expect(page.getByRole("heading",{ name:"CLUBVERSE",exact:true })).toBeVisible();
  };
  const openClub = async () => {
    await page.getByRole("link",{ name,exact:true }).click();
    await expect(page.getByRole("heading",{ name,exact:true })).toBeVisible();
  };
  const proposal = page.getByRole("article").filter({ has:page.getByRole("heading",{ name,exact:true }) });
  const event = page.getByRole("article").filter({ has:page.getByRole("heading",{ name:title,exact:true }) });
  const transition = async (value: string) => {
    await event.getByRole("combobox",{ name:"Next event status" }).selectOption(value);
    await event.getByRole("button",{ name:"Update event status" }).click();
    await expect(event.locator(".tag")).toHaveText(value.replaceAll("_"," "));
  };

  await signIn(page,"faculty");
  await visitDirectory();
  await page.getByLabel("Club name").fill(name);
  await page.getByRole("textbox",{ name:"Purpose",exact:true }).fill("Build robotic prototypes collaboratively.");
  await page.getByLabel("Membership rules and planned activities").fill("Workshop members attend a safety briefing.");
  await page.getByRole("button",{ name:"Save club draft" }).click();
  await proposal.getByRole("button",{ name:"Submit proposal" }).click();
  await expect(proposal.locator(".tag")).toHaveText("submitted");
  await signOut(page);

  await signIn(page,"admin");
  await visitDirectory();
  await proposal.getByRole("button",{ name:"Start review" }).click();
  await proposal.getByRole("button",{ name:"Record decision" }).click();
  await expect(page.getByRole("link",{ name,exact:true })).toBeVisible();
  await signOut(page);

  await page.setViewportSize({ width:390,height:844 });
  await signIn(page,"student");
  await visitDirectory();
  await page.getByRole("searchbox",{ name:"Search clubs" }).fill(name);
  await page.getByRole("button",{ name:"Apply filters" }).click();
  await openClub();
  await page.getByRole("button",{ name:"Request membership" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Membership · requested")).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await signOut(page);

  await page.setViewportSize({ width:1440,height:900 });
  await signIn(page,"faculty");
  await visitDirectory();
  await openClub();
  const student = page.getByRole("listitem").filter({ hasText:"Asha Sen" });
  await student.getByRole("button",{ name:"Review membership" }).click();
  await expect(student).toContainText("active");
  const stamp = (offset:number) => new Intl.DateTimeFormat("sv-SE",{
    dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata",
  }).format(new Date(Date.now()+offset)).replace(" ","T");
  await page.getByLabel("Event title").fill(title);
  await page.getByLabel("Location").fill("Electronics lab");
  await page.getByLabel(/Starts/).fill(stamp(3600000));
  await page.getByLabel(/Ends/).fill(stamp(7200000));
  await page.getByLabel("Capacity",{ exact:true }).fill("1");
  await page.getByLabel("Requirements and event plan").fill("Bring a laptop.");
  await page.getByRole("button",{ name:"Save event draft" }).click();
  await expect(event.locator(".tag")).toHaveText("draft");
  await expect(event.getByRole("button",{name:"Copy event announcement"})).toHaveCount(0);
  await transition("pending_approval");
  await signOut(page);

  await signIn(page,"admin");
  await visitDirectory();
  await openClub();
  await transition("approved");
  await signOut(page);

  await signIn(page,"faculty");
  await visitDirectory();
  await openClub();
  await transition("published");
  await transition("registration_open");
  const announcement=event.getByRole("region",{name:"Event announcement"});
  await announcement.getByText("Preview message",{exact:true}).click();
  await expect(announcement.getByLabel("Message")).toHaveValue(/Location in the event listing: Electronics lab[\s\S]*Registration is open/);
  await signOut(page);

  await signIn(page,"student");
  await visitDirectory();
  await openClub();
  await expect(page.getByRole("heading",{ name:"Member area" })).toBeVisible();
  await expect(page.getByRole("heading",{ name:"Organizer console" })).toHaveCount(0);
  await expect(event.getByRole("button",{name:"Copy event announcement"})).toHaveCount(0);
  await event.getByRole("button",{ name:"Register for event" }).click();
  await expect(event.getByText("Registered · participation unverified")).toBeVisible();
  await signOut(page);

  await signIn(page,"faculty");
  await visitDirectory();
  await openClub();
  await expect(event.getByText("1 registered · 0 verified participants")).toBeVisible();
  await transition("registration_closed");
  // Move only this fictional fixture into its scheduled interval without a wall-clock wait.
  await import("../scripts/environment");
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl || !["127.0.0.1","localhost"].includes(new URL(migrationUrl).hostname)) throw new Error("Local test database required.");
  const { Client } = await import("pg");
  const connection = new Client({ connectionString:migrationUrl });
  await connection.connect();
  try {
    const club = new URL(page.url()).pathname.split("/").at(-1);
    await connection.query("UPDATE club_event SET starts_at=now()-interval '1 minute' WHERE club_id=$1 AND title=$2",[club,title]);
  } finally {
    await connection.end();
  }
  await transition("in_progress");
  await event.getByText("Participants and evidence",{ exact:true }).click();
  await event.getByLabel("Attendance evidence").fill("Checked in at the lab.");
  await event.getByRole("button",{ name:"Verify participation" }).click();
  await expect(event.getByText("1 registered · 1 verified participants")).toBeVisible();
  await transition("completed");
  await page.getByRole("combobox",{ name:"Incoming lead" }).selectOption({ label:"Asha Sen" });
  await page.getByLabel("Handover documentation").fill("Keep the approved workshop schedule.");
  await page.getByRole("button",{ name:"Submit handover" }).click();
  await expect(page.getByText("Asha Sen · Awaiting approval")).toBeVisible();
  await signOut(page);

  await signIn(page,"admin");
  await visitDirectory();
  await openClub();
  await page.getByRole("button",{ name:"Approve leadership transfer" }).click();
  await expect(page.getByText("Asha Sen · Approved")).toBeVisible();
  await signOut(page);
  await signIn(page,"student");
  await visitDirectory();
  await openClub();
  await expect(page.getByRole("heading",{ name:"Organizer console" })).toBeVisible();
  await expect(event.getByText("Participation verified")).toBeVisible();
  await expect(page.getByText("Keep the approved workshop schedule.")).toBeVisible();
});

test("AURA event planning confirms a private persisted draft", async ({ page }) => {
  await import("../scripts/environment");
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.DATABASE_URL;
  for (const url of [migrationUrl,runtimeUrl]) {
    if (!url || !["127.0.0.1","localhost"].includes(new URL(url).hostname)) throw new Error("Local test database required.");
  }
  const { Client } = await import("pg");
  const { fixtures } = await import("../scripts/fixtures");
  const { changeClub } = await import("../lib/clubverse");
  const connection = new Client({ connectionString:migrationUrl });
  await connection.connect();
  const name = `AURA planning club ${randomUUID().slice(0,8)}`;
  const title = `Robotics for eighty ${randomUUID().slice(0,8)}`;
  let club: string;
  try {
    const { rows:[faculty] } = await connection.query('SELECT id FROM "user" WHERE email=$1',[demoEmail("faculty")]);
    const { rows:[admin] } = await connection.query('SELECT id FROM "user" WHERE email=$1',[demoEmail("admin")]);
    const founder = { institution:fixtures.institution,account:faculty.id,role:"faculty" as const };
    const reviewer = { institution:fixtures.institution,account:admin.id,role:"admin" as const };
    club=await changeClub(founder,{operation:"draft",name,purpose:"Explore robotics",rules:"Open workshops",joining:"approval",category:"technical",audience:"campus"});
    await changeClub(founder,{operation:"proposal",id:club,revision:0,next:"submitted"});
    await changeClub(reviewer,{operation:"proposal",id:club,revision:1,next:"under_review"});
    await changeClub(reviewer,{operation:"proposal",id:club,revision:2,next:"approved"});
    await signIn(page,"faculty");
    await openWorkflow(page,"CLUBVERSE");
    await page.getByRole("link",{ name,exact:true }).click();
    await page.getByRole("link",{ name:"Plan an event with AURA" }).click();
    await expect(page.getByText("Guided event planning · Deterministic mode")).toBeVisible();
    const stamp = (offset:number) => new Intl.DateTimeFormat("sv-SE",{
      dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata",
    }).format(new Date(Date.now()+offset)).replace(" ","T");
    await page.getByLabel("Event title").fill(title);
    await page.getByLabel("Location").fill("Workshop room");
    await page.getByLabel(/Starts/).fill(stamp(3600000));
    await page.getByLabel(/Ends/).fill(stamp(7200000));
    await page.getByLabel("Capacity",{ exact:true }).fill("80");
    await page.getByLabel("Requirements and event plan").fill("Reserve tables and check safety equipment.");
    await page.getByRole("button",{ name:"Review event plan" }).click();
    // Other open previews can be listed on the same page, so act on this plan's card only.
    const plan=page.getByRole("article").filter({has:page.getByRole("heading",{name:title,exact:true})}).first();
    await expect(plan.getByText("Awaiting your confirmation",{ exact:true })).toBeVisible();
    expect((await connection.query("SELECT 1 FROM club_event WHERE institution_id=$1 AND club_id=$2",[fixtures.institution,club])).rowCount).toBe(0);
    await plan.getByRole("button",{ name:"Confirm and save event draft" }).click();
    const link=plan.getByRole("link",{ name:"Open saved event draft",exact:true });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/clubverse/${club}\\?`));
    const event=page.getByRole("article").filter({has:page.getByRole("heading",{name:title,exact:true})});
    await expect(event.locator(".tag")).toHaveText("draft");
    await expect(event.getByText(/Capacity 80/)).toBeVisible();
  } finally {
    await connection.end(); // the app pool (runtime) is shared by every test in this worker; leave it open
  }
});


test("course workspaces require the current offering roster", async ({page}) => {
  const {fixtures} = await import("../scripts/fixtures");
  await signIn(page,"outsider");
  await page.setViewportSize({width:390,height:844});
  await openOverview(page);
  const course = page.getByRole("link",{name:"Introduction to Programming · Section B · Term 1"});
  await course.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading",{name:"Course assignments"})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  const forged = await page.goto(`/courses/${fixtures.offering}?institution=${fixtures.institution}&role=student`);
  expect(forged?.status()).toBe(404);
});

test("student overview uses responsive layout, keyboard navigation and reduced motion",async ({page})=>{
  await page.emulateMedia({reducedMotion:"reduce",colorScheme:"dark"});
  await signIn(page,"student");
  await expect(page.getByRole("heading",{name:"Good to see you, Asha."})).toBeVisible();
  await openOverview(page);
  const shortcut = page.getByRole("navigation",{name:"Academic summary"}).getByRole("link",{name:/Assignments to do/});
  await shortcut.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#student-assignments$/);
  await expect(page.getByRole("region",{name:"My assignments"})).toBeFocused();
  const intro = page.getByRole("heading",{level:1});
  expect(await intro.evaluate(node=>getComputedStyle(node.parentElement!).animationName)).toBe("none");
  const summary = page.getByRole("navigation",{name:"Academic summary"});
  expect(await summary.evaluate(node=>getComputedStyle(node).colorScheme)).toBe("dark");
  for (const width of [360,390,768,1024,1440]) {
    await page.setViewportSize({width,height:900});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  }
  await page.getByRole("link",{name:"Open AURA activity"}).click();
  await expect(page.getByRole("heading",{name:"AURA activity"})).toBeVisible();
});

test("an unrelated institution receives the empty priority and a keyboard course shortcut", async ({ page }) => {
  await signIn(page, "tenant");
  await openOverview(page);
  const priority = page.getByRole("region", { name: "Assignments", exact:true });
  await expect(priority.getByText("No assignments yet")).toBeVisible();
  await priority.getByRole("link", { name: "See my courses" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "My courses" })).toBeFocused();
});

test("Student overview links to the most recently released feedback", async ({ page }) => {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl || !["127.0.0.1", "localhost"].includes(new URL(migrationUrl).hostname)) {
    throw new Error("Local test database required.");
  }
  const { Client } = await import("pg");
  const { fixtures } = await import("../scripts/fixtures");
  const client = new Client({ connectionString: migrationUrl });
  const oldest = randomUUID(), latest = randomUUID();
  const submissions = [randomUUID(), randomUUID()];
  await client.connect();
  try {
    await client.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$3,$2,'Earlier deadline','Fictional',now()-interval '4 days',10,now()-interval '8 days'),
             ($1,$4,$2,'Latest released feedback','Fictional',now()-interval '3 days',10,now()-interval '8 days')`,
      [fixtures.otherInstitution, fixtures.offering, oldest, latest]);
    await client.query(`INSERT INTO submission (institution_id,id,assignment_id,student_id,body,submitted_at,request_id)
      SELECT $1,v.id,v.assignment_id,u.id,'Fictional',now()-interval '5 days',gen_random_uuid()
      FROM "user" u CROSS JOIN (VALUES ($3::uuid,$5::uuid),($4::uuid,$6::uuid)) v(id,assignment_id) WHERE u.email=$2`,
      [fixtures.otherInstitution, demoEmail("tenant"), ...submissions, oldest, latest]);
    await client.query(`INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at)
      VALUES ($1,$2,1,7,'Earlier released result',now()-interval '2 days'),
             ($1,$3,1,8,'Latest released result',now()-interval '1 day'),
             ($1,$2,2,9,'Private correction draft',NULL)`, [fixtures.otherInstitution,...submissions]);

    await signIn(page, "tenant");
    await openOverview(page);
    const priority = page.getByRole("region", {name:"Feedback is ready", exact:true});
    await expect(priority).toContainText("Latest released feedback");
    await expect(page.getByRole("link", {name:/Marked and returned/})).toHaveAttribute("href", new RegExp(latest));
    await priority.getByRole("link", {name:"Latest released feedback"}).click();
    await expect(page.getByRole("heading", {name:"Published result · 8/10"})).toBeVisible();
    await expect(page.getByText("Private correction draft")).toHaveCount(0);
  } finally {
    await client.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id=ANY($2::uuid[])", [fixtures.otherInstitution, submissions]);
    await client.query("DELETE FROM submission WHERE institution_id=$1 AND id=ANY($2::uuid[])", [fixtures.otherInstitution, submissions]);
    await client.query("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", [fixtures.otherInstitution, [oldest, latest]]);
    await client.end();
  }
});

test("student home says which part did not load, fails as a page without the day itself, and recovers",async ({page})=>{
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl || !["127.0.0.1","localhost"].includes(new URL(migrationUrl).hostname)) {
    throw new Error("Local test database required.");
  }
  const {Client} = await import("pg");
  const lock = new Client({connectionString:migrationUrl});
  await signIn(page,"student");
  const home = page.getByRole("heading",{name:"Good to see you, Asha."});
  await expect(home).toBeVisible();
  await lock.connect();
  try {
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE assignment IN ACCESS EXCLUSIVE MODE");
    await page.reload({waitUntil:"commit"});
    // The work list cannot be read: the class, the menu and the rest stay, and that part says so (lib/part-failure.ts).
    await expect(page.getByText(/We could not load .*your assignments.* just now/)).toBeVisible({timeout:20000});
    await expect(home).toBeVisible();
    await expect(page.locator("#home-main")).toBeVisible();
    await lock.query("ROLLBACK");
    await page.getByRole("link",{name:"Try again"}).click();
    await expect(home).toBeVisible();
    await expect(page.getByText(/We could not load/)).toHaveCount(0);
    // Without the classes there is no home to show.
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE class_session IN ACCESS EXCLUSIVE MODE");
    await page.reload({waitUntil:"commit"});
    await expect(page.getByRole("heading",{name:"This page didn’t load"})).toBeVisible({timeout:20000});
  } finally {
    await lock.query("ROLLBACK").finally(()=>lock.end());
  }
  await page.getByRole("button",{name:"Try again"}).click();
  await expect(home).toBeVisible();
});
