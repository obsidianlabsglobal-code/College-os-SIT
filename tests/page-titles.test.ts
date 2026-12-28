import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

// "Notices · College OS": tabs, history and screen readers tell pages apart by their title. A title reaches history and screenshots, so only
// these pages may put a record's name in it, and never a person's: a subject, a club, an idea in the lab, a join link, a setup section.
const named = ["app/admin/page.tsx", "app/clubverse/[id]/page.tsx", "app/courses/[id]/page.tsx", "app/innovation/[experiment]/page.tsx", "app/join/[kind]/page.tsx"];
const pages = globSync("app/**/page.tsx").sort();
const fixed = (file: string) => existsSync(file) ? readFileSync(file, "utf8").match(/export const metadata\b[^=]*=\s*\{\s*title:\s*"([^"]+)"/)?.[1] : undefined;
const titleOf = (page: string) => page === "app/page.tsx" ? readFileSync(page, "utf8").match(/title: \{ absolute: "([^"]+) · College OS" \}/)?.[1] : fixed(page) ?? fixed(join(dirname(page), "layout.tsx"));

test("every page has a title of its own", () => {
  assert.ok(pages.length > 140);
  assert.deepEqual(pages.filter(page => !named.includes(page) && !titleOf(page)), []);
  for (const page of named) assert.match(readFileSync(page, "utf8"), /export (async )?function generateMetadata/, page);
  assert.match(readFileSync("app/layout.tsx", "utf8"), /template: "%s · College OS"/);
});

test("no two pages share a title and none repeats the app's name", () => {
  const seen = new Map<string, string>(), twice: string[] = [], wrong: string[] = [];
  for (const page of pages) {
    const title = titleOf(page);
    if (!title) continue;
    if (seen.has(title)) twice.push(`${title}: ${seen.get(title)} and ${page}`);
    seen.set(title, page);
    if (/College OS|NEXUS|[!—]/.test(title) || title.length > 45) wrong.push(`${page}: ${title}`);
  }
  assert.deepEqual([twice, wrong], [[], []]);
});

test("only the listed pages build a title from a record", () => {
  assert.deepEqual(pages.filter(page => /generateMetadata/.test(readFileSync(page, "utf8")) && !named.includes(page)), []);
});
