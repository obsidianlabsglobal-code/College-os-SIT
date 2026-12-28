import assert from "node:assert/strict";
import { test } from "node:test";
import { pageFromHtml } from "./support/html-nodes";
import { judgePage, type PageFacts, type PageNode } from "./support/page-check";

// The checker itself: a page without a fault passes, and each fault it knows is found where it is, once.
const page = (body: string, head = "<title>Notices · College OS</title>") => `<!DOCTYPE html><html lang="en"><head>${head}</head><body><a class="skip" href="#main">Skip to content</a>${body}</body></html>`;
const good = `<nav aria-label="Pages"><ul><li><a href="/">Home</a></li></ul></nav><nav aria-label="Breadcrumb"><a href="/">Today</a></nav>
  <main id="main"><h1>Notices</h1><section><h2>New</h2><h3>Today</h3></section><h2>Old</h2>
  <form><label>Title<input name="title"/></label><label for="b">Body</label><textarea id="b" name="body"></textarea><select aria-label="Who"><option>All</option></select><input type="hidden" name="x"/><button>Post notice</button></form>
  <img src="/a.png" alt=""/><svg role="img" aria-label="80 of 100"><path d="M0 0"></path><text>80</text></svg><button aria-label="Close menu"><svg aria-hidden="true"><path d="M0 0"></path></svg></button>
  <table><tbody><tr><th scope="row">A</th><td>1</td></tr></tbody></table><p id="hint">Up to 200 letters</p><a href="/x" aria-describedby="hint">Read all</a>
  <details><summary>More</summary><h2>Inside</h2></details><dialog aria-labelledby="cell"></dialog></main>`;
const rules = (html: string) => judgePage(pageFromHtml(html), { visual: false }).map(x => x.rule);
const inMain = (html: string) => rules(page(good.replace("</form>", `</form>${html}`)));

test("a page without a fault passes", () => assert.deepEqual(judgePage(pageFromHtml(page(good)), { visual: false }), []));

test("each fault in names, labels, headings and structure is found once", () => {
  for (const [rule, html] of [
    ["control-without-name", `<button><svg aria-hidden="true"><path></path></svg></button>`], ["control-without-name", `<a href="/x"><span aria-hidden="true">x</span></a>`],
    ["field-without-label", `<input name="a" placeholder="Type here"/>`], ["field-without-label", `<div><label for="elsewhere-1">A</label><span id="elsewhere-1"></span><select name="b"></select></div>`],
    ["picture-without-text", `<img src="/b.png"/>`], ["picture-without-text", `<svg role="img"><text>4</text></svg>`],
    ["id-used-twice", `<p id="hint">Again</p>`], ["points-to-nothing", `<a href="/x" aria-describedby="gone">Read</a>`], ["label-for-nothing", `<label for="nobody">Name</label>`],
    ["heading-level-skipped", `<h4>Deep</h4>`], ["empty-heading", `<h3></h3>`], ["one-top-heading", `<h1>Second</h1>`],
    ["own-tab-order", `<a href="/x" tabindex="3">First</a>`], ["control-inside-control", `<a href="/x">Open <button>Now</button></a>`], ["control-hidden-from-screen-readers", `<div aria-hidden="true"><a href="/x">Open</a></div>`],
    ["name-differs-from-words", `<button aria-label="Dismiss">Close</button>`], ["menu-without-name", `<nav><a href="/x">X</a></nav>`], ["two-menus-same-name", `<nav aria-label="Pages"><a href="/x">X</a></nav>`],
    ["list-item-alone", `<div><li>One</li></div>`], ["list-holds-other-things", `<ul><div>One</div></ul>`], ["table-without-headings", `<table><tbody><tr><td>1</td></tr></tbody></table>`], ["window-without-name", `<dialog open=""><p>Hello</p></dialog>`],
  ] as const) assert.deepEqual(inMain(html).filter((x, n, all) => all.indexOf(x) === n), [rule], html);
  assert.deepEqual(rules(page(good, "")), ["page-title"]);
  assert.deepEqual(rules(page(good).replace(' lang="en"', "")), ["page-language"]);
  assert.deepEqual(rules(page(good.replace('<main id="main">', "<div>").replace("</main>", "</div>"))), ["one-main", "skip-link"]);
  assert.deepEqual(rules(page(good.replace("<h1>Notices</h1>", ""))), ["one-top-heading"]);
});

test("names are worked out the way a screen reader does it", () => {
  assert.deepEqual(inMain(`<span id="n1">Pay</span><button aria-labelledby="n1"></button><label><span>Agree</span><input type="checkbox"/></label><a href="/x"><img src="/c.png" alt="Library"/></a><button aria-label="Delete IA-1, Physics">Delete IA-1</button>`), []);
  assert.deepEqual(inMain(`<label><span aria-hidden="true">*</span><input name="q"/></label>`), ["field-without-label"], "words that only the eye gets are no label");
});

test("a page that arrived in parts is read with its parts in place", () => {
  const parts = page(`<nav aria-label="Pages"><a href="/">Home</a></nav><main id="main"><!--$?--><template id="B:0"></template><p>Loading</p><!--/$--></main><div hidden id="S:0"><h1>Notices</h1></div><script>$RC("B:0","S:0")</script>`);
  assert.deepEqual(rules(parts), []);
});

const seen = (change: Partial<PageNode>, facts: Partial<PageFacts> = {}, phone = true) => {
  const base = pageFromHtml(page(`<nav aria-label="Pages"><a href="/">Home</a></nav><main id="main"><h1>Notices</h1><button class="button">Post</button></main>`));
  const nodes = base.nodes.map((n): PageNode => ({ ...n, box: [0, 0, 200, 48], ink: { ratio: 9, px: 16, bold: false, front: "#000", back: "#fff" }, focus: { ring: true, seen: true }, ...n.tag === "button" ? change : {} }));
  return judgePage({ ...base, nodes, width: 390, scrollWidth: 390, ...facts }, { visual: true, phone }).map(x => x.rule);
};
test("size, contrast, focus and sideways scroll, from what the browser drew", () => {
  assert.deepEqual(seen({}), []);
  assert.deepEqual(seen({ box: [0, 0, 200, 22] }), ["target-under-24"]);
  assert.deepEqual(seen({ box: [0, 0, 200, 36] }), ["main-target-under-44"]);
  assert.deepEqual(seen({ box: [0, 0, 200, 36] }, {}, false), [], "a mouse needs 24");
  assert.deepEqual(seen({ box: [0, 0, 60, 18], inline: true }), [], "a link in a sentence is as high as its line");
  const ink = (ratio: number | null, px: number, bold = false) => seen({ ink: { ratio, px, bold, front: "#777", back: "#888" } });
  assert.deepEqual([ink(4.4, 16), ink(4.5, 16), ink(3.1, 24), ink(3.1, 19, true), ink(2.9, 30), ink(null, 16)], [["weak-contrast"], [], [], [], ["weak-contrast"], []]);
  assert.deepEqual(seen({ ink: { ratio: 2, px: 16, bold: false, front: "#777", back: "#888" }, a: { disabled: "" } }), [], "a button that is switched off");
  assert.deepEqual(seen({ focus: { ring: false, seen: true } }), ["focus-not-shown"]);
  assert.deepEqual(seen({ focus: { ring: true, seen: false } }), ["focus-covered"]);
  assert.deepEqual(seen({}, { scrollWidth: 402 }), ["scrolls-sideways"]);
});
