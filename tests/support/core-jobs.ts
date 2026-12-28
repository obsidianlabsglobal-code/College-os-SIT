import "../../scripts/environment";
import { randomBytes, randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../../scripts/fixtures";

// What the keyboard test and the no-signal test share: signing in, the records a page needs so that its form is there, and filling a form in.
// Forms and boxes are found by their field names, which the server reads, and not by the words around them, which may change.

export const at = (path: string, role: string) => { const u = new URL(path, "http://x"); u.searchParams.set("institution", f.institution); u.searchParams.set("role", role); return u.pathname + u.search; };

/** Signs in without the sign-in page, which has tests of its own. Each person comes from an address of their own, so the sign-in limit is not met. */
export async function signInAs(page: Page, person: string) {
  const [a, b, c] = randomBytes(3);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` });
  await page.context().clearCookies();
  const answer = await page.request.post("/api/auth/sign-in/email", { data: { email: demoEmail(person), password: demoPassword }, headers: { origin: "http://127.0.0.1:3000", "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` } });
  expect(answer.status(), `${person} signs in`).toBe(200);
}

/** Fictional records around the ten core pages; `clear` takes back these and what the tests made. */
export async function coreRecords() {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Use a local fictional migration database.");
  const db = new Client({ connectionString: url }), tag = randomUUID().slice(0, 6), i = f.institution, session = randomUUID(), room = randomUUID(), bus = randomUUID(), joiner = `core-${tag}`;
  await db.connect();
  const person = async (alias: string) => (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  const faculty = await person("faculty"), student = await person("student");
  await db.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, room, `Core ${tag}`]);
  await db.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()-interval '10 minutes',now()+interval '45 minutes','[)'),'published',1,$5,now())`, [i, session, f.offering, f.section, faculty, room]);
  await db.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,$2,$1||'@nexus.example.invalid',true)`, [joiner, `Kiran Fictional ${tag}`]);
  await db.query("INSERT INTO signup_request(institution_id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,$4,1,$5,$6)", [i, joiner, `Kiran Fictional ${tag}`, `4QX25ZX${String(parseInt(tag, 16) % 1000).padStart(3, "0")}`, f.section, f.term]);
  await db.query("INSERT INTO transport_bus(institution_id,id,code,area) VALUES ($1,$2,$3,'Fictional North')", [i, bus, `C${tag}`]);
  await db.query("INSERT INTO transport_bus_stop(institution_id,bus_id,stop_order,label,pickup_time) VALUES ($1,$2,1,'First Gate','07:10'),($1,$2,2,'Second Cross','07:20')", [i, bus]);
  const count = async (sql: string, values: unknown[] = []) => Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${sql}`, [i, ...values])).rows[0].n);
  return { tag, session, joiner, bus, student, faculty, count,
    async clear() {
      const mine = `%${tag}%`;
      await db.query("DELETE FROM class_attendance_mark WHERE session_id=$1", [session]);
      await db.query("DELETE FROM class_attendance_revision WHERE session_id=$1", [session]);
      await db.query("DELETE FROM class_session WHERE id=$1", [session]);
      await db.query("DELETE FROM campus_resource WHERE id=$1", [room]);
      await db.query("DELETE FROM transport_bus_change WHERE institution_id=$1 AND to_bus=$2", [i, bus]);
      await db.query("DELETE FROM transport_bus_rider WHERE bus_id=$1", [bus]);
      await db.query("DELETE FROM transport_bus_stop WHERE bus_id=$1", [bus]);
      await db.query("DELETE FROM transport_bus WHERE id=$1", [bus]);
      await db.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id IN (SELECT id FROM internal_assessment WHERE institution_id=$1 AND name LIKE $2)", [i, mine]);
      await db.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND name LIKE $2", [i, mine]);
      await db.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id IN (SELECT id FROM notice WHERE institution_id=$1 AND title LIKE $2)", [i, mine]);
      await db.query("DELETE FROM notice WHERE institution_id=$1 AND title LIKE $2", [i, mine]);
      await db.query("DELETE FROM service_request WHERE institution_id=$1 AND description LIKE $2", [i, mine]);
      await db.query("DELETE FROM staff_leave WHERE institution_id=$1 AND reason LIKE $2", [i, mine]);
      await db.query("DELETE FROM signup_request WHERE account_id=$1", [joiner]);
      for (const table of ["person_detail", "roster", "membership"]) await db.query(`DELETE FROM ${table} WHERE account_id=$1`, [joiner]);
      await db.query("DELETE FROM notification WHERE recipient_id=$1", [joiner]);
      await db.query("DELETE FROM audit_event WHERE actor_id=$1 OR subject_id=$1", [joiner]);
      await db.query('DELETE FROM "user" WHERE id=$1', [joiner]);
      await db.end();
    } };
}
export type CoreRecords = Awaited<ReturnType<typeof coreRecords>>;

/** The page answers to presses: its menu button waits for the scripts too. A key pressed before that is lost, for a person as well. */
export const scriptsRun = (page: Page) => expect(page.locator(".more-trigger")).toBeEnabled();

/** The form with this operation, with the groups around it opened and its boxes ready. */
export async function formOf(page: Page, selector: string): Promise<Locator> {
  const form = page.locator("main form").filter({ has: page.locator(selector) }).first();
  await expect(form).toBeAttached();
  await form.evaluate(el => { for (let at = el.closest("details"); at; at = at.parentElement?.closest("details") ?? null) at.open = true; });
  await expect(form.locator("fieldset.form-fields").first()).toBeEnabled();
  return form;
}

/** Types something sensible into every box that a person must fill in. */
export async function fillForm(form: Locator, words: string) {
  for (const box of await form.locator("input[required], textarea[required], select[required]").all()) {
    if (!await box.isVisible()) continue;
    const kind = await box.evaluate(el => el.tagName === "INPUT" ? (el as HTMLInputElement).type : el.tagName.toLowerCase());
    if (kind === "select") await box.evaluate((el: HTMLSelectElement) => { if (!el.value) el.value = [...el.options].find(o => o.value && !o.disabled)!.value; el.dispatchEvent(new Event("change", { bubbles: true })); });
    else if (["date", "time", "datetime-local", "number"].includes(kind) && await box.inputValue()) continue; // the page's own suggestion
    else if (kind === "date") await box.fill(new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10));
    else if (kind === "datetime-local") await box.fill(new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 16));
    else if (kind === "time") await box.fill("10:00");
    else if (kind === "number") await box.fill("25");
    else if (kind === "checkbox") await box.check();
    else await box.fill(words);
  }
}
/** Everything a person put into the form, by box. */
export const valuesOf = (form: Locator) => form.evaluate((el: HTMLFormElement) => [...el.querySelectorAll<HTMLInputElement>("input:not([type=hidden]), textarea, select")].map(x => [x.name, x.type === "checkbox" || x.type === "radio" ? String(x.checked) : x.value]));
