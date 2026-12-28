import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import test from "node:test";
import vm from "node:vm";
import { createElement, Suspense, use, type ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";

type OfflineRules = {
  PAGES: string; MAX_PAGES: number; savablePath(path: string): boolean; isSignInPath(path: string): boolean;
  offlineCopy(html: string, savedAt: string | null, locale?: string): string;
};

// public/offline-copy.js is a plain script the service worker imports; run it the same way.
function load(): OfflineRules {
  const self: { nexusOffline?: OfflineRules } = {};
  vm.runInNewContext(readFileSync(new URL("../public/offline-copy.js", import.meta.url), "utf8"), { self, Intl, Date });
  return self.nexusOffline!;
}

test("only signed-in pages are kept; sign-in, API, downloads and exports never are", () => {
  const rules = load();
  for (const path of ["/", "/timetable", "/courses/3f1c", "/marks", "/learning/hub"]) assert.equal(rules.savablePath(path), true, path);
  for (const path of ["/login", "/login/code", "/join/student", "/consent", "/api/push", "/api/auth/session", "/driver", "/driver/trip",
    "/marks/export", "/files/abc", "/reports/download", "/learning/plan.ics", "/offline.html", "relative"])
    assert.equal(rules.savablePath(path), false, path);
  assert.equal(rules.isSignInPath("/login"), true);
  assert.equal(rules.isSignInPath("/login/code"), true);
  assert.equal(rules.isSignInPath("/loginx"), false);
  assert.equal(rules.isSignInPath("/"), false);
});

test("an offline copy is read-only: scripts removed, a dated note added, and forms cannot send", () => {
  const { offlineCopy } = load();
  const page = `<!doctype html><html><head><link rel="stylesheet" href="/_next/static/a.css"><link rel="preload" as="script" href="/_next/static/b.js">
    <script src="/_next/static/c.js" async></script></head><body class="x"><main><h1>Today</h1><form><button>Submit</button></form></main>
    <script>self.__next_f.push([1,"secret flight"])</script></body></html>`;
  const savedAt = String(Date.UTC(2026, 11, 7, 12, 0));
  const copy = offlineCopy(page, savedAt, "en-GB");
  assert.match(copy, /<body class="x"><div class="nexus-offline-note" role="status"/);
  assert.match(copy, /You're offline — showing what you saw at 7 Dec, \d{1,2}:\d{2}\.<\/div>/);
  assert.match(copy, /<h1>Today<\/h1>/);
  assert.match(copy, /href="\/_next\/static\/a\.css"/, "styles stay");
  assert.doesNotMatch(copy, /c\.js|b\.js|secret flight/, "the page's own scripts and their data are gone");
  // The only script left is the form guard, placed before </body>.
  assert.equal(copy.match(/<script/g)?.length, 1);
  assert.match(copy, /addEventListener\('submit'.*preventDefault\(\).*Nothing was sent.*<\/script><\/body>/s);
});

test("a page that arrived in parts is whole in the copy, though its own scripts never run", async () => {
  // Written by React itself, so this follows the format of the version the app is built with.
  const h = createElement;
  const late = (ms: number, value: ReactNode) => { const ready = new Promise<ReactNode>(resolve => setTimeout(resolve, ms, value)); return function Late() { return use(ready); }; };
  const Inner = late(60, h("p", null, "Room </div> 2")), Second = late(20, h("b", null, "second part"));
  const Outer = late(20, h("div", null, h("div", null, h("h1", null, "Timetable")), h(Suspense, { fallback: h("i", null, "waiting inside") }, h(Inner)), h("span", null, "after")));
  const html = await new Promise<string>((resolve, reject) => {
    const out = new PassThrough();
    let text = "";
    out.on("data", (piece: Buffer) => { text += piece; }).on("end", () => resolve(text));
    const { pipe } = renderToPipeableStream(h("html", null, h("body", null, h("main", null,
      h(Suspense, { fallback: h("div", null, h(Suspense, { fallback: null }, h("em", null, "loading"))) }, h(Outer)), h(Suspense, { fallback: h("em", null, "loading") }, h(Second)), h("footer", null, "end")))),
    { onShellReady() { pipe(out); }, onError: reject });
  });
  assert.match(html, /<div hidden id="S:/, "React did send it in parts");
  const copy = load().offlineCopy(html, null);
  assert.match(copy.replace(/<!--.*?-->/g, ""), /<main><div><div><h1>Timetable<\/h1><\/div><p>Room &lt;\/div&gt; 2<\/p><span>after<\/span><\/div><b>second part<\/b><footer>end<\/footer><\/main>/);
  assert.doesNotMatch(copy, /loading|waiting inside|<div hidden|\$RC|<template/);
});

test("a part with its own styles brings them, and a part that never came leaves its waiting frame", () => {
  const copy = load().offlineCopy(`<html><head></head><body><!--$?--><template id="B:0"></template><i>wait</i><!--/$--><!--$?--><template id="B:1"></template><i>still waiting</i><!--/$-->`
    + `<div hidden id="S:0"><div>Here</div></div><script>$RR("B:0","S:0",[["/_next/static/x.css","next"]])</script></body></html>`, null);
  assert.match(copy, /<link rel="stylesheet" href="\/_next\/static\/x\.css"><\/head>/);
  assert.match(copy, /<div>Here<\/div>/);
  assert.doesNotMatch(copy, /<i>wait<\/i>/);
  assert.match(copy, /<i>still waiting<\/i>/);
});

test("a copy without a saved time or a body tag still gets the note", () => {
  const { offlineCopy } = load();
  const copy = offlineCopy("<h1>Marks</h1>", null);
  assert.match(copy, /^<div class="nexus-offline-note"/);
  assert.match(copy, /<h1>Marks<\/h1>/);
  assert.match(copy, /<script>.*<\/script>$/s);
});

test("the service worker uses these rules and keeps every page, copy and asset cache it knows across updates", () => {
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  const client = readFileSync(new URL("../app/experience/offline-copies.tsx", import.meta.url), "utf8");
  assert.match(sw, /importScripts\("\/offline-copy\.js"\)/);
  assert.match(sw, /const keep = \[SHELL, STATIC, PAGES\]/);
  // The page deletes the same cache by name at sign-in and sign-out.
  assert.ok(client.includes(`const PAGES = "${load().PAGES}"`));
  assert.ok(load().MAX_PAGES > 0 && load().MAX_PAGES <= 50);
});
