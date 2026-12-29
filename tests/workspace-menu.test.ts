// covers: SL-002, ID-014
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { Role } from "../lib/scope";
import { menuPages, menus, workspaceMenu, type PagePath } from "../lib/workspace-menu";
import { findWorkspacePages } from "../lib/workspace-page-search";

const roles = Object.keys(menus) as Role[];
const all = (role: Role) => [...menus[role].dock, ...menus[role].groups.flatMap(([, pages]) => pages)];

// Every page each role's menu offered before the menu was put into groups (b4bcfd11, "/fees" apart, which needs the fees preview).
const before: Record<Role, string> = {
  student: "/ /transport /timetable /notices /clubverse /requests /opportunities /academics /results /history /learning /materials /activity-points /internships /calendar /catalog /mentoring /guardians /cases /exams /marks /policies /aura /aura/agents /groups /profile /certificates /finance /scholarships /sports /volunteering /careers /facilities /outcomes /search /letters /support /settings /help",
  faculty: "/ /work /timetable /grading /notices /clubverse /materials /activity-points /internships /calendar /catalog /mentoring /guardians /cases /exams /marks /improvement /partnerships /questions /approvals/students /growth /policies /aura /aura/agents /meetings /leave /procurement /sports /volunteering /facilities /outcomes /search /letters /support /settings /transport /help",
  hod: "/ /work /timetable /notices /materials /activity-points /internships /catalog /guardians /cases /exams /marks /improvement /accreditation /partnerships /approvals/students /subjects /growth /policies /meetings /leave /decisions /innovation /procurement /budgets /sports /facilities /outcomes /search /letters /support /settings /help",
  admin: "/ /work /timetable /notices /clubverse /requests /opportunities /admin /automation /audit /materials /activity-points /internships /catalog /mentoring /guardians /cases /exams /improvement /accreditation /partnerships /approvals/students /approvals/staff /subjects /growth /policies /aura/agents /meetings /leave /innovation /indicators /sustainability /certificates /finance /scholarships /procurement /budgets /sports /volunteering /careers /facilities /outcomes /search /letters /support /settings /help",
  principal: "/ /work /timetable /notices /automation /materials /activity-points /internships /catalog /cases /exams /improvement /accreditation /partnerships /growth /policies /aura/agents /meetings /leave /decisions /innovation /indicators /sustainability /finance /scholarships /procurement /budgets /careers /outcomes /search /letters /support /settings /transport /help",
  transport: "/ /transport /cases /notices /aura/agents /support /settings /help",
  driver: "/ /transport /cases /notices /support /settings /help",
};

test("no page a role had is lost, and each page is offered once", () => {
  for (const role of roles) {
    const pages = all(role);
    assert.deepEqual(before[role].split(" ").filter(page => !pages.includes(page as PagePath)), [], `${role}: pages missing from the menu`);
    assert.equal(new Set(pages).size, pages.length, `${role}: a page is listed twice`);
  }
});

test("each role has at most four everyday pages and six named groups, and every page is a real one with plain words", () => {
  for (const role of roles) {
    assert.ok(menus[role].dock.length <= 4 && menus[role].dock[0] === "/", role);
    assert.ok(menus[role].groups.length <= 6, `${role}: ${menus[role].groups.length} groups`);
    for (const [name, pages] of menus[role].groups) assert.ok(name.length <= 24 && pages.length > 0, name);
  }
  const used = new Set(roles.flatMap(all));
  for (const [path, page] of Object.entries(menuPages)) {
    assert.ok(existsSync(`app${path === "/" ? "" : path}/page.tsx`), `${path} has a page`);
    assert.ok(path === "/fees" || used.has(path as PagePath), `${path} is offered to somebody`);
    assert.ok(page.label && page.hint.length <= 60, `${path}: ${page.hint}`);
    assert.doesNotMatch(`${page.label} ${page.hint}`, /[–—!]/, path);
  }
});

test("the office and the HOD are not offered Transport, which refuses them; the fees preview only where it is on", () => {
  assert.ok(!all("admin").includes("/transport") && !all("hod").includes("/transport"));
  const fees = (role: Role, on: boolean) => workspaceMenu(role, "q=1", { fees: on }).groups.some(g => g.items.some(i => i.path === "/fees"));
  assert.equal(fees("student", false), false);
  assert.equal(fees("student", true), true);
  assert.equal(fees("faculty", true), false);
});

test("every group and page can be found by its own words", () => {
  for (const role of roles) {
    const menu = workspaceMenu(role, "institution=x&role=y"), pages = menu.groups.flatMap(g => g.items.map(i => ({ ...i, group: g.name })));
    for (const page of pages) {
      assert.equal(findWorkspacePages(pages, page.label)[0]?.label, page.label, `${role}: ${page.label}`);
      assert.ok(page.href === `${page.path}?institution=x&role=y`);
    }
  }
  assert.match(readFileSync("app/chrome.tsx", "utf8"), /workspaceMenu\(current\.role/);
});

test("a link to one part of the old boards opens the full overview, where that part now is", () => {
  const read = (folder: string) => readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(f => /\.tsx?$/.test(f)).map(f => readFileSync(`${folder}/${f}`, "utf8")).join("\n");
  const code = `${read("lib")}\n${read("app")}`;
  // The home keeps only a teacher's attendance and the list of what needs the person; every other anchor on "/" would open the home and stop there.
  for (const [, anchor] of code.matchAll(/["'`]\/(?:\?[^"'`#]*)?#([\w-]+)/g)) assert.ok(["attendance-workbench", "home-needs"].includes(anchor), anchor);
  const anchors = [...new Set([...code.matchAll(/["'`]\/overview(?:\?[^"'`#]*)?#([\w-]+)["'`]/g)].map(m => m[1]))];
  assert.ok(anchors.length >= 6, anchors.join());
  for (const anchor of anchors) assert.ok(code.includes(`id="${anchor}"`), `#${anchor} is on the full overview`);
});
