# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: dec2.rehearsal.ts >> Dec 2 fictional campus day >> 8. Student sees the results
- Location: tests/demo/dec2.rehearsal.ts:287:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('link', { name: 'You were selected for ECE XI', exact: true })
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByRole('link', { name: 'You were selected for ECE XI', exact: true }) with timeout 5000ms
  - waiting for getByRole('link', { name: 'You were selected for ECE XI', exact: true })

```

```yaml
- link "Skip to content":
  - /url: "#main"
- banner:
  - link "NEXUS College OS":
    - /url: /?institution=10000000-0000-4000-8000-000000000001&role=student
  - text: Northfield Institute · Fictional demo · Student
  - search:
    - searchbox "Search College OS"
  - text: Appearance
  - combobox "Appearance":
    - option "System" [selected]
    - option "Light"
    - option "Dark"
  - text: Asha Sen
  - button "Sign out"
- complementary:
  - navigation "Campus workflows":
    - link "Today":
      - /url: /?institution=10000000-0000-4000-8000-000000000001&role=student
    - link "Transport":
      - /url: /transport?institution=10000000-0000-4000-8000-000000000001&role=student
    - link "Timetable":
      - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student
    - link "AURA":
      - /url: /aura?institution=10000000-0000-4000-8000-000000000001&role=student
    - button "More"
- main:
  - complementary "Install College OS":
    - text: Get NEXUS as an app for alerts and one-tap access.
    - link "How to install":
      - /url: /get-app
    - button "Not now"
  - paragraph: Your campus at a glance
  - heading "Good to see you, Asha." [level=1]
  - paragraph: Monday, 30 November · Student workspace
  - button "Focus mode"
  - link "My timetable":
    - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student
  - status
  - region "Next class":
    - heading "Next class" [level=2]
    - link "Introduction to Programming":
      - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student&day=2026-12-01&view=day&session=d0000000-0000-4000-8000-000000000011#class-details
    - paragraph:
      - time: 1 Dec, 1:46 am
      - text: · Room 101
  - region "Feedback is ready":
    - heading "Feedback is ready" [level=2]
    - link "Lab 2 · Sorting algorithms":
      - /url: /assignments/d0000000-0000-4000-8000-000000000021?institution=10000000-0000-4000-8000-000000000001&role=student
    - paragraph: Introduction to Programming
  - group "Attendance this semester":
    - link "100.0% Attendance this semester":
      - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student#attendance
      - strong: 100.0%
      - text: Attendance this semester
    - link "0 Subjects below the planning target":
      - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student#attendance
      - strong: "0"
      - text: Subjects below the planning target
  - region "Today's classes":
    - heading "Today’s classes" [level=2]
    - link "Day view":
      - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student&day=2026-11-30&view=day
    - list:
      - listitem:
        - time: 8:46 pm
        - link "Introduction to Programming":
          - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student&day=2026-11-30&view=day&session=d0000000-0000-4000-8000-000000000010#class-details
        - paragraph: Room 101 · Attendance recorded
    - text: Asia/Kolkata
  - navigation "Academic summary":
    - heading "At a glance" [level=2]
    - link "0 Open assignments":
      - /url: "#student-assignments"
      - strong: "0"
      - text: Open assignments
    - link "2 Published results":
      - /url: /assignments/d0000000-0000-4000-8000-000000000021?institution=10000000-0000-4000-8000-000000000001&role=student
      - strong: "2"
      - text: Published results
    - link "2 Open opportunities":
      - /url: /opportunities?institution=10000000-0000-4000-8000-000000000001&role=student
      - strong: "2"
      - text: Open opportunities
  - region "My assignments":
    - heading "My assignments" [level=2]
    - paragraph: Open assignments are ordered by deadline.
    - paragraph: No assignments awaiting submission.
    - group: Submitted and past assignments (3)
  - region "My courses":
    - heading "My courses" [level=2]
    - list:
      - listitem:
        - link "Fictional Transport Lab · Fictional EEE A · Term 1":
          - /url: /courses/97000000-0000-4000-8000-000000000004?institution=10000000-0000-4000-8000-000000000001&role=student
      - listitem:
        - link "Introduction to Programming · Section A · Term 1":
          - /url: /courses/70000000-0000-4000-8000-000000000001?institution=10000000-0000-4000-8000-000000000001&role=student
  - region "Attendance":
    - heading "Attendance" [level=2]
    - paragraph: Present marks divided by classes with a recorded mark. Official eligibility follows institutional policy.
    - figure "100.0% 1/1":
      - 'img "Recorded attendance: 1 of 1, 100.0%"'
    - list:
      - listitem: Introduction to Programming 1/1 · 100.0%
    - link "Attendance details and what-if":
      - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student#attendance
  - region "AURA assistant":
    - heading "AURA assistant" [level=2]
    - paragraph: Ask about your timetable, attendance or published feedback. Answers use your college records.
    - button "Ask AURA"
    - link "Open AURA activity":
      - /url: /aura?institution=10000000-0000-4000-8000-000000000001&role=student
  - region "For you":
    - heading "For you" [level=2]
    - paragraph: 2 unread · prepared automatically from current records
    - list:
      - listitem:
        - 'link "Attendance correction accepted: Introduction to Programming · 30 Nov 2026, 08:46 PM"':
          - /url: /timetable?institution=10000000-0000-4000-8000-000000000001&role=student#corrections
        - paragraph:
          - time: 30 Nov, 11:48 pm
        - group:
          - button "Mark read"
      - listitem:
        - 'link "Result published: Lab 2 · Sorting algorithms"':
          - /url: /assignments/d0000000-0000-4000-8000-000000000021?institution=10000000-0000-4000-8000-000000000001&role=student
        - paragraph:
          - time: 30 Nov, 11:48 pm
        - group:
          - button "Mark read"
  - region "Campus notices":
    - heading "Campus notices" [level=2]
    - list:
      - listitem:
        - link "Internal assessment circular":
          - /url: /notices?institution=10000000-0000-4000-8000-000000000001&role=student&filter=published#notice-d0000000-0000-4000-8000-000000000081
        - paragraph: Institution
    - link "View all campus notices":
      - /url: /notices?institution=10000000-0000-4000-8000-000000000001&role=student
  - navigation "Campus services":
    - link "Discover communities":
      - /url: /clubverse?institution=10000000-0000-4000-8000-000000000001&role=student
    - link "Request an enrollment letter":
      - /url: /requests?institution=10000000-0000-4000-8000-000000000001&role=student
