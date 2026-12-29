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
const families = ["lavender", "mint", "sky", "apricot", "rose", "teal", "cyan", "gold", "fuchsia", "steel"];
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
    ...failing(["on-status"], ["success", "warning", "warning-solid", "danger", "danger-solid", "info", "sky-strong", "lavender-strong", "rose-strong", "mint-text", "rose-text", "sky-text"], 4.5),
    ...failing(["volt-ink"], ["volt", "volt-strong", "apricot-strong", "badge"], 4.5),
    ...failing(["slab-text", "slab-muted", "volt"], ["slab", "slab-2"], 4.5),
  ], []);
});
test("the part of the college a page belongs to reads everywhere it is shown", () => {
  const solids = [...families.map(f => `${f}-solid`), "paper-solid"];
  assert.deepEqual([
    // The black icon on the bright tile, and the bright icon in the dark menu.
    ...failing(["volt-ink"], solids, 7), ...failing(solids, ["slab", "slab-2"], 7),
    // Page names and their line of context lie on a wash that runs from the tint to the paper; so do back links.
    ...failing(["ink", "muted", "tertiary", "faint", "accent-text"], families.map(f => `${f}-tint`), 4.5),
  ], []);
  // Every area in lib/areas.ts has its colours, and each colour is one of the families tested here.
  const rules = new Map([...css.matchAll(/\[data-area="([a-z]+)"\][^{]*\{([^}]+)\}/g)].filter(m => m[2].includes("--area-solid")).map(m => [m[1], m[2]]));
  for (const area of ["today", "classes", "attendance", "marks", "exams", "bus", "money", "notices", "clubs", "help", "college"])
    for (const part of ["tint", "strong", "text", "solid"]) {
      const family = rules.get(area)?.match(new RegExp(`--area-${part}: var\\(--([a-z]+)-${part}\\)`))?.[1];
      assert.ok(family && (families.includes(family) || part === "solid" && family === "paper"), `${area} ${part}`);
    }
});
test("controls, focus and chart marks stand out from what is behind them", () => {
  const marks = ["chart-1", "chart-2", "chart-3", "chart-success", "chart-warning", "chart-alert", "cat-1", "cat-2", "cat-3", "cat-4", ...families.map(f => `${f}-strong`)];
  assert.deepEqual([
    ...failing(["control-border", "focus", "warning-solid", "danger-solid"], papers, 3),
    ...failing(marks, [...papers, "chart-track", "chart-grid"], 3),
    ...families.flatMap(f => failing([`${f}-strong`], [`${f}-tint`], 3)),
  ], []);
});
test("the menu's big button reads on its own page too, where it is the current place", () => {
  const styles = readFileSync("app/nexus.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), rules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].includes(".nx-menu-action"));
  // No colour of the button is forced over its states, and each state sets the words together with what is behind them.
  assert.deepEqual(rules.filter(([, , rule]) => /color:[^;]*!important/.test(rule) && !/display/.test(rule)).map(m => m[1].trim()), []);
  const part = (state: string) => rules.find(([, at]) => at.trim() === `.nx-rail #workspace-navigation .nx-menu-action${state}`)?.[2] ?? "";
  for (const state of ["", ":hover", "[aria-current]"]) {
    const back = part(state).match(/background: var\(--([a-z0-9-]+)\)/)?.[1], front = part(state).match(/(?:^|[\s;])color: var\(--([a-z0-9-]+)\)/)?.[1];
    assert.ok(back && front, `${state || "at rest"}: words and what is behind them`);
    assert.deepEqual(failing([front], [back], 4.5), []);
  }
});
test("a clash and a cancelled class read on every subject's colour", () => {
  assert.deepEqual(failing(["danger"], families.map(f => `${f}-tint`), 4.5), []);
});
test("in high contrast what is chosen is filled with the device's own colour, and marks without words are drawn", () => {
  const block = readFileSync("app/nexus.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").match(/@media \(forced-colors: active\) \{\s*\.nx-slab([\s\S]*?)\n\}/)?.[1] ?? "", rules = [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const rule = (part: string, says: RegExp) => rules.some(([, at, what]) => at.includes(part) && says.test(what));
  for (const chosen of ["[aria-current]", '[aria-pressed="true"]', '[role="tab"][aria-selected="true"]', '.more-trigger[data-current="true"]'])
    assert.ok(rule(chosen, /background: Highlight !important[\s\S]*color: HighlightText !important/), chosen);
  assert.ok(rule("label:has(input:checked)", /outline: \dpx solid Highlight/), "a ticked box whose own square is hidden");
  for (const mark of [".nx-more-dots b", "i[data-count]", ".app-main .hero::before"]) assert.ok(rule(mark, /background: CanvasText/), mark);
});
