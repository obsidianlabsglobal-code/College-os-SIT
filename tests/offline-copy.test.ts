import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import test from "node:test";
import vm from "node:vm";
import { createElement, Suspense, use, type ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";

type OfflineRules = {
  PAGES: string; MAX_PAGES: number; savablePath(path: string): boolean; isSignInPath(path: string): boolean;
  offlineCopy(html: string, savedAt: string | null, locale?: string, refresh?: boolean): string;
  ownerOf(html: string): string | null; mayKeep(path: string, owner: string | null): boolean; mayOpenAtOnce(whole: string, savedAt: number, changedAt: number, now: number): boolean; KEEP_MS: number;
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
  assert.match(sw, /const keep = \[SHELL, STATIC, PAGES, STATE\]/);
  // The page deletes the same cache by name at sign-in and sign-out.
  assert.ok(client.includes(`const PAGES = "${load().PAGES}"`));
  assert.ok(load().MAX_PAGES > 0 && load().MAX_PAGES <= 50);
});

// The worker itself, with a browser made of plain objects: its caches, the network and its messages.
type Answer = { status?: number; body: string; to?: string } | "no network";
function worker(net: Record<string, Answer>, disk = new Map<string, Map<string, Response>>()) {
  const origin = "https://college.example.invalid", handlers: Record<string, (event: unknown) => void> = {}, asked: string[] = [];
  let clock = Date.UTC(2026, 11, 28, 6, 0);
  const caches = {
    async open(name: string) {
      if (!disk.has(name)) disk.set(name, new Map());
      const store = () => disk.get(name) ?? disk.set(name, new Map()).get(name)!, at = (r: string | { url: string }) => new URL(typeof r === "string" ? r : r.url, origin).href;
      return { async put(r: string, v: Response) { store().set(at(r), v); }, async match(r: string) { return store().get(at(r))?.clone(); }, async delete(r: string) { return store().delete(at(r)); }, async keys() { return [...store().keys()].map(url => ({ url })); }, async addAll() {} };
    },
    async match(r: string) { return new Response(`static ${r}`); }, async delete(name: string) { return disk.delete(name); }, async keys() { return [...disk.keys()]; },
  };
  const fetcher = async (r: { url: string }) => {
    asked.push(new URL(r.url).pathname);
    const a = net[new URL(r.url).pathname] ?? { body: "none", status: 404 };
    if (a === "no network") throw new TypeError("failed");
    const answer = new Response(a.body, { status: a.status ?? 200, headers: { "content-type": "text/html" } });
    const shape = (x: Response): Response => Object.assign(Object.defineProperties(x, { type: { value: "basic" }, url: { value: origin + (a.to ?? new URL(r.url).pathname) }, redirected: { value: !!a.to } }), { clone: () => shape(Response.prototype.clone.call(x) as Response) });
    return shape(answer);
  };
  class At extends Date { constructor(...a: []) { super(...(a.length ? a : [clock] as unknown as [])); } static override now() { return clock; } }
  const self: Record<string, unknown> = { location: { origin }, addEventListener: (name: string, run: (event: unknown) => void) => { handlers[name] = run; }, skipWaiting() {}, clients: { claim() {} } };
  const context = vm.createContext({ self, caches, fetch: fetcher, Response, URL, Intl, Date: At, Map, Promise, Number, String, setTimeout, crypto });
  context.importScripts = () => vm.runInContext(readFileSync(new URL("../public/offline-copy.js", import.meta.url), "utf8"), context);
  vm.runInContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), context);
  const event = async (name: string, more: object) => { const waits: Promise<unknown>[] = []; let answer: Promise<Response> | undefined; handlers[name]({ ...more, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<Response>) => { answer = p; } }); return { answer: await answer, done: () => Promise.all(waits) }; };
  const get = (path: string, more: object = {}) => event("fetch", { request: { url: origin + path, method: "GET", mode: "navigate", cache: "default", headers: new Headers(), ...more } });
  return { asked, disk, later: (ms: number) => { clock += ms; },
    /** Opens an address as a link, a typed address or the app's icon does. */
    async open(path: string, more: object = {}) { const { answer, done } = await get(path, more); const text = await answer!.text(); return { text, status: answer!.status, policy: answer!.headers.get("content-security-policy"), done }; },
    async refresh(path: string) { return (await get(path, { mode: "cors", headers: new Headers({ "x-nexus-refresh": "1" }) })).answer!.status; },
    async save(path: string) { await (await get(path, { method: "POST", mode: "cors", headers: new Headers({ "next-action": "x" }) })).done(); },
    async say(data: object) { let reply: unknown; await (await event("message", { data: { ...data, url: (data as { url?: string }).url && origin + (data as { url: string }).url }, ports: [{ postMessage: (v: unknown) => { reply = v; } }] })).done(); return reply; },
    kept: () => [...disk.get(load().PAGES)?.keys() ?? []].map(u => new URL(u).pathname) };
}
const screen = (words: string, owner = "asha:c1:student", main = "") => ({ body: `<!doctype html><html><head></head><body><div class="app-shell" data-owner="${owner}" data-area="home"><form data-sign-out><button>Sign out</button></form><main class="app-main" id="main"><h1>${words}</h1>${main}</main></div></body></html>` });
const signInPage = { body: "<html><body>Sign in</body></html>" };

