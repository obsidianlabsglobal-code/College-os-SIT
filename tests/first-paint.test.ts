import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// What a page says is there from its first frame. A browser counts a page as painted only when its largest text can be seen, so an entrance that
// starts see-through makes every page late by the length of the entrance and more on a slow phone. Things may move in; only what covers the page
// (a sheet, a menu, a dialog, what a press unfolds) or a loading mark may fade in.
const covers = ["nx-fade", "nx-pop", "sheet-arrive", "sheet-in", "drawerIn", "unfold", "nx-name-in", "nx-name-out", "show", "nx-chip-morph", "nx-status-pulse"];
const files = (readdirSync("app", { recursive: true }) as string[]).filter(f => f.endsWith(".css"));

/** Every @keyframes with its steps. */
function motions(css: string) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ name: m[1], steps: [...m[2].matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(s => ({ at: s[1].trim(), rules: s[2] })) }));
}

test("no entrance of a page or its parts starts see-through", () => {
  const found = files.flatMap(file => motions(readFileSync(`app/${file}`, "utf8")).flatMap(({ name, steps }) =>
    !covers.includes(name) && steps.some(s => /^(from|0%)/.test(s.at) && /opacity:\s*(0|0?\.0\d*)\s*(;|$)/.test(s.rules.trim())) ? [`${file}: ${name}`] : []));
  assert.deepEqual(found, []);
});

test("the parts of a page use only entrances that keep them readable, all at once", () => {
  const css = readFileSync("app/nexus.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const parts = [...css.matchAll(/([^{}]*\.app-main > [^{}]*)\{([^{}]*animation[^{}]*)\}/g)];
  assert.ok(parts.length, "the entrance is still there");
  for (const [, , rules] of parts) { assert.match(rules, /animation: nx-rise /); assert.doesNotMatch(rules, /delay/); }
});
