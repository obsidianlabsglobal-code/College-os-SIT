import { readFileSync } from "node:fs";
import vm from "node:vm";
import type { PageFacts, PageNode } from "./page-check";

// Reads the HTML that this app's server sends into the list that judgePage takes. React writes strict HTML (quoted attributes, every element closed), so this
// is a small reader for that and not one for the web at large. Styles are not known here: only what the HTML itself hides is hidden.
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]), SKIP = new Set(["script", "style", "template", "noscript"]);
const marks: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " };
const plain = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, name: string) => name[0] === "#" ? String.fromCodePoint(Number(name[1].toLowerCase() === "x" ? `0${name.slice(1)}` : name.slice(1))) : marks[name] ?? all);

let whole: ((html: string) => string) | undefined;
/** A page that arrived in parts, put together the way the offline copy does it (public/offline-copy.js). */
function inPlace(html: string) {
  if (!whole) {
    const self: { nexusOffline?: { offlineCopy(html: string, at: string): string } } = {};
    vm.runInNewContext(readFileSync(new URL("../../public/offline-copy.js", import.meta.url), "utf8"), { self, Intl, Date });
    whole = page => self.nexusOffline!.offlineCopy(page, "0").replace(/<div class="nexus-offline-note"[\s\S]*?<\/div>/, "").replace(/<script>[\s\S]*?<\/script>/g, "");
  }
  return whole(html);
}

export function pageFromHtml(html: string): PageFacts {
  const page = inPlace(html), nodes: PageNode[] = [], open: { tag: string; at: number; v: boolean }[] = [];
  const lang = /<html[^>]*\blang="([^"]+)"/.exec(page)?.[1] ?? "", title = plain(/<title>([\s\S]*?)<\/title>/.exec(page)?.[1] ?? "");
  const body = page.slice(page.search(/<body\b/)), tokens = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  for (let t = tokens.exec(body); t; t = tokens.exec(body)) {
    const [, closing, name, rest, self, text] = t, top = open.at(-1);
    if (text !== undefined) { if (top && top.at >= 0) nodes[top.at].own = `${nodes[top.at].own} ${plain(text)}`.replace(/\s+/g, " ").trim(); continue; }
    if (!name) continue;
    const tag = name.toLowerCase();
    if (closing) { while (open.length && open.pop()!.tag !== tag) { /* an element left open ends with its parent */ } continue; }
    if (SKIP.has(tag)) { tokens.lastIndex = body.indexOf(`</${tag}>`, t.index) + tag.length + 3; continue; }
    const a: Record<string, string> = {};
    for (const [, key, value] of rest.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) a[key.toLowerCase()] = plain(value ?? "");
    const parent = top?.at ?? -1, inside = parent >= 0 ? nodes[parent] : undefined;
    // Inside a drawing only its own title speaks.
    if (open.some(o => o.tag === "svg") && tag !== "title") { if (!self && !VOID.has(tag)) open.push({ tag, at: -1, v: false }); continue; }
    const shut = inside?.tag === "details" && !("open" in inside.a) && tag !== "summary" || tag === "dialog" && !("open" in a) || "hidden" in a || /display:\s*none/.test(a.style ?? "");
    const v = (top?.v ?? true) && !shut, sr = /\bsr-only\b/.test(a.class ?? "") || (inside?.sr ?? false);
    const holder = parent < 0 && open.length ? open.findLast(o => o.at >= 0)?.at ?? -1 : parent;
    nodes.push({ p: holder, tag, a, own: "", v, ...sr ? { sr: true } : {} });
    if (!self && !VOID.has(tag)) open.push({ tag, at: nodes.length - 1, v });
  }
  return { lang, title, width: 0, scrollWidth: 0, wide: [], nodes };
}
