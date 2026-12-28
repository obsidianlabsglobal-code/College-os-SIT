import assert from "node:assert/strict";
import { test } from "node:test";
import { aheadWait, TOUCH_WAIT_MS } from "../lib/open-ahead";

const at = (path: string) => new URL(path, "https://college.example.invalid");
const press = (to: string, more: Partial<Parameters<typeof aheadWait>[0]> = {}) => aheadWait({ here: at("/?institution=a&role=student"), to: at(to), target: "", download: false, touch: false, still: false, plain: true, online: true, ...more });

test("a press on a page's link asks for that page at once; a finger that may be scrolling waits a moment", () => {
  assert.equal(press("/timetable?institution=a&role=student"), 0);
  assert.equal(press("/timetable?institution=a&role=student", { touch: true, still: true }), 0, "the bar at the bottom does not scroll");
  assert.equal(press("/timetable?institution=a&role=student", { touch: true }), TOUCH_WAIT_MS);
});

test("nothing is asked for ahead when the person saves data, has a very slow line or no signal", () => {
  for (const connection of [{ saveData: true }, { effectiveType: "2g" }, { effectiveType: "slow-2g" }, { saveData: true, effectiveType: "4g" }]) assert.equal(press("/notices", { connection }), null, JSON.stringify(connection));
  assert.equal(press("/notices", { online: false }), null);
  for (const effectiveType of ["3g", "4g"]) assert.equal(press("/notices", { connection: { saveData: false, effectiveType } }), 0, effectiveType);
});

test("only pages this app opens in this tab: no files, sign-in, other sites, new tabs or the page that is open", () => {
  for (const to of ["/files/a", "/api/push", "/login", "/join/student", "/marks/export?x=1", "/learning/plan.ics", "https://elsewhere.example.invalid/notices", "/?institution=a&role=student#today"]) assert.equal(press(to), null, to);
  assert.equal(press("/notices", { target: "_blank" }), null);
  assert.equal(press("/notices", { download: true }), null);
  assert.equal(press("/notices", { plain: false }), null, "with Control held it opens a new tab");
});
