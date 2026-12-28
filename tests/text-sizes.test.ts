import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";

// One scale of eight text sizes lives in app/tokens.css; every style in the app uses one of its names.
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = new Map([...strip(readFileSync("app/tokens.css", "utf8")).matchAll(/--text-([a-z]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
const styles = globSync("app/**/*.css").filter(file => file !== "app/tokens.css" && !file.includes("node_modules"));

test("there are at most eight text sizes and none is under 12 px", () => {
  assert.ok(tokens.size > 0 && new Set(tokens.values()).size <= 8, [...tokens.keys()].join(", "));
  for (const [name, value] of tokens) {
    const least = Number(value.match(/([\d.]+)rem/)?.[1]) * 16;
    assert.ok(least >= 12, `--text-${name} can be ${least} px`);
  }
});

test("every text size in the style sheets is one of the eight", () => {
  const used = new Set<string>(), other: string[] = [];
  for (const file of styles) for (const [, property, value] of strip(readFileSync(file, "utf8")).matchAll(/[{;\s](font-size|font):\s*([^;}]+)/g)) {
    const bare = value.replace(/!important/g, "").trim();
    if (/^(inherit|initial)$/.test(bare)) continue;
    if (property === "font-size" && bare === "0") continue; // hides a word that another one replaces; nothing is drawn
    if (property === "font-size" && bare === "112.5%") continue; // the reader's own "larger text" choice, which scales all eight
    const size = property === "font-size" ? bare : bare.match(/(?:^|\s)((?:var\(--text-[a-z]+\)|[\d.]+(?:px|rem|em|pt|%|cqi)|clamp\([^)]*\)))(?:\s*\/|\s)/)?.[1] ?? bare;
    const token = size.match(/^var\(--text-([a-z]+)\)$/)?.[1];
    if (token && tokens.has(token)) used.add(token); else other.push(`${file}: ${property}: ${bare}`);
  }
  assert.deepEqual(other, []);
  assert.ok(used.size <= 8 && used.size > 1);
});

test("pages set no text size of their own", () => {
  const own = globSync("app/**/*.tsx").filter(file => /fontSize|font-size/.test(readFileSync(file, "utf8")));
  assert.deepEqual(own, []);
});
