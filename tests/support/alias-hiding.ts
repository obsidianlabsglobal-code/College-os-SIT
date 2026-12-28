// Finds a table's short name inside a subquery that hides the same short name outside it, in three shapes that are always a mistake:
//  1. a helper is handed "m.account_id" and puts it where its own FROM also calls a table m: the condition compares m with itself;
//  2. both sides of a comparison are the very same column (m.id = m.id), which is what the first shape looks like once it is written out;
//  3. a subquery says a second time what its own JOIN said (c.activity_id = a.id), with a name that also stands outside it: the second
//     one was meant for the table outside.
// It reads the texts of tests/support/sql-texts.ts with marks, so it knows what was handed in and what the helper wrote itself.
import { MARK, UNKNOWN } from "./sql-texts";

export type Hidden = { alias: string; column: string; why: "handed in" | "compared with itself" | "said twice" };
type Word = { text: string; at: number };
type Block = { from: number; to: number; names: Set<string> };
const words = /--[^\n]*|\/\*[\s\S]*?\*\/|[eE]?'(?:[^'\u0002-\u0005]|'')*'|"(?:[^"]|"")*"|\$(?:\d+|\u0001)|[\u0001-\u0005]|[A-Za-z_][\w$]*|\d+(?:\.\d+)?|::|<=|>=|<>|!=|\|\||->>|->|#>>|[^\s]/g;
const ends = new Set("ON WHERE JOIN LEFT RIGHT FULL INNER CROSS NATURAL USING GROUP ORDER LIMIT OFFSET HAVING UNION EXCEPT INTERSECT SET VALUES SELECT RETURNING FOR WINDOW FETCH TABLESAMPLE WITH AND OR".split(" "));
const up = (w: Word | undefined) => w?.text.toUpperCase() ?? "";
const isName = (w: Word | undefined) => !!w && /^[A-Za-z_"][\w$" ]*$/.test(w.text) && !ends.has(up(w));

export function hiddenAliases(sql: string): Hidden[] {
  const marks = new Set<string>(Object.values(MARK));
  const all: Word[] = [...sql.matchAll(words)].map((m, at) => ({ text: m[0], at })).filter(w => !/^(--|\/\*)/.test(w.text));
  const list = all.filter(w => !marks.has(w.text));
  const blocks = scopes(list), found: Hidden[] = [];

  // Where the text of each helper and of what was handed to it stands.
  // A whole condition handed in ("s.offering_id=ANY($4)") is written for the helper's own names; only a lone value or name is not.
  const open: { helper: boolean; from: number }[] = [], given: { from: number; to: number; helper: number }[] = [];
  for (const w of all) {
    if (w.text === MARK.helper || w.text === MARK.given) open.push({ helper: w.text === MARK.helper, from: w.at });
    else if (w.text === MARK.helperEnd || w.text === MARK.givenEnd) {
      const one = open.pop();
      if (one && !one.helper && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?(::\w+)?$/.test(list.filter(x => x.at > one.from && x.at < w.at).map(x => x.text).join(""))) given.push({ from: one.from, to: w.at, helper: [...open].reverse().find(o => o.helper)?.from ?? -1 });
    }
  }
  const home = (name: string, at: number) => blocks.filter(b => b.from <= at && at <= b.to && b.names.has(name)).sort((a, b) => b.from - a.from)[0];
  list.forEach((w, i) => {
    if (!isName(w) || list[i + 1]?.text !== "." || list[i - 1]?.text === "." || !list[i + 2]) return;
    const alias = w.text.toLowerCase(), column = list[i + 2].text.toLowerCase(), block = home(alias, w.at);
    if (block && given.some(g => g.from < w.at && w.at < g.to && g.helper >= 0 && g.helper < block.from && block.from < g.from)) found.push({ alias, column, why: "handed in" });
  });
  // Only the conditions of a statement itself: a choice in brackets (a.x = b.y OR ...) and a chosen column may well say it again.
  const depth = new Map<number, number>(), clause = new Map<number, string>(), last: string[] = [""];
  let deep = 0;
  for (const w of list) {
    if (w.text === ")") { deep--; last.pop(); }
    if (["SELECT", "ON", "WHERE", "FROM", "JOIN", "ORDER", "GROUP", "RETURNING", "SET"].includes(up(w))) last[last.length - 1] = up(w);
    depth.set(w.at, deep); clause.set(w.at, last.at(-1) ?? "");
    if (w.text === "(") { deep++; last.push(""); }
  }
  const said = new Map<string, number>();
  for (const { left, right, at } of equalities(list)) {
    const [alias, column] = left.split(".");
    if (left === right) { found.push({ alias, column, why: "compared with itself" }); continue; }
    const around = blocks.filter(b => b.from <= at && at <= b.to).sort((x, y) => y.from - x.from), own = around[0];
    const names = [alias, right.split(".")[0]];
    if (!own || depth.get(at) !== depth.get(own.from) || !["ON", "WHERE"].includes(clause.get(at)!) || !names.every(n => own.names.has(n)) || !names.some(n => around.slice(1).some(b => b.names.has(n)))) continue;
    const key = `${own.from}|${[left, right].sort().join("=")}`;
    said.set(key, (said.get(key) ?? 0) + 1);
    if (said.get(key) === 2) found.push({ alias, column, why: "said twice" });
  }
  return found.filter((f, i) => found.findIndex(o => o.alias === f.alias && o.column === f.column && o.why === f.why) === i);
}