- alert
```

# Test source

```ts
  194 |     await expect(drive.getByRole("status")).toHaveText("Saved to My applications.");
  195 |     await page.goto(at("student", "/careers"));
  196 |     const application = page.getByRole("article", { name: "Graduate engineer · campus drive" });
  197 |     await application.getByText("Mark as submitted").click();
  198 |     await application.getByLabel("Final statement").fill("I built a fictional line-following robot in the ECE lab.");
  199 |     await application.getByRole("button", { name: "Submit application" }).click();
  200 |     await expect(application.locator(".tag")).toHaveText("Submitted");
  201 |     await page.goto(at("student", "/facilities"));
  202 |     const booking = page.getByRole("region", { name: "Request a room or lab" });
  203 |     await booking.getByLabel("Room or lab").selectOption({ label: "ECE Lab 2" });
  204 |     await booking.getByLabel("Purpose").fill("Robot build");
  205 |     await booking.getByLabel("People expected").fill("4");
  206 |     await booking.getByLabel("Supervising teacher").selectOption({ label: "Riya Rao" });
  207 |     await booking.locator("input[name=start]").fill(tomorrowEvening);
  208 |     await booking.getByRole("button", { name: "Request booking" }).click();
  209 |     await expect(page.getByRole("article", { name: "ECE Lab 2 · Robot build" }).locator(".tag")).toHaveText("Requested");
  210 |     await page.goto(at("student", "/"));
  211 |     await openWorkflow(page, "Service requests");
  212 |     await page.getByLabel("Purpose and delivery needs").fill("Bonafide letter for a bank account");
  213 |     await page.getByRole("button", { name: "Submit request" }).click();
  214 |     await expect(page.getByText("Bonafide letter for a bank account")).toBeVisible();
  215 | 
  216 | 
  217 |   });
  218 | 
  219 |   // covers: FC-001, FC-011, FC-012
  220 |   test("5. Teacher grades and publishes Lab 2", async ({}, testInfo) => {
  221 |     const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
  222 |     // 5. Teacher grades and publishes Lab 2
  223 |     await signIn(page, "faculty");
  224 |     await page.goto(at("faculty", "/"));
  225 |     await expect(page.getByText("2 submissions awaiting evaluation").first()).toBeVisible();
  226 |     await shot("05-faculty-home");
  227 |     await page.goto(at("faculty", "/grading"));
  228 |     await page.getByRole("link", { name: "Evaluate submission by Asha Sen for Lab 2 · Sorting algorithms" }).click();
  229 |     await page.getByLabel("Marks", { exact: true }).fill("17");
  230 |     await page.getByLabel("Feedback").fill("Correct merge step; explain the stability property.");
  231 |     await page.getByRole("button", { name: "Save grade draft" }).click();
  232 |     await expect(page.getByText("Draft awaiting publication", { exact: true })).toBeVisible();
  233 |     const draftViewer = await browser.newPage({ baseURL: demoBaseURL, viewport: page.viewportSize()! });
  234 |     try {
  235 |       await signIn(draftViewer, "student");
  236 |       await draftViewer.goto(at("student", "/assignments/d0000000-0000-4000-8000-000000000021"));
  237 |       await expect(draftViewer.getByText("Correct merge step; explain the stability property.")).toHaveCount(0);
  238 |       await expect(draftViewer.getByText(/17\/20/)).toHaveCount(0);
  239 |     } finally { await draftViewer.close(); }
  240 |     await page.getByRole("button", { name: "Publish feedback" }).click();
  241 |     await expect(page.getByText("Published result · 17/20")).toBeVisible();
  242 | 
  243 | 
  244 |   });
  245 | 
  246 |   // covers: SA-021, SP-004, DH-012
  247 |   test("6. Teacher decides the correction and the trial, and tags Lab 2 with CO1", async () => {
  248 |     // 6. Teacher decides the correction and the trial, and tags Lab 2 with CO1
  249 |     await page.goto(at("faculty", "/timetable") + "#corrections");
  250 |     const item = page.getByRole("region", { name: "Attendance correction requests" }).getByRole("listitem").filter({ hasText: "I was present and signed late" });
  251 |     await item.getByLabel("Decision").selectOption("accept");
  252 |     await item.getByLabel("Reason").fill("Register signature verified");
  253 |     await item.getByRole("button", { name: "Record decision" }).click();
  254 |     await expect(page.getByText("I was present and signed late")).toHaveCount(0);
  255 |     await page.goto(at("faculty", "/sports"));
  256 |     const team = page.getByRole("article", { name: "ECE XI", exact: true });
  257 |     await team.getByText("Decide trial: Asha Sen").click();
  258 |     await team.getByLabel("Reason").fill("Quick and composed");
  259 |     await team.getByRole("button", { name: "Record decision" }).click();
  260 |     await expect(team).toContainText("Squad: Asha Sen");
  261 |     await page.goto(at("faculty", "/outcomes"));
  262 |     const lab2 = page.getByRole("article", { name: "Lab 2 · Sorting algorithms" });
  263 |     await lab2.getByRole("button", { name: "Tag CO1" }).click();
  264 |     await expect(lab2.getByRole("button", { name: "Untag CO1" })).toBeVisible();
  265 | 
  266 | 
  267 |   });
  268 | 
  269 |   // covers: DH-012
  270 |   test("7. HOD approves CO2 and reads attainment", async ({}, testInfo) => {
  271 |     const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
  272 |     // 7. HOD approves CO2 and reads attainment
  273 |     await signIn(page, "hod");
  274 |     await page.goto(at("hod", "/outcomes"));
  275 |     const co2 = page.getByRole("article", { name: "Introduction to Programming CO2" });
  276 |     await co2.getByLabel("Reason").fill("Measurable");
  277 |     await co2.getByRole("button", { name: "Record decision" }).click();
  278 |     await expect(co2.locator(".tag")).toHaveText("Approved");
  279 |     await page.goto(at("hod", "/outcomes") + `&offering=${f.offering}`);
  280 |     await expect(page.getByRole("table", { name: "Course outcome attainment" }).getByRole("row", { name: /^CO1 1 1 100 3$/ })).toBeVisible();
  281 |     await shot("07-hod-outcomes");
  282 | 
  283 | 
  284 |   });
  285 | 
  286 |   // covers: FC-012, SA-021, SP-007
  287 |   test("8. Student sees the results", async ({}, testInfo) => {
  288 |     const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
  289 |     // 8. Student sees the results
  290 |     await signIn(page, "student");
  291 |     await page.goto(at("student", "/"));
  292 |     await expect(page.getByRole("link", { name: "Result published: Lab 2 · Sorting algorithms", exact: true })).toBeVisible();
  293 |     await expect(page.getByRole("link", { name: /Attendance correction accepted:/ })).toBeVisible();
> 294 |     await expect(page.getByRole("link", { name: "You were selected for ECE XI", exact: true })).toBeVisible();
      |                                                                                                 ^ Error: expect(locator).toBeVisible() failed
  295 |     await page.goto(at("student", "/assignments/d0000000-0000-4000-8000-000000000021"));
  296 |     await expect(page.getByText("Correct merge step; explain the stability property.", { exact: true })).toBeVisible();
  297 |     await page.goto(at("student", "/sports"));
  298 |     await expect(page.getByRole("article", { name: "ECE XI", exact: true })).toContainText("Selected · Quick and composed");
  299 |     await expect(page.getByRole("table", { name: "Standings for Inter-department Football 2026" }).getByRole("row", { name: /^ECE XI 1 1 0 0 2 1 3$/ })).toBeVisible();
  300 |     await page.goto(at("student", "/"));
  301 |     await page.getByRole("region", { name: /Today.s classes/ }).getByRole("link", { name: "Introduction to Programming" }).first().click();
  302 |     await expect(page.locator("#class-details").getByText("Your attendance: present")).toBeVisible();
  303 |     await expect(page.getByRole("region", { name: "Attendance corrections", exact: true }).getByText("Decision: Register signature verified")).toBeVisible();
  304 |     await page.goto(at("student", "/history"));
  305 |     await expect(page.getByText("Lab 2 · Sorting algorithms").first()).toBeVisible();
  306 |     await shot("08-student-results");
  307 | 
  308 | 
  309 |   });
  310 | 
  311 |   // covers: AD-010
  312 |   test("9. Office queue", async () => {
  313 |     // 9. Office queue
  314 |     await signIn(page, "admin");
  315 |     await page.goto(at("admin", "/"));
  316 |     await openWorkflow(page, "Service requests");
  317 |     const record = page.getByRole("article").filter({ hasText: "Bonafide letter for a bank account" });
  318 |     await record.getByRole("button", { name: "Start review" }).click();
  319 |     await record.getByLabel("Outcome").fill("Letter is ready at the academic office.");
  320 |     await record.getByRole("button", { name: "Record outcome" }).click();
  321 |     await expect(record.getByText("Resolved", { exact: true })).toBeVisible();
  322 | 
  323 | 
  324 |   });
  325 | 
  326 |   // covers: AD-011, AD-012
  327 |   test("10. Certificate and public verification", async ({}, info) => {
  328 |     // 10. Certificate and public verification
  329 |     await page.goto(at("admin", "/certificates"));
  330 |     await page.locator("select[name=student]").selectOption({ label: "Asha Sen" });
  331 |     await page.getByRole("button", { name: "Prepare draft" }).click();
  332 |     const cert = page.getByRole("article", { name: "Bonafide (enrollment) for Asha Sen" }).first();
  333 |     await cert.getByRole("button", { name: "Issue certificate" }).click();
  334 |     await page.getByRole("dialog", { name: "Issue certificate" }).getByRole("button", { name: "Issue" }).click();
  335 |     const code = (await cert.getByText(/Verification code/).textContent())!.match(/[0-9A-F]{12}/)![0];
  336 |     const publicContext = await browser.newContext({ baseURL: demoBaseURL, viewport: page.viewportSize()! });
  337 |     try {
  338 |       const visitor = await publicContext.newPage();
  339 |       await visitor.goto(`/verify?code=${code}`);
  340 |       const result = visitor.getByRole("region", { name: "Verification result" });
  341 |       await expect(result.getByRole("heading", { name: "Valid certificate" })).toBeVisible();
  342 |       await expect(result).toContainText("Bonafide (enrollment) certificate issued by Northfield Institute · Fictional demo");
  343 |       await expect(result).toContainText("A. S.");
  344 |       await expect(result).toContainText(/on \d{2} [A-Z][a-z]{2} \d{4} to/);
  345 |       await expect(visitor.getByText("Asha Sen", { exact: false })).toHaveCount(0);
  346 |       expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  347 |       await visitor.screenshot({ path: info.outputPath("public-certificate-verification.png"), fullPage: true });
  348 |     } finally { await publicContext.close(); }
  349 | 
  350 | 
  351 |   });
  352 | 
  353 |   // covers: CR-002, CR-032
  354 |   test("11. Placement outcome", async () => {
  355 |     // 11. Placement outcome
  356 |     await page.goto(at("admin", "/careers"));
  357 |     const applicant = page.getByRole("article", { name: "Asha Sen · Graduate engineer · campus drive" });
  358 |     await applicant.getByLabel("Note").fill("Interview on Monday");
  359 |     await applicant.getByRole("button", { name: "Record outcome" }).click();
  360 |     await expect(applicant.locator(".tag")).toHaveText("Shortlisted");
  361 |     await applicant.getByLabel("Outcome").selectOption({ label: "Offer recorded" });
  362 |     await applicant.getByLabel("Note").fill("Offer letter issued");
  363 |     await applicant.getByRole("button", { name: "Record outcome" }).click();
  364 |     await expect(applicant.locator(".tag")).toHaveText("Offer recorded");
  365 | 
  366 | 
  367 |   });
  368 | 
  369 |   // covers: OP-002
  370 |   test("12. Lab booking approval", async () => {
  371 |     // 12. Lab booking approval
  372 |     await page.goto(at("admin", "/facilities"));
  373 |     const request = page.getByRole("article", { name: "ECE Lab 2 · Robot build" });
  374 |     await request.getByLabel("Reason").fill("Lab assistant on duty");
  375 |     await request.getByRole("button", { name: "Record decision" }).click();
  376 |     await expect(request.locator(".tag")).toHaveText("Approved");
  377 | 
  378 | 
  379 |   });
  380 | 
  381 |   // covers: LE-001, LE-004, LE-018
  382 |   test("13. Principal", async ({}, testInfo) => {
  383 |     const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, caret: "initial" });
  384 |     // 13. Principal
  385 |     await signIn(page, "principal");
  386 |     await page.goto(at("principal", "/"));
  387 |     for (const heading of ["Departments compared", "Academic progress by cohort", "Campus operations", "Room use · next 7 days", "Quality indicators"]) {
  388 |       await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  389 |     }
  390 |     const quality = page.getByRole("region", { name: "Quality indicator table" });
  391 |     await expect(quality.getByRole("columnheader", { name: "Definition", exact: true })).toBeVisible();
  392 |     await expect(quality.getByRole("columnheader", { name: "Limitation", exact: true })).toBeVisible();
  393 |     await shot("13-principal");
  394 |     await page.goto(at("principal", "/decisions"));
```