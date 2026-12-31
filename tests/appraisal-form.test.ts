// covers: FC-025
// The teacher's appraisal as a browser sees it: the page is drawn, its boxes are filled and sent as they stand to the real action, and what is stored is what was typed.
import "../scripts/environment";
import "./support/css-names";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formOf, person, signInAs, Stage, type Person } from "./support/act";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const stage = new Stage(), who: Record<string, Person> = {}, days = { day: (at: Date) => at.toISOString().slice(0, 10), date: (iso: string) => iso };
let routed: <T>(run: () => Promise<T>) => Promise<T>;
before(async () => {
  await stage.open([]);
  const { routeDatabase } = await import("../lib/db"), pool = stage.pool();
  routed = run => routeDatabase(pool, run);
  for (const alias of ["faculty", "hod", "principal"]) who[alias] = await person(stage, demoEmail(alias));
});
after(async () => { signInAs(null); await stage.close(); await (await import("../lib/db")).db.end(); });

const plain = (text = "") => text.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
/** The boxes of a drawn form with the values they show, as a browser would send them. */
function boxes(html: string) {
  const out: Record<string, string> = {}, of = (tag: string, name: string) => plain(new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]);
  for (const [tag] of html.matchAll(/<input[^>]*>/g)) if (!/type="checkbox"/.test(tag) || / checked=/.test(tag)) out[of(tag, "name")] = / value=/.test(tag) ? of(tag, "value") : /type="checkbox"/.test(tag) ? "on" : "";
  for (const [, tag, text] of html.matchAll(/<textarea([^>]*)>([^<]*)<\/textarea>/g)) out[of(tag, "name")] = plain(text);
  for (const [, tag, options] of html.matchAll(/<select([^>]*)>(.*?)<\/select>/g)) out[of(tag, "name")] = of(/<option[^>]*selected[^>]*>/.exec(options)?.[0] ?? /<option[^>]*>/.exec(options)![0], "value");
  return out;
}
const draw = async (year: number) => routed(async () => {
  const { myAppraisal } = await import("../lib/appraisal"), { Write } = await import("../app/appraisal/write");
  const a = (await myAppraisal({ institution: f.institution, account: who.faculty.id, role: "faculty" }, year))!;
  return { a, html: renderToStaticMarkup(createElement(Write, { a, current: { institution: f.institution, account: who.faculty.id, role: "faculty" }, f: days, over: false })) };
});
const press = async (alias: string, fields: Record<string, string>) => {
  const { appraisalAction } = await import("../app/actions/appraisal");
  signInAs(who[alias]);
  const result = await routed(async () => { try { return { kind: "answer" as const, value: await appraisalAction({}, formOf(fields)) }; } catch (error) { return { kind: "thrown" as const, error }; } });
  return result;
};
const went = (r: Awaited<ReturnType<typeof press>>) => { assert.equal(r.kind, "thrown", JSON.stringify(r)); const digest = (r as { error: { digest?: string } }).error.digest ?? ""; assert.match(digest, /^NEXT_REDIRECT/, String((r as { error: unknown }).error)); return digest; };

test("a teacher fills the page and sends it; next year the unfinished target is carried on from its own page", async () => {
  await stage.owner("INSERT INTO teacher_year_setting (institution_id,is_on,changed_by) VALUES ($1,true,$2)", [f.institution, who.principal.id]);
  const { academicYears } = await import("../lib/appraisal"), { current: year } = await routed(() => academicYears(f.institution));
  const { a, html } = await draw(year - 1);
  assert.ok(a.facts.length >= 10, "the numbers of lib/teaching-year.ts"); for (const x of a.facts) assert.ok(html.includes(`note-${x.key}`), x.key);
  assert.match(html, /1\. What you did this year.*2\. In your own words.*3\. Next two years/s);
  const sent = boxes(html);
  assert.deepEqual([sent.revision, sent["target-title-0"], sent["target-title-1"]], ["0", "", ""]);
  // A number marked wrong without a reason, and a target without a count: said beside those two boxes, nothing stored.
  const wrong = await press("faculty", { ...sent, "wrong-attendance": "on", "target-title-1": "Two papers" });
  assert.deepEqual(wrong.kind === "answer" && wrong.value.fields, { "note-attendance": "Say why this number is wrong.", "target-number-1": "Enter how many." });
  assert.equal((await stage.owner("SELECT 1 FROM teacher_year")).length, 0);
  assert.match(went(await press("faculty", { ...sent, "wrong-attendance": "on", "note-attendance": "Two classes are missing", "target-title-1": "Two papers", "target-number-1": "2", "word-teaching": "Circuits & drives" })), /done=saved/);
  const again = await draw(year - 1), next = boxes(again.html);
  assert.deepEqual([next["word-teaching"], next["note-attendance"], next["wrong-attendance"], next["target-title-0"], next["target-number-0"], next["target-year-0"], next.revision], ["Circuits & drives", "Two classes are missing", "on", "Two papers", "2", String(year), "1"]);
  assert.match(again.html, /Send to your head of department/);
  assert.match(went(await press("faculty", { ...next, send: "yes" })), /done=sent;/);

  const later = await draw(year), now = boxes(later.html);
  assert.match(later.html, /What became of this year&#x27;s targets/);
  const [due] = later.a.past, carry = / name="carry-[^"]*" value="([^"]*)"/.exec(later.html)![1];
  await press("faculty", { ...now, [`done-${due.id}`]: "1", [`carry-${due.id}`]: carry });
  const rows = await stage.owner<{ targets: { title: string; number: number; year: number; from: string }[] }>("SELECT targets FROM teacher_year WHERE year=$1", [year]);
  assert.deepEqual(rows[0].targets.map(t => [t.title, t.number, t.year, t.from]), [["Two papers", 1, year + 1, due.id]]);
  const done = await draw(year); assert.doesNotMatch(done.html, /name="carry-/, "carried on once");
  // Emptying a row removes the target.
  await press("faculty", { ...boxes(done.html), "target-title-0": "", "target-number-0": "" });
  assert.deepEqual((await stage.owner<{ targets: unknown[] }>("SELECT targets FROM teacher_year WHERE year=$1", [year]))[0].targets, []);
});

test("the sheet that is read and printed has the kept numbers, the notes, the targets and who read it", async () => {
  const { openAppraisal } = await import("../lib/appraisal"), { Sheet } = await import("../app/appraisal/sheet");
  const [{ id }] = await stage.owner<{ id: string }>("SELECT id FROM teacher_year WHERE state='sent'");
  assert.match(went(await press("hod", { institution: f.institution, role: "hod", operation: "decide", appraisal: id, revision: "2", decision: "approve" })), /done=with_principal/);
  const a = (await routed(() => openAppraisal({ institution: f.institution, account: who.principal.id, role: "principal" }, id)))!;
  const text = renderToStaticMarkup(createElement(Sheet, { a, college: "Made up college", f: days })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(text, /Made up college .*Riya Rao .*as on \d{4}-05-31.*The teacher says this is wrong: Two classes are missing.*Circuits &amp; drives.*Two papers Papers 2.*Dev Iyer Approved .*Principal Not accepted yet/);
});
