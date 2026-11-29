// Exercises the research project workspace (milestone outputs, experiment records and verified contributions; registry rows
// for research milestones, experiment documentation and verified contributions). Not run on the build computer: Chromium is blocked there.
import { expect, test, type Page, type Locator } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// A form that changes a record's state can leave the page with its confirmation. Wait for the request to finish, then accept
// the confirmation or, if its form has gone, the absence of any error; later steps check the saved state itself.
async function settled(message: Locator) {
  const page = message.page();
  await page.waitForLoadState("networkidle");
  await expect(async () => {
    if (await message.isVisible()) return;
    const errors = (await page.locator("p.error, [role=alert]").allTextContents()).map(text => text.trim()).filter(text => text && !/^NEXUS/.test(text));
    expect(errors, "no error is shown").toEqual([]);
  }).toPass({ timeout: 8000 });
}

async function open(page: Page, alias: "faculty" | "student", route: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await page.goto(`${route}${route.includes("?") ? "&" : "?"}institution=${f.institution}&role=${alias}`);
}

test("a team member sends an output, records an experiment and a verified contribution, then withdraws consent", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local fixtures required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const project = randomUUID(), milestone = randomUUID(), tag = project.slice(0, 8);
  const title = "Fictional river sampling " + tag, contribution = "Fictional sampling map " + tag;
  const [a, b, c] = randomBytes(3);
  const extraHTTPHeaders = { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` };
  const teacher = await browser.newPage({ baseURL, extraHTTPHeaders, reducedMotion: "reduce" });
  const student = await browser.newPage({ baseURL, extraHTTPHeaders, reducedMotion: "reduce", viewport: { width: 390, height: 844 } });
  try {
    await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state)
      SELECT $1,$2,$3,id,$4,'Fictional summary','approved' FROM "user" WHERE email=$5`, [f.institution, project, f.department, title, demoEmail("faculty")]);
    await owner.query("INSERT INTO research_team(institution_id,project_id,title,capacity) VALUES($1,$2,$3,4)", [f.institution, project, title + " team"]);
    await owner.query(`INSERT INTO research_team_member(institution_id,project_id,student_id) SELECT $1,$2,id FROM "user" WHERE email=$3`,
      [f.institution, project, demoEmail("student")]);
    await owner.query("INSERT INTO research_milestone(institution_id,id,project_id,title,due_on) VALUES($1,$2,$3,'Fictional site survey',current_date+7)",
      [f.institution, milestone, project]);

    // Student: from Careers to the workspace; send an output with a text file.
    await open(student, "student", "/careers");
    await student.getByRole("link", { name: `Open the project workspace for ${title} team` }).click();
    await expect(student.getByRole("heading", { level: 1, name: title })).toBeVisible();
    const survey = student.getByRole("article", { name: "Fictional site survey" });
    await survey.getByText("Send an output").click();
    await survey.getByLabel("What you produced").fill("Fictional survey of four sampling points.");
    await survey.getByLabel(/^File/).setInputFiles({ name: "survey.txt", mimeType: "text/plain", buffer: Buffer.from("fictional survey") });
    await survey.getByRole("button", { name: "Send for review" }).click();
    await expect(survey.getByText("Waiting for review")).toBeVisible();  // the send form closes with its message

    // Student: start an experiment record.
    await student.getByText("Start an experiment record").click();
    const start = student.getByRole("region", { name: "Experiment records" });
    await start.getByLabel("Experiment").fill("Fictional turbidity test " + tag);
    await start.getByLabel("Method").fill("Fictional: settle for one hour");
    await start.getByLabel("Materials").fill("Fictional jars");
    await start.getByLabel("Observations").fill("Fictional: clear after 40 minutes");
    await start.getByLabel("Evidence").fill("Fictional photo series");
    await start.getByRole("button", { name: "Save first revision" }).click();
    await settled(start.getByText("Experiment record started."));

    // Student: send a contribution with consent.
    await student.reload();
    const mine = student.getByRole("region", { name: "My contributions" });
    await mine.getByText("Send a contribution").click();
    await mine.getByLabel("Contribution").fill(contribution);
    await mine.getByLabel("What you did").fill("Fictional: drew the sampling map.");
    await mine.getByRole("checkbox").check();
    await mine.getByRole("button", { name: "Send for verification" }).click();
    await settled(mine.getByText("Contribution sent to the reviewer."));

    // Supervisor: accept the output, revise and lock the experiment, verify the contribution.
    await open(teacher, "faculty", `/research/${project}`);
    const review = teacher.getByRole("article", { name: "Fictional site survey" });
    await review.getByLabel("Decision").selectOption("accept");
    await review.getByRole("button", { name: "Record review" }).click();
    await settled(review.getByText("Review recorded."));
    await teacher.reload();
    const experiment = teacher.getByRole("article", { name: "Fictional turbidity test " + tag });
    await experiment.getByText("Edit as a new revision").click();
    await experiment.getByLabel("Observations").fill("Fictional: clear after 35 minutes");
    await experiment.getByLabel("What changed").fill("Second reading");
    await experiment.getByRole("button", { name: "Save new revision" }).click();
    await settled(experiment.getByText("New revision saved. Earlier revisions are kept."));
    await teacher.reload();
    await experiment.getByRole("button", { name: "Lock revision 2" }).click();
    await teacher.getByRole("dialog").getByRole("button", { name: "Lock revision" }).click();
    await settled(experiment.getByText("Revision locked."));
    const verify = teacher.getByRole("article", { name: contribution });
    await verify.getByLabel("Decision").selectOption("verify");
    await verify.getByRole("button", { name: "Record review" }).click();
    await settled(verify.getByText("Review recorded."));

    // Student: the verified contribution is in the portfolio; withdrawing consent removes it.
    await open(student, "student", "/profile");
    const entry = student.getByText(`Research contribution: ${contribution}`);
    await expect(entry).toBeVisible();
    for (const width of [390, 1366]) for (const page of [student, teacher]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: info.outputPath(`research-workspace-${page === student ? "student" : "faculty"}-${width}.png`) });
    }
    await student.getByRole("button", { name: "Withdraw consent" }).click();
    await student.getByRole("dialog").getByRole("button", { name: "Withdraw consent" }).click();
    await student.reload();
    await expect(student.getByText(`Research contribution: ${contribution}`)).toHaveCount(0);
  } finally {
    await Promise.all([teacher.close(), student.close()]);
    try {
      await owner.query("DELETE FROM research_output WHERE institution_id=$1 AND milestone_id=$2", [f.institution, milestone]);
      await owner.query("DELETE FROM research_experiment_revision WHERE institution_id=$1 AND experiment_id IN (SELECT id FROM research_experiment WHERE institution_id=$1 AND project_id=$2)", [f.institution, project]);
      for (const [table, column] of [["research_experiment", "project_id"], ["research_contribution", "project_id"], ["research_milestone", "project_id"],
        ["research_team_member", "project_id"], ["research_team", "project_id"], ["research_project", "id"]])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND ${column}=$2`, [f.institution, project]);
    } finally { await owner.end(); }
  }
});
