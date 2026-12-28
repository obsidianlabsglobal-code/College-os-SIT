// covers: ID-004, SA-001, SA-005, SA-006, SA-008, SA-009, FC-004, FC-005, AI-003
import "../scripts/environment";
import { expect,test,type Page } from "@playwright/test";
import { openOverview, openWorkflow } from "./workspace-navigation";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail,demoPassword,fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page:Page,person:string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) {
    await signOut(page);
  }
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("admin publishes a timetable and faculty posts a corrected attendance record",async ({page},testInfo)=>{
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1","localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const room = randomUUID(), assignment = randomUUID();
  const roomName = "Electronics Lab 2";
  const db = new Client({connectionString:url});
  await db.connect();
  await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')",[f.institution,room,roomName]);
  // Due soonest: Today lists only the first few things, and other tests leave work that is due later.
  await db.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,'Signals lab worksheet','Fictional test record',now()+interval '2 hours',10,now()-interval '1 hour')`, [f.institution,assignment,f.offering]);
  await db.end();
  try {
    const octet = parseInt(room.slice(0,2),16);
    await page.setExtraHTTPHeaders({"x-forwarded-for":`198.19.173.${octet}`});
    const localDate = (offset:number)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Kolkata",dateStyle:"short"})
      .format(new Date(Date.now()+offset*86400000));
    const course = "Introduction to Programming";
    const path = (role:string,day:string,session="") => `/timetable?institution=${f.institution}&role=${role}&day=${day}${session}`;
    await signIn(page,"admin");
    await openWorkflow(page,"Timetable");
    const policy = page.locator("details").filter({has:page.locator("summary").filter({hasText:course+" · Section A · Term 1"})}).first();
    await policy.locator("summary").click();
    await policy.getByLabel("Target percentage").fill("80");
    await policy.getByLabel("Policy reference").fill("Fictional handbook");
    await policy.getByRole("button",{name:"Save planning target"}).click();
    await expect(policy.locator("summary")).toContainText("80%");
    const draft = async (day:string) => {
      const form = page.getByRole("heading",{name:"Draft a weekly series in a room"}).locator("..");
      await form.getByLabel("Course and instructor").selectOption({label:`${course} · Section A · Term 1 · Riya Rao`});
      await form.getByLabel("Room").selectOption(room);
      await form.getByLabel("First start").fill(`${day}T10:00`);
      await form.getByLabel("First end").fill(`${day}T11:00`);
      await form.getByRole("button",{name:"Create class draft"}).click();
      await expect(page.getByRole("button",{name:"Publish series"})).toBeVisible();
      const session = new URL(page.url()).searchParams.get("session");
      expect(session).toBeTruthy();
      await page.getByRole("button",{name:"Publish series"}).click();
      await expect(page.getByRole("button",{name:"Publish series"})).toHaveCount(0);
      return `&session=${session}`;
    };
    const historical = localDate(-2);
    const future = localDate(2);
    const oldSession = await draft(historical);
    await draft(future);
    await signIn(page,"student");
    await page.setViewportSize({width:390,height:844});
    await openOverview(page);
    const next = page.getByRole("region",{name:"Next class",exact:true});
    await expect(next).toBeVisible();
    await expect(next.getByRole("link",{name:course})).toBeVisible();
    const coursework = page.getByRole("region",{name:"Due next",exact:true});
    const control = coursework.getByRole("link",{name:"Signals lab worksheet"});
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeInViewport();
    const quickCheck = await page.evaluate(()=>{
      const control = document.querySelector('[aria-labelledby="next-coursework"] a')?.getBoundingClientRect();
      const bar = document.querySelector('.app-sidebar')?.getBoundingClientRect();
      return Boolean(control && bar && control.height >= 44);
    });
    expect(quickCheck).toBe(true);
    await page.screenshot({path:testInfo.outputPath("student-next-class-and-due-work.png")});
    await page.getByRole("button",{name:"Focus mode"}).press("Enter");
    await expect(next).toBeVisible();
    await expect(coursework).toBeVisible();
    await expect(next.getByText(roomName,{exact:false})).toBeVisible();
    await next.getByRole("link",{name:course}).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading",{name:`${course} class`})).toBeVisible();
    await expect(page.getByRole("region",{name:`${course} class`})).toBeFocused();
    await expect(page.getByRole("heading",{name:"Take class attendance"})).toHaveCount(0);

    await signIn(page,"faculty");
    await page.goto(path("faculty",historical,oldSession));
    const everyone = page.getByText("Find a name, or mark everyone",{exact:true}), review = page.getByRole("button",{name:"Review",exact:true});
    await everyone.click();
    await page.getByRole("button",{name:"Mark everyone absent"}).click();
    await review.click();
    await page.getByRole("dialog").getByRole("button",{name:/^Save 0 present, \d+ absent$/}).click();
    await expect(page.getByRole("heading",{name:"Attendance saved"})).toBeVisible();
    await page.getByRole("link",{name:"Correct a mark"}).click();
    await everyone.click();
    await page.getByRole("button",{name:"Mark everyone present"}).click();
    await review.click();
    await page.getByLabel("Correction reason").fill("Verified the laboratory register");
    await page.getByRole("button",{name:"Save correction"}).click();
    await expect(page.getByRole("heading",{name:"Attendance saved"})).toBeVisible();
    await expect(page.getByText("Attendance recorded",{exact:true}).last()).toBeVisible();

    await signIn(page,"student");
    await page.goto(path("student",historical,oldSession));
    await expect(page.getByText("Your attendance: present")).toBeVisible();
    const summary = page.getByRole("region",{name:"My attendance"});
    await expect(summary.getByText(/^Official so far: 1 of 1 class attended · 100\.0%/)).toBeVisible();
    await expect(summary.getByRole("img",{name:new RegExp(`^${course} attendance: 1 of 1, 100\\.0%`)})).toBeVisible();
    const recorded = await summary.locator("li").first().getByText(/^Official so far:/).textContent();
    await expect(summary.getByText("College minimum for the exam").first()).toBeVisible();
    await expect(summary.getByText("Planning target 80% · Fictional handbook")).toBeVisible();
    await summary.getByText("Try your own what-if").first().click();
    await summary.getByRole("spinbutton",{name:"Classes left this term",exact:true}).first().fill("5");
    await summary.getByRole("spinbutton",{name:"Classes you might miss",exact:true}).first().fill("5");
    await expect(summary.getByRole("slider",{name:/^Drag to try a number of missed classes/}).first()).toHaveValue("5");
    await expect(summary.getByText(/^Projection: if you miss 5 of 5 classes/).first()).toBeVisible();
    await expect(summary.getByText(recorded!,{exact:true})).toBeVisible();

    await page.goto(`/aura?institution=${f.institution}&role=student`);
    const ask=page.getByLabel("Ask AURA");
    await ask.fill("When is my next class?");
    await ask.press("Enter");
    const nextAnswer=page.getByRole("listitem",{name:"Request: When is my next class?"}).first();
    await expect(nextAnswer.getByText("Model calls 0 · Tool operations 1")).toBeVisible();
    await expect(nextAnswer.getByText(new RegExp(roomName))).toBeVisible();
    await nextAnswer.getByRole("link",{name:course}).click();
    await expect(page.getByRole("heading",{name:course+" class"})).toBeVisible();
    await page.goto(`/aura?institution=${f.institution}&role=student`);
    await ask.fill("What's my attendance percentage?");
    await ask.press("Enter");
    const response=page.getByRole("listitem",{name:"Request: What's my attendance percentage?"}).first();
    const source=response.getByRole("link",{name:new RegExp(course+".*100.0%")});
    await expect(source).toBeVisible();
    await source.click();
    await expect(page.getByRole("heading",{name:"Timetable",exact:true})).toBeVisible();
    await page.goto(path("student",historical,oldSession));
    await page.getByRole("link",{name:"Week view",exact:true}).click();
    const week = page.getByRole("list",{name:"Week calendar by day"});
    await expect(week.locator(":scope > li")).toHaveCount(7);
    await expect(page.getByRole("region",{name:"Class schedule"}).getByRole("link",{name:course}).first()).toBeVisible();
    await week.locator(":scope > li").first().getByRole("link").first().press("Enter");
    await expect(page).toHaveURL(new RegExp("day="+historical+"&view=day"));
    expect(new URL(page.url()).searchParams.get("session")).toBe(oldSession.split("=")[1]);
    await page.getByRole("link",{name:"Week view",exact:true}).press("Enter");
    await expect(page).toHaveURL(new RegExp("day="+historical+"&view=week"));
    expect(new URL(page.url()).searchParams.get("session")).toBe(oldSession.split("=")[1]);
    await page.getByRole("link",{name:"My attendance",exact:true}).press("Enter");
    await expect(summary).toBeFocused();
    await page.goto(path("student",historical,oldSession));

    await page.emulateMedia({reducedMotion:"reduce"});
    for (const width of [320,360,390,768,1024,1440]) {
      await page.setViewportSize({width,height:900});
      const overflow = await page.evaluate(()=>({
        width:document.documentElement.scrollWidth,
        // Name the widest elements past the viewport so a failure says what to fix.
        culprits:[...document.querySelectorAll("body *")].map(el=>({el,r:el.getBoundingClientRect()}))
          .filter(({r})=>r.right>window.innerWidth+0.5).sort((a,b)=>b.r.right-a.r.right).slice(0,6)
          .map(({el,r})=>`${el.tagName.toLowerCase()}${el.id?"#"+el.id:""}.${String(el.className).split(" ").join(".")} right=${Math.round(r.right)} w=${Math.round(r.width)} "${(el.textContent??"").trim().slice(0,60)}"`),
      }));
      expect(overflow.width,`timetable at ${width} px overflows: ${overflow.culprits.join(" | ")}`).toBe(width);
      if (process.env.NEXUS_ACADEMIC_SCREENSHOTS) {
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.screenshot({path:`${process.env.NEXUS_ACADEMIC_SCREENSHOTS}/timetable-${width}.png`,fullPage:true});
      }
    }

    await signIn(page,"outsider");
    expect((await page.goto(path("student",historical,oldSession)))?.status()).toBe(404);
    expect((await page.goto(path("faculty",historical,oldSession)))?.status()).toBe(404);
  } finally {
    const cleanup = new Client({connectionString:url});
    await cleanup.connect();
    try {
      await cleanup.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2",[f.institution,assignment]);
      const args = [f.institution,room];
      await cleanup.query(`DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id IN
        (SELECT id FROM class_session WHERE institution_id=$1 AND room_id=$2)`,args);
      await cleanup.query(`DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id IN
        (SELECT id FROM class_session WHERE institution_id=$1 AND room_id=$2)`,args);
      await cleanup.query("DELETE FROM class_session WHERE institution_id=$1 AND room_id=$2",args);
      await cleanup.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2",args);
    } finally {
      await cleanup.end();
    }
  }
});

// covers: SA-001, SA-011
test("missed work stays visible on Today and links to the overdue list", async ({ page }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost","127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const db = new Client({ connectionString: url });
  const id = randomUUID(), title = "Digital logic " + id.slice(0, 8);
  await db.connect();
  try {
    await db.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$2,$3,$4,'Fictional test record',now()-interval '1 day',10,now()-interval '2 days')`, [f.institution,id,f.offering,title]);
    await page.setExtraHTTPHeaders({"x-forwarded-for":"198.19.171.14"});
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signIn(page,"student");
    await openOverview(page);
    const card = page.locator('[aria-labelledby="next-coursework"]');
    const missed = card.getByRole("link",{name:/Review \d+ missed assignment/});
    for (const width of [320,390,1366]) {
      await page.setViewportSize({width,height:width===1366?768:844});
      await expect(missed).toBeVisible();
      await expect(card).not.toContainText("You’re caught up");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({path:info.outputPath(`missed-${width}.png`)});
    }
    await missed.focus();
    await expect(missed).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#todo-overdue$/);
    await expect(page.locator("#todo-overdue").getByRole("link",{name:title})).toBeVisible();
  } finally {
    await db.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2",[f.institution,id]);
    await db.end();
  }
});