test("a page seen today opens from the phone at once, is fetched once, and then opens as itself; the time is shown only when it could not be had", async () => {
  const net: Record<string, Answer> = { "/": screen("Three classes") }, phone = worker(net);
  const first = await phone.open("/");
  assert.ok(first.text.includes("Three classes") && !first.text.includes("nexus-offline-note"), "the first time it is the page itself");
  await first.done(); phone.later(60_000);
  net["/"] = screen("Four classes");
  const second = await phone.open("/");
  assert.match(second.text, /<h1>Three classes<\/h1>/);
  assert.match(second.text, /<div class="nexus-offline-note" role="status" hidden/);
  assert.match(second.text, /x-nexus-refresh/);
  const [, number] = /<script nonce="([^"]+)">/.exec(second.text)!;
  assert.ok(second.policy?.startsWith(`script-src 'nonce-${number}';`) && second.text.match(/<script/g)?.length === 1, "only the copy's own script may run");
  assert.equal(await phone.refresh("/"), 204, "the page has come");
  const itself = await phone.open("/", { cache: "no-cache" });
  assert.ok(itself.text.includes("Four classes") && !itself.text.includes("nexus-offline-note"));
  assert.deepEqual(phone.asked, ["/", "/"], "asked for once each time");
  // No signal, and a server that answers with an error: the copy stays, and says when it was seen.
  for (const broken of ["no network", { body: "sorry", status: 500 }] as Answer[]) {
    net["/"] = broken; phone.later(60_000);
    assert.match((await phone.open("/")).text, /Four classes/);
    assert.equal(await phone.refresh("/"), 503);
  }
  assert.match((await phone.open("/", { cache: "no-cache" })).text, /sorry/, "a press on reload always asks for the page");
  net["/"] = "no network";
  assert.match((await phone.open("/", { cache: "no-cache" })).text, /role="status" style.*You're offline — showing what you saw at (28 Dec|Dec 28)/s);
  // Whoever left the copy before the page came, and opens it again later, does not get that old answer.
  net["/"] = screen("Five classes"); await (await phone.open("/", { cache: "no-cache" })).done(); phone.later(1000);
  net["/"] = screen("Six classes"); await (await phone.open("/")).done(); phone.later(60_000);
  net["/"] = screen("Seven classes"); await (await phone.open("/")).done();
  assert.equal(await phone.refresh("/"), 204);
  assert.match((await phone.open("/", { cache: "no-cache" })).text, /Seven classes/);
  // A worker that was stopped meanwhile has forgotten the answer: the page is simply opened, and asked for again.
  assert.equal(await worker(net, phone.disk).refresh("/"), 204);
});

test("nothing old is shown at once from another day, from before something was saved, or on a page with a form", async () => {
  const net: Record<string, Answer> = { "/": screen("Today"), "/requests": screen("Requests", undefined, '<form><input type="hidden" name="operation"/></form>'), "/marks": screen("Marks", undefined, '<table><tr><td>18</td></tr></table>') }, phone = worker(net);
  const see = async (path: string) => { const p = await phone.open(path); await p.done(); return p.text.includes("nexus-offline-note"); };
  for (const path of ["/", "/requests", "/marks"]) assert.equal(await see(path), false);
  phone.later(1000);
  assert.deepEqual([await see("/"), await see("/requests"), await see("/marks")], [true, false, true]);
  phone.later(1000);
  await phone.save("/requests");
  phone.later(1000);
  assert.equal(await see("/marks"), false, "it was seen before the change");
  phone.later(1000);
  assert.equal(await see("/marks"), true);
  // The change is remembered by the next worker as well.
  await phone.save("/requests");
  assert.equal(await phone.say({ type: "nexus-copy", url: "/marks" }), null);
  phone.later(18 * 3600_000);
  assert.equal(await see("/"), false, "another day");
  // With no signal it is still there to read, until three days have passed.
  net["/"] = "no network";
  phone.later(2 * 24 * 3600_000);
  assert.match((await phone.open("/")).text, /showing what you saw/);
  phone.later(24 * 3600_000 + 1);
  assert.match((await phone.open("/")).text, /static \/offline.html/);
  assert.deepEqual(phone.kept(), []);
});

