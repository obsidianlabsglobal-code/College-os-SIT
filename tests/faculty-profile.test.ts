import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { dataCopy } from "../lib/data-copy";
import { addWork, changeWork, readOrcid, removeWork, saveProfile, teacherList, teacherProfile } from "../lib/faculty-profile";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// A teacher's own profile: who reads it, who writes it, and what is refused. Made-up people and numbers.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>(), i = f.institution, tag = randomUUID().slice(0, 6);
const as = (alias: string, role: Scope["role"], institution: string = i): Scope => ({ institution, account: id.get(alias)!, role });
const details = { designation: "Assistant Professor", department: f.department, specialisation: "Power systems", highest_qualification: "M.Tech", further_qualifications: "", joined_on: "2019-07-01", orcid: "", seen: 0 };
const paper = { kind: "journal", title: `Quiet motors ${tag}`, place: "Fictional Letters", year: "2025", month: "3", link: "10.5555/quiet.1" };
const clear = async () => {
  for (const table of ["faculty_work_item", "faculty_profile"]) await owner.query(`DELETE FROM ${table} WHERE account_id=ANY($1)`, [[...id.values()]]);
  await owner.query("DELETE FROM form_send WHERE operation='teacher-work'");
};
before(async () => {
  for (const alias of ["faculty", "replacement", "hod", "student", "admin", "principal"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  await clear();
});
after(async () => { await clear(); await Promise.all([db.end(), owner.end()]); });

test("an ORCID iD is taken only when its last digit fits the others", () => {
  assert.equal(readOrcid("0000-0002-1825-0097"), "0000-0002-1825-0097");
  assert.equal(readOrcid(" https://orcid.org/0000-0002-1694-233x "), "0000-0002-1694-233X", "an address, and an X");
  assert.equal(readOrcid("0000000218250097"), "0000-0002-1825-0097");
  for (const wrong of ["0000-0002-1825-0098", "0000-0002-1825-0907", "0000-0002-1825-009", "0000-0002-1825-009X", "X000-0002-1825-0097", "https://example.com/0000-0002-1825-0097", "", "abcd"]) assert.equal(readOrcid(wrong), null, wrong);
});

test("only the teacher writes, once per press, and an old page changes nothing", async () => {
  const me = as("faculty", "faculty");
  for (const who of [as("hod", "hod"), as("principal", "principal"), as("admin", "admin"), as("student", "student")]) {
    await assert.rejects(saveProfile(who, details), /Only a teacher can do this/, who.role);
    await assert.rejects(addWork(who, paper), /Only a teacher can do this/, who.role);
  }
  for (const who of [as("student", "faculty"), as("faculty", "faculty", f.otherInstitution)]) await assert.rejects(saveProfile(who, { ...details, department: "" }), /out of date/, "a role they do not hold");
  assert.equal((await owner.query("SELECT 1 FROM faculty_profile")).rowCount, 0);

  assert.equal((await teacherProfile(me))!.details.revision, 0);
  // The same press twice at the same moment saves once and answers both.
  await Promise.all([saveProfile(me, details), saveProfile(me, details)]);
  let mine = (await teacherProfile(me))!;
  assert.deepEqual([mine.details.revision, mine.details.designation, mine.department, mine.details.joined_on, mine.details.orcid], [1, "Assistant Professor", mine.departments[0], "2019-07-01", null]);
  await saveProfile(me, { ...details, designation: "Associate Professor", orcid: "0000-0002-1825-0097", seen: 1 });
  await assert.rejects(saveProfile(me, { ...details, designation: "Lecturer", seen: 1 }), /Nothing was saved/);
  await assert.rejects(saveProfile(me, { ...details, designation: "Lecturer", seen: 0 }), /Nothing was saved/);
  mine = (await teacherProfile(me))!;
  assert.deepEqual([mine.details.revision, mine.details.designation, mine.details.orcid], [2, "Associate Professor", "0000-0002-1825-0097"]);

  const now = { ...details, seen: 2 };
  await assert.rejects(saveProfile(me, { ...now, orcid: "0000-0002-1825-0098" }), /wrong digit/);
  await assert.rejects(saveProfile(me, { ...now, joined_on: "2099-01-01" }), /cannot be in the future/);
  await assert.rejects(saveProfile(me, { ...now, joined_on: "last June" }), /Choose the day/);
  await assert.rejects(saveProfile(me, { ...now, department: randomUUID() }), /from the list/);
  const { rows: [abroad] } = await owner.query<{ id: string }>("SELECT id FROM department d WHERE institution_id=$1 AND NOT EXISTS (SELECT 1 FROM department h WHERE h.institution_id=$2 AND h.id=d.id) LIMIT 1", [f.otherInstitution, i]);
  if (abroad) await assert.rejects(saveProfile(me, { ...now, department: abroad.id }), /from the list/, "another college's department");
  assert.equal((await teacherProfile(me))!.details.revision, 2);
});

test("papers and other work: added once, checked, changed and removed by their own teacher only", async () => {
  const me = as("faculty", "faculty"), other = as("replacement", "faculty"), key = randomUUID();
  const [a, b] = await Promise.all([addWork(me, paper, key), addWork(me, paper, key)]);
  assert.equal(a, b, "one press, stored once");
  await assert.rejects(addWork(me, { ...paper, title: ` ${paper.title.toUpperCase()} ` }), /already on your list/);
  let [item] = (await teacherProfile(me))!.work;
  assert.deepEqual([item.link, item.year, item.month, item.place, item.revision], ["https://doi.org/10.5555/quiet.1", 2025, 3, "Fictional Letters", 1]);

  for (const [change, says] of [[{ title: " " }, /Write the title/], [{ kind: "poem" }, /Choose what it is/], [{ year: "soon" }, /Write the year/], [{ year: "2099" }, /has not come yet/], [{ month: "13" }, /./],
    [{ link: "http://example.com/x" }, /https:/], [{ link: "javascript:alert(1)" }, /https:/], [{ link: "https://a:b@example.com" }, /https:/]] as const) await assert.rejects(addWork(me, { ...paper, title: "Another", ...change }), says, JSON.stringify(change));
  const today = (await teacherProfile(me))!.today, [year, month] = today.split("-").map(Number);
  if (month < 12) await assert.rejects(addWork(me, { ...paper, title: "Next month", year, month: month + 1 }), /month has not come yet/);
  assert.equal((await teacherProfile(me))!.work.length, 1);

  await assert.rejects(changeWork(other, { ...paper, title: "Mine now", item: item.id, seen: 1 }), /out of date/);
  await assert.rejects(removeWork(other, { item: item.id, seen: 1 }), /out of date/);
  await assert.rejects(removeWork(as("faculty", "faculty", f.otherInstitution), { item: item.id, seen: 1 }), /out of date/);
  await assert.rejects(removeWork(as("hod", "hod"), { item: item.id, seen: 1 }), /Only a teacher/);
  const change = { ...paper, title: "Quieter motors", link: "https://example.com/paper", month: "", item: item.id, seen: 1 };
  await Promise.all([changeWork(me, change), changeWork(me, change)]);
  [item] = (await teacherProfile(me))!.work;
  assert.deepEqual([item.title, item.link, item.month, item.revision], ["Quieter motors", "https://example.com/paper", null, 2]);
  await assert.rejects(changeWork(me, { ...change, title: "From an old page" }), /out of date/);
  await assert.rejects(removeWork(me, { item: item.id, seen: 1 }), /out of date/, "an old page removes nothing");
  await removeWork(me, { item: item.id, seen: 2 });
  await assert.rejects(removeWork(me, { item: item.id, seen: 2 }), /out of date/);
  assert.equal((await teacherProfile(me))!.work.length, 0);

  // The log says what happened, never the words.
  const { rows } = await owner.query<{ line: string; action: string }>("SELECT to_jsonb(e)::text AS line,action FROM audit_event e WHERE institution_id=$1 AND actor_id=$2 AND action LIKE 'teacher_profile.%'", [i, me.account]);
  assert.deepEqual(new Set(rows.map(r => r.action)), new Set(["teacher_profile.saved", "teacher_profile.work_added", "teacher_profile.work_changed", "teacher_profile.work_removed"]));
  assert.equal(rows.filter(r => r.action === "teacher_profile.saved").length, 2, "a second press writes no second line");
  assert.ok(rows.every(r => !/motors|Professor|example\.com/i.test(r.line)));
});

test("read by the teacher, a head of a department they teach in or chose, and the principal", async () => {
  const me = id.get("faculty")!, second = id.get("replacement")!;
  for (const [who, mine] of [[as("faculty", "faculty"), true], [as("hod", "hod"), false], [as("principal", "principal"), false]] as const) {
    const seen = (await teacherProfile(who, me))!;
    assert.deepEqual([seen.name, seen.mine], ["Riya Rao", mine]);
    assert.equal(seen.choices.length > 0, mine, "only the teacher gets the form's lists");
  }
  for (const who of [as("replacement", "faculty"), as("admin", "admin"), as("student", "student"), as("admin", "principal"), as("student", "hod"), as("principal", "principal", f.otherInstitution)]) assert.equal(await teacherProfile(who, me), null, who.role);
  assert.equal(await teacherProfile(as("principal", "principal"), id.get("student")!), null);

  const names = async (who: Scope) => (await teacherList(who)).map(t => t.teacher);
  for (const who of [as("faculty", "faculty"), as("admin", "admin"), as("student", "student"), as("admin", "principal"), as("faculty", "hod")]) assert.deepEqual(await names(who), [], who.role);
  assert.ok((await names(as("principal", "principal"))).includes(second));
  assert.ok((await names(as("hod", "hod"))).includes(me) && !(await names(as("hod", "hod"))).includes(second));
  assert.equal(await teacherProfile(as("hod", "hod"), second), null);
  // Choosing the department on one's own profile opens it to that head, and choosing another closes it again.
  await saveProfile(as("replacement", "faculty"), { ...details, department: f.department });
  assert.ok((await names(as("hod", "hod"))).includes(second) && await teacherProfile(as("hod", "hod"), second));
  await saveProfile(as("replacement", "faculty"), { ...details, department: f.otherDepartment, seen: 1 });
  assert.equal(await teacherProfile(as("hod", "hod"), second), null);

  const line = (await teacherList(as("principal", "principal"))).find(t => t.teacher === second)!;
  assert.deepEqual(line.filled, ["designation", "department", "specialisation", "qualifications", "joining date"]);
  assert.doesNotMatch(JSON.stringify(Object.keys(line)), /score|rank|percent/);
  const list = await teacherList(as("principal", "principal"));
  assert.deepEqual(list.map(t => t.name), list.map(t => t.name).toSorted((a, b) => a.localeCompare(b)), "by name, never by who filled in most");
});

test("the teacher's own data copy holds the profile and the list", async () => {
  const me = as("replacement", "faculty");
  await addWork(me, { ...paper, title: `Copied ${tag}` });
  const copy = JSON.stringify((await dataCopy(me)).parts.filter(p => /teacher profile|other work/.test(p.title)));
  assert.match(copy, /Assistant Professor/);
  assert.match(copy, new RegExp(`Copied ${tag}`));
});