/** Every "one column = another column", also inside (a.x,a.y)=(b.x,b.y). */
function equalities(list: Word[]) {
  const out: { left: string; right: string; at: number }[] = [];
  const column = (from: Word[]) => from.length === 3 && isName(from[0]) && from[1].text === "." && isName(from[2]) ? `${from[0].text}.${from[2].text}`.toLowerCase() : null;
  const parts = (from: Word[]) => { const all: Word[][] = [[]]; for (const w of from) if (w.text === ",") all.push([]); else all.at(-1)!.push(w); return all.map(column); };
  list.forEach((w, i) => {
    if (w.text !== "=") return;
    let left: (string | null)[] = [], right: (string | null)[] = [];
    if (list[i - 1]?.text === ")" && list[i + 1]?.text === "(") {
      let from = i - 2, to = i + 2;
      while (from > 0 && !"()".includes(list[from].text)) from--;
      while (to < list.length && !"()".includes(list[to].text)) to++;
      if (list[from]?.text !== "(" || list[to]?.text !== ")") return;
      left = parts(list.slice(from + 1, i - 1)); right = parts(list.slice(i + 2, to));
    } else if (!["::", "."].includes(list[i + 4]?.text ?? "") && list[i - 4]?.text !== ".") { left = [column(list.slice(Math.max(0, i - 3), i))]; right = [column(list.slice(i + 1, i + 4))]; }
    left.forEach((one, n) => { const other = right[n]; if (one && other) out.push({ left: one, right: other, at: w.at }); });
  });
  return out;
}

/** Every statement or subquery of the text: where it stands and the short names its own FROM, JOIN, UPDATE and DELETE give. */
function scopes(list: Word[]): Block[] {
  const blocks: Block[] = [];
  // One statement of one bracket level: its own words are the ones not inside a deeper bracket.
  const read = (from: number, to: number) => {
    let parts: Word[][] = [[]];
    const flush = () => { for (const part of parts) if (part.some(w => ["SELECT", "UPDATE", "DELETE", "FROM", "JOIN"].includes(up(w)))) blocks.push({ from: part[0].at, to: part.at(-1)!.at, names: names(part) }); parts = [[]]; };
    for (let i = from; i < to; i++) {
      if (list[i].text === "(") {
        const end = close(i, to);
        // A joined group in brackets, FROM (a x JOIN b y ...), gives its names to the statement around it.
        const inner = ["SELECT", "WITH", "INSERT", "UPDATE", "DELETE", "VALUES", "("].includes(up(list[i + 1]));
        if (inner || !["FROM", "JOIN", "LATERAL", ","].includes(up(list[i - 1]))) read(i + 1, end); else { parts.at(-1)!.push(...list.slice(i + 1, end)); }
        // Keeps the place of the bracket, so that what follows it can be read as its short name.
        parts.at(-1)!.push({ text: "()", at: list[end]?.at ?? list[i].at });
        i = end;
      } else if (["UNION", "INTERSECT", "EXCEPT", ";"].includes(up(list[i]))) parts.push([]);
      else parts.at(-1)!.push(list[i]);
    }
    flush();
  };
  const close = (i: number, to: number) => { let depth = 0; for (let n = i; n < to; n++) { if (list[n].text === "(") depth++; if (list[n].text === ")" && --depth === 0) return n; } return to; };
  read(0, list.length);
  return blocks;
}
function names(part: Word[]): Set<string> {
  const out = new Set<string>();
  let listing = false;
  for (let i = 0; i < part.length; i++) {
    const word = up(part[i]);
    const starts = word === "FROM" && up(part[i - 1]) !== "DISTINCT" || word === "JOIN" || word === "UPDATE" && up(part[i - 1]) !== "FOR" && up(part[i - 1]) !== "DO" && up(part[i - 1]) !== "KEY" || listing && word === ",";
    if (["WHERE", "GROUP", "ORDER", "SET", "RETURNING", "HAVING", "LIMIT", "SELECT"].includes(word)) listing = false;
    if (!starts) continue;
    if (word === "FROM") listing = true;
    let at = i + 1;
    while (["ONLY", "LATERAL"].includes(up(part[at]))) at++;
    if (part[at]?.text !== "()" && !isName(part[at]) && part[at]?.text !== UNKNOWN) continue;
    let table = part[at++].text;
    while (part[at]?.text === ".") { table = part[at + 1]?.text ?? table; at += 2; }
    if (part[at]?.text === "()") at++;  // a function's brackets
    if (up(part[at]) === "WITH") at += 2;
    if (up(part[at]) === "AS") at++;
    out.add((isName(part[at]) ? part[at].text : table).toLowerCase());
  }
  return out;
}