test("a shared phone: one person in one role at a time, nothing after sign-out, and for staff no page about other people", async () => {
  const net: Record<string, Answer> = { "/": screen("Asha's day"), "/timetable": screen("Week"), "/login": signInPage }, phone = worker(net);
  const open = async (path: string) => { const p = await phone.open(path); await p.done(); return p.text; };
  await open("/"); await open("/timetable");
  assert.deepEqual(phone.kept(), ["/", "/timetable"]);
  // Somebody else's page arrives: nothing of the first person is left, whichever page it is.
  net["/"] = screen("Meera's day", "meera:c1:faculty"); phone.later(1000);
  await phone.open("/", { cache: "no-cache" }).then(p => p.done());
  assert.deepEqual(phone.kept(), [], "a teacher's home names students");
  for (const path of ["/timetable", "/notices", "/marks", "/attendance/take", "/mentoring", "/approvals/students", "/leave", "/cases", "/admin/students/7"]) { net[path] = screen(path, "meera:c1:faculty"); await open(path); }
  assert.deepEqual(phone.kept(), ["/timetable", "/notices"]);
  // The same person in another role starts empty too.
  net["/notices"] = screen("Notices", "meera:c1:hod"); phone.later(1000);
  await phone.open("/notices", { cache: "no-cache" }).then(p => p.done());
  assert.deepEqual(phone.kept(), ["/notices"]);
  // The sign-in page, a session that ended (the address leads to sign-in), and the button each wipe everything.
  await open("/login"); assert.deepEqual(phone.kept(), []);
  await open("/notices"); net["/notices"] = { ...signInPage, to: "/login" };
  await phone.open("/notices", { cache: "no-cache" }).then(p => p.done()); assert.deepEqual(phone.kept(), []);
  net["/notices"] = screen("Notices", "meera:c1:hod"); await open("/notices");
  // Signing out while a page is still on its way: that page is not kept either.
  phone.later(1000);
  const late = await phone.open("/notices");
  await phone.say({ type: "nexus-clear-pages" }); await late.done();
  assert.deepEqual(phone.kept(), []);
  // A page without the frame (a parent's page, a letter to print) is never kept.
  net["/guardian"] = { body: "<html><body><div class=\"app-shell app-shell-single\"><main>Ravi</main></div></body></html>" };
  await open("/guardian"); assert.deepEqual(phone.kept(), []);
});

test("a page opened inside the app gets its copy by the same rules", async () => {
  const phone = worker({});
  await phone.say({ type: "nexus-save-page", url: "/marks", html: screen("Marks").body });
  phone.later(1000);
  assert.match(String(await phone.say({ type: "nexus-copy", url: "/marks" })), /<h1>Marks<\/h1>/);
  assert.equal(await phone.say({ type: "nexus-copy", url: "/exams" }), null);
  await phone.say({ type: "nexus-save-page", url: "/exams", html: screen("Exams", "meera:c1:faculty").body });
  assert.deepEqual([phone.kept(), await phone.say({ type: "nexus-copy", url: "/marks" })], [[], null]);
});

test("the frame of a signed-in page says whose it is, the way the phone reads it", () => {
  assert.match(readFileSync(new URL("../app/chrome.tsx", import.meta.url), "utf8"), /data-owner=\{current \? `\$\{current\.account\}:\$\{current\.institution\}:\$\{current\.role\}` : undefined\}/);
  const { ownerOf } = load();
  assert.equal(ownerOf('<div class="app-shell" data-owner="a:b:student" data-area="home">'), "a:b:student");
  assert.equal(ownerOf('<div class="note" data-owner="a:b:student"><div class="app-shell" data-area="home">'), null);
});
