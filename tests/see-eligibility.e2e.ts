// covers: SA-016, SA-007
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

const evidence = "docs/evidence/see-eligibility-2026-12-07";
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string) => `/eligibility?institution=${f.institution}&role=${role}&offering=${f.offering}`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
const sizes = [[390, 844, "phone"], [1366, 768, "laptop"]] as const;
async function both(page: Page, role: string, name: string) {
  for (const [width, height, label] of sizes) {
    await page.setViewportSize({ width, height });
    await page.goto(at(role));
    await fits(page, width);
    await page.screenshot({ path: `${evidence}/${name}-${label}.png`, fullPage: true });
  }
}

test("a student in the condonation band asks, the HOD recommends, the principal approves and the HOD freezes the list", async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
  const [asha, neel, riya, admin] = [await id("student"), await id("outsider"), await id("faculty"), await id("admin")];
  const room = randomUUID(), sessions: string[] = [];
  const clean = async () => {
    for (const table of ["see_eligibility_entry", "see_eligibility_freeze", "attendance_condonation"])
      await db.query(`DELETE FROM ${table} WHERE institution_id=$1 AND offering_id=$2`, [f.institution, f.offering]);
    await db.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id IN (SELECT id FROM internal_assessment WHERE institution_id=$1 AND offering_id=$2)", [f.institution, f.offering]);
    await db.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND offering_id=$2", [f.institution, f.offering]);
    await db.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [f.institution, sessions]);
    await db.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [f.institution, sessions]);
    await db.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, sessions]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
    await db.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'", [f.institution, f.offering, neel]);
  };
  try {
    await clean();
    // Asha: 8 of 10 classes (80%, inside the seeded 75–85% band) and 20 of 30. Neel: 9 of 10 but 10 of 30.
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [f.institution, f.offering, neel]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, room, `E2E room ${room.slice(0, 6)}`]);
    for (let d = 1; d <= 10; d++) {
      const s = randomUUID(); sessions.push(s);
      await db.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
        VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(date_trunc('day',now())-make_interval(days=>$7)+interval '1333 minutes',date_trunc('day',now())-make_interval(days=>$7)+interval '1338 minutes'),'conducted',$8,now())`,
      [f.institution, s, f.offering, f.section, riya, room, d, admin]);
      await db.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, s, riya]);
      await db.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4),($1,$2,1,$5,$6)",
        [f.institution, s, asha, d <= 2 ? "absent" : "present", neel, d === 1 ? "absent" : "present"]);
    }
    const { rows: [ia] } = await db.query(`INSERT INTO internal_assessment (institution_id,offering_id,name,max_marks,created_by,published_by,published_at)
      VALUES ($1,$2,'IA-1',30,$3,$3,now()) RETURNING id`, [f.institution, f.offering, riya]);
    await db.query("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,recorded_by) VALUES ($1,$2,$3,1,20,$5),($1,$2,$4,1,10,$5)", [f.institution, ia.id, asha, neel, riya]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.240.71" });

    await signIn(page, "student");
    await both(page, "student", "e2e-student-band");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText(/attendance is 80%, below the 85% needed but within the 75–85% condonation band/).first()).toBeVisible();
    await page.getByLabel(/Why were you absent/).fill("Fictional: unwell for two days.");
    await page.getByRole("button", { name: "Ask for condonation" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Condonation requested" })).toBeVisible();
    expect((await page.request.get(`/eligibility/export?institution=${f.institution}&role=student&offering=${f.offering}`)).status()).toBe(404);

    await signIn(page, "hod");
    await both(page, "hod", "e2e-hod-review");
    const queue = page.getByRole("region", { name: "Condonation requests" });
    await queue.getByLabel("Decision").selectOption("recommend");
    await queue.getByLabel(/Reason/).fill("Fictional: certificate seen.");
    await queue.getByRole("button", { name: "Save decision" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Recommended." })).toBeVisible();

    await signIn(page, "principal");
    await page.goto(at("principal"));
    await page.getByLabel("Decision").selectOption("approve");
    await page.getByLabel(/Reason/).fill("Fictional: approved.");
    await page.getByRole("button", { name: "Save decision" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Approved." })).toBeVisible();

    await signIn(page, "hod");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(at("hod"));
    await page.goto(`/eligibility?institution=${f.institution}&role=hod&view=short`);
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await expect(page.getByRole("heading", { name: "Students who are short" })).toBeVisible();
      await fits(page, width);
    }
    await expect(page.getByRole("button", { name: "Print list" })).toBeVisible();
    await page.goto(at("hod"));
    const table = page.getByRole("table", { name: /Exam eligibility for/ });
    await expect(table.getByRole("row", { name: /Asha Sen/ })).toContainText("Eligible after condonation");
    await expect(table.getByRole("row", { name: /Neel Das/ })).toContainText("below the 40% needed");
    const download = page.getByRole("link", { name: "Download list (CSV)" });
    await download.focus();
    await expect(download).toBeFocused();
    const csv = await page.request.get(`/eligibility/export?institution=${f.institution}&role=hod&offering=${f.offering}`);
    expect(csv.headers()["cache-control"]).toBe("private, no-store");
    await page.getByRole("button", { name: "Freeze this list" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Freeze" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Frozen." })).toBeVisible();
    await both(page, "hod", "e2e-hod-frozen");

    await signIn(page, "student");
    await both(page, "student", "e2e-student-final");
    await expect(page.getByText("You can sit the exam in Introduction to Programming.")).toBeVisible();
  } finally {
    await clean();
    await db.end();
  }
});
