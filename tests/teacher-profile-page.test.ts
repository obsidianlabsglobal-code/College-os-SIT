// The page itself, drawn for real people with a real session: the teacher's own, the head's and the principal's list and one opened profile,
// and "not found" for everybody else. The menu around it is left out. One transaction that is rolled back; made-up people.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, before, test } from "node:test";
import { Writable } from "node:stream";
import type { ReactElement, ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { outcomeOf, person, signInAs, Stage, formOf, type Person } from "./support/act";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) })", shortCircuit: true } : next(url, context) });
const stage = new Stage(), who: Record<string, Person> = {};
let routed: <T>(run: () => Promise<T>) => Promise<T>;
before(async () => {
  await stage.open(["session"]);
  const { routeDatabase } = await import("../lib/db"), pool = stage.pool();
  routed = run => routeDatabase(pool, run);
  for (const alias of ["faculty", "replacement", "hod", "principal", "admin", "student"]) who[alias] = await person(stage, demoEmail(alias));
});
after(async () => { signInAs(null); await stage.close(); await (await import("../lib/db")).db.end(); });

const draw = (node: ReactNode) => new Promise<string>((resolve, reject) => {
  let html = "";
  const out = new Writable({ write(chunk, _, next) { html += chunk; next(); }, final(next) { resolve(html); next(); } });
  const { pipe } = renderToPipeableStream(node, { onAllReady: () => pipe(out), onError: reject });
});
/** What the page shows inside the menu, or how it answered instead. */
const open = (alias: string, role: string, more: Record<string, string> = {}) => routed(async () => {
  signInAs(who[alias]);
  const { default: page } = await import("../app/teacher-profile/page");
  try { return await draw((await page({ searchParams: Promise.resolve({ institution: f.institution, role, ...more }) }) as ReactElement<{ children: ReactNode }>).props.children); }
  catch (error) { const said = outcomeOf(error); if (said.kind === "crashed") throw error; return said.kind; }
});
const send = (fields: Record<string, string>) => routed(async () => {
  signInAs(who.faculty);
  const { teacherProfileAction } = await import("../app/actions/teacher-profile");
  return outcomeOf(await teacherProfileAction({}, formOf({ institution: f.institution, role: "faculty", ...fields })).catch(error => error));
});
const text = (html: string) => html.replace(/<(script|template)\b.*?<\/\1>/gs, "").replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("everybody who may not read it gets not found, also with the address of a real teacher", async () => {
  for (const [alias, role] of [["student", "student"], ["admin", "admin"]] as const) assert.equal(await open(alias, role, { teacher: who.faculty.id }), "missing", role);
  assert.equal(await open("replacement", "faculty", { teacher: who.faculty.id }), "missing", "a colleague");
  assert.equal(await open("hod", "hod", { teacher: who.replacement.id }), "missing", "a teacher of no department of theirs");
  assert.equal(await open("principal", "principal", { teacher: who.student.id }), "missing");
  assert.equal(await open("faculty", "principal"), "missing", "a role they do not hold");
});

test("a teacher with nothing saved sees one next step, who can read it, and no wall of zeros", async () => {
  const html = await open("faculty", "faculty"), said = text(html);
  assert.match(said, /My profile/);
  assert.match(said, /Only you, your head of department and the principal see this\./);
  assert.match(html, /<details[^>]* open=""[^>]*><summary>Add your details/);
  assert.match(said, /Still to add: designation,/);
  assert.match(said, /Academic year 20\d\d-\d\d/);
  assert.doesNotMatch(said, /\b0%|NaN|undefined|null\b/);
  assert.match(html, /type="date"[^>]*name="joined_on"|name="joined_on"[^>]*/);
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map(m => Number(m[1]));
  assert.ok(levels[0] === 1 && levels.every((level, n) => !n || level <= levels[n - 1] + 1), levels.join(" "));
});

test("saving, adding, changing and refusing through the real form, then the head's and the principal's view without any form", async () => {
  assert.deepEqual((await send({ operation: "details", seen: "0", designation: "Assistant Professor", department: f.department, orcid: "0000-0002-1825-0098" })).kind, "refused");
  const saved = await send({ operation: "details", seen: "0", designation: "Assistant Professor", department: f.department, orcid: "0000-0002-1825-0097" });
  assert.equal(saved.kind, "sent");
  assert.match(saved.text, /&done=details$/);
  assert.equal((await send({ operation: "add", kind: "journal", title: "Quiet motors", place: "Fictional Letters", year: "2025", month: "3", link: "10.5555/quiet.1" })).text.split("&").at(-1), "done=add#work");
  assert.match(await open("faculty", "faculty", { done: "add" }), /<details[^>]* open=""[^>]*><summary>Add to your list/, "ready for the next one");
  assert.equal((await send({ operation: "nonsense" })).kind, "refused");

  const own = await open("faculty", "faculty", { done: "details" });
  assert.match(text(own), /Your details are saved\./);
  assert.match(text(own), /Change your details/);
  assert.match(text(own), /Journal paper 1 Quiet motors Fictional Letters, March 2025 DOI 10\.5555\/quiet\.1 Change/);
  const item = /[?&;]item=([0-9a-f-]{36})/.exec(own)![1];
  assert.match(text(await open("faculty", "faculty", { item })), /Change this entry .* Take it off my list/);

  const list = await open("principal", "principal");
  assert.match(text(list), /In order of name\. Each teacher fills in their own profile\./);
  assert.match(text(list), /Riya Rao .*designation, department, ORCID iD.*1 entry/);
  assert.match(list, new RegExp(`href="/teacher-profile\\?institution=${f.institution}&amp;role=principal&amp;teacher=${who.faculty.id}"`));
  assert.doesNotMatch(text(list), /score|rank|points/i);
  assert.match(text(await open("hod", "hod")), /Teachers who teach in your department, or chose it as theirs\..*Riya Rao/);
  for (const [alias, role] of [["hod", "hod"], ["principal", "principal"]] as const) {
    const html = await open(alias, role, { teacher: who.faculty.id, item });
    assert.match(text(html), /Riya Rao .*Only the teacher, their head of department and the principal see this\..*Assistant Professor.*Quiet motors/);
    assert.doesNotMatch(html, /<form|<input|<textarea|item=/, `${role} changes nothing`);
  }
});
