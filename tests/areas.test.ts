import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PageHeader } from "../app/page-header";
import { areaOf, subjectHue } from "../lib/areas";
import { menuPages, type PagePath } from "../lib/workspace-menu";

test("each page belongs to one part of the college, and a page below another belongs with it", () => {
  const of = (path: string) => areaOf(path as PagePath);
  for (const path of Object.keys(menuPages)) assert.ok(of(path), path);
  assert.deepEqual(["/", "/timetable", "/timetable/grid", "/academics", "/results", "/exams", "/transport/buses", "/fees", "/notices", "/clubverse", "/help", "/cases/anti-ragging"].map(of),
    ["today", "classes", "classes", "attendance", "marks", "exams", "bus", "money", "notices", "clubs", "help", "help"]);
  // People, records, reports and settings take the quiet steel; the nearest page above decides, never a page that only starts the same way.
  assert.deepEqual(["/admin", "/admin/students", "/admin/semester", "/settings", "/helpers"].map(of), ["college", "college", "classes", "college", "college"]);
  // Nothing in the list points at a page that is gone.
  for (const [, path] of readFileSync("lib/areas.ts", "utf8").matchAll(/"(\/[a-z/-]+)"/g)) assert.ok(existsSync(`app${path}/page.tsx`) || existsSync(`app${path}`), path);
});

test("a subject keeps its colour however its name is typed, and a term's subjects get several", () => {
  assert.equal(subjectHue("Signals and Systems"), subjectHue("  signals and systems "));
  const term = ["Mathematics 1", "Engineering Physics", "Basic Electronics", "Introduction to Programming", "Engineering Graphics", "Communicative English", "Physics Laboratory", "Circuit Theory"];
  assert.ok(new Set(term.map(subjectHue)).size >= 4);
});

test("a page offers a way back only where the menu does not already have it", () => {
  const draw = (href: string, label: string) => renderToStaticMarkup(createElement(PageHeader, { title: "Internal marks", parent: { href, label } }));
  assert.match(draw("/exams?institution=x", "Examinations"), /aria-label="Breadcrumb".*Examinations/);
  assert.doesNotMatch(draw("/?institution=x&role=student", "Today"), /Breadcrumb|Today/);
});
