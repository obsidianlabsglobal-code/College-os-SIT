import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";

// Reads the colours in app/tokens.css and works out every pair the app draws, in light and in dark (WCAG 2.2 AA).
const css = readFileSync("app/tokens.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = new Map<string, string>();
for (const [, name, value] of css.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) if (!tokens.has(name)) tokens.set(name, value.trim());

type Theme = "light" | "dark";
function colour(name: string, theme: Theme): string {
  const value = tokens.get(name);
  assert.ok(value, `--${name} is not in app/tokens.css`);
  const alias = value.match(/^var\(--([a-z0-9-]+)\)$/), pair = value.match(/^light-dark\(([^,]+),\s*([^)]+)\)$/);
  if (alias) return colour(alias[1], theme);
  const hex = pair ? pair[theme === "light" ? 1 : 2] : value;
  assert.match(hex, /^#[0-9A-F]{6}$/i, `--${name} is not a plain colour`);
  return hex;
}
const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
};
const ratio = (a: string, b: string) => { const [high, low] = [light(a), light(b)].sort((x, y) => y - x); return (high + .05) / (low + .05); };
function failing(fronts: string[], backs: string[], least: number) {
  return (["light", "dark"] as const).flatMap(theme => fronts.flatMap(front => backs.flatMap(back => {
    const found = ratio(colour(front, theme), colour(back, theme));
    return found < least ? [`${theme}: --${front} on --${back} is ${found.toFixed(2)}, needs ${least}`] : [];
  })));
}

const papers = ["canvas", "surface", "surface-elevated", "sunken", "control-rest", "control-hover"];
const families = ["lavender", "mint", "sky", "apricot", "rose"];
const tints = ["volt-tint", "tint-strong", "sage", "peach", "sky", "rose", ...families.map(f => `${f}-tint`)];

test("every text colour reads on every paper", () => {
  assert.deepEqual(failing(["ink", "muted", "tertiary", "faint", "accent-text", "volt-text", "success", "warning", "danger", "info", ...families.map(f => `${f}-text`)], papers, 4.5), []);
});
test("text reads on tinted cards, and each tone on its own tint", () => {
  assert.deepEqual([
    ...failing(["ink", "muted", "tertiary"], tints, 4.5),
    ...failing(["success"], ["sage", "mint-tint"], 4.5), ...failing(["warning"], ["peach", "apricot-tint"], 4.5),
    ...failing(["danger"], ["rose", "rose-tint"], 4.5), ...failing(["info"], ["sky", "sky-tint"], 4.5), ...failing(["volt-text"], ["volt-tint", "tint-strong"], 4.5),
    ...families.flatMap(f => failing([`${f}-text`], [`${f}-tint`], 4.5)),
  ], []);
});
test("text reads on filled buttons, marks and the ink slab", () => {
  assert.deepEqual([
    ...failing(["on-accent"], ["accent", "accent-hover"], 4.5),
    ...failing(["on-status"], ["success", "warning", "danger", "danger-solid", "info", "sky-strong", "lavender-strong", "rose-strong", "mint-text", "rose-text", "sky-text"], 4.5),
    ...failing(["volt-ink"], ["volt", "volt-strong", "apricot-strong", "warning-solid"], 4.5),
    ...failing(["slab-text", "slab-muted", "volt"], ["slab", "slab-2"], 4.5),
  ], []);
});
test("controls, focus and chart marks stand out from what is behind them", () => {
  const marks = ["chart-1", "chart-2", "chart-3", "chart-success", "chart-warning", "chart-alert", "cat-1", "cat-2", "cat-3", "cat-4", ...families.map(f => `${f}-strong`)];
  assert.deepEqual([
    ...failing(["control-border", "focus", "warning-solid", "danger-solid"], papers, 3),
    ...failing(marks, [...papers, "chart-track", "chart-grid"], 3),
    ...families.flatMap(f => failing([`${f}-strong`], [`${f}-tint`], 3)),
  ], []);
});
