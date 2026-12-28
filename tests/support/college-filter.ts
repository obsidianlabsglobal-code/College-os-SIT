// Reads one SQL text and says which rows of college-owned tables it can reach without the college being named. A table counts as held to
// one college when its institution_id is equal to a parameter, or to the institution_id of a table that is itself held (through any chain
// of joins). An OR beside the filter, a filter in a LEFT JOIN of another table, or one inside NOT or CASE does not count.
import { UNKNOWN } from "./sql-texts";

type Token = string | Token[];
const words = /--[^\n]*|\/\*[\s\S]*?\*\/|[eE]?'(?:[^']|'')*'|"((?:[^"]|"")*)"|\$(?:\d+|\u0001)|\u0001|[A-Za-z_][\w$]*|\d+(?:\.\d+)?|::|<=|>=|<>|!=|\|\||->>|->|#>>|[^\s]/g;
const TEXT = "'", PARAM = "$";

function tokens(sql: string): Token[] {
  const top: Token[] = [], open = [top];
  for (const [word, quoted] of sql.matchAll(words)) {
    if (word.startsWith("--") || word.startsWith("/*")) continue;
    const here = open.at(-1)!;
    if (word === "(") { const group: Token[] = []; here.push(group); open.push(group); }
    else if (word === ")") { if (open.length > 1) open.pop(); }
    else here.push(quoted !== undefined ? /^[a-z_]\w*$/.test(quoted) && !reserved.has(quoted.toUpperCase()) ? quoted : `"${quoted}` : /^e?'/i.test(word) ? TEXT : word.startsWith("$") ? PARAM : word);
  }
  return top;
}
const is = (token: Token | undefined, ...names: string[]) => typeof token === "string" && names.some(n => n.toUpperCase() === token.toUpperCase());
const name = (token: Token | undefined): token is string => typeof token === "string" && (/^["A-Za-z_][\w$ ]*$/.test(token) || token === UNKNOWN);
const reserved = new Set(`ON WHERE JOIN LEFT RIGHT FULL INNER CROSS NATURAL USING GROUP ORDER LIMIT OFFSET HAVING UNION EXCEPT INTERSECT SET VALUES SELECT RETURNING FOR WINDOW AS AND OR NOT LATERAL FROM FETCH
  TABLESAMPLE WITH ORDINALITY DEFAULT CONFLICT DO OVERRIDING UPDATE INSERT DELETE TO CASE END ALL DISTINCT IN ANY`.split(/\s+/));
const query = (group: Token | undefined): group is Token[] => Array.isArray(group) && (is(group[0], "SELECT", "WITH", "INSERT", "UPDATE", "DELETE", "VALUES") || group.length === 1 && query(group[0]));

type Table = { alias: string; table: string; owned: boolean; held: boolean; same: Table[] };
type Scope = { tables: Table[]; made: Set<string> };
export type Miss = { table: string; alias: string };

export function collegeMisses(sql: string, owned: ReadonlySet<string>): Miss[] {
  const misses: Miss[] = [];
  const top = tokens(sql);
  // A part of a statement, kept in a constant: read as the statement it becomes. What it joins to is checked where it is used.
  if (is(top[0], "FROM")) top.unshift("SELECT", "1");
  else if (is(top[0], "JOIN", "LEFT", "INNER", "CROSS")) top.unshift("SELECT", "1", "FROM", UNKNOWN, []);
  read(top, []);
  return misses;

  function read(items: Token[], outer: Scope[]) {
    let part: Token[] = [];
    const parts = [part];
    for (const item of items) if (is(item, "UNION", "INTERSECT", "EXCEPT", ";")) parts.push(part = []); else if (!(part.length === 0 && is(item, "ALL", "DISTINCT"))) part.push(item);
    const made: Scope = { tables: [], made: new Set() };
    for (const one of parts) statement(one, [made, ...outer], made);
  }
  function statement(part: Token[], outer: Scope[], made: Scope) {
    let at = 0;
    if (is(part[0], "WITH")) {
      at = is(part[1], "RECURSIVE") ? 2 : 1;
      for (;;) {
        const cte = part[at++];
        if (Array.isArray(part[at])) at++;
        if (!name(cte) || !is(part[at], "AS")) return;
        at++;
        while (is(part[at], "NOT", "MATERIALIZED")) at++;
        made.made.add(cte.toLowerCase());
        if (Array.isArray(part[at])) read(part[at] as Token[], outer);
        at++;
        if (is(part[at], ",")) at++; else break;
      }
    }
    const rest = part.slice(at);
    if (rest.length === 1 && Array.isArray(rest[0])) return read(rest[0], outer);
    if (!is(rest[0], "SELECT", "INSERT", "UPDATE", "DELETE")) return inside(rest, outer);
    body(rest, outer);
  }
  /** Statements inside brackets of something that is not a statement itself. */
  function inside(items: Token[], outer: Scope[]) {
    for (const item of items) if (Array.isArray(item)) { if (query(item)) read(item, outer); else inside(item, outer); }
  }
  function body(items: Token[], outer: Scope[]) {
    const scope: Scope = { tables: [], made: new Set() }, scopes = [scope, ...outer];
    const made = (table: string) => scopes.some(s => s.made.has(table));
    const add = (table: string, alias: string) => {
      const known = table.toLowerCase(), one: Table = { alias: alias.toLowerCase(), table: known, owned: (owned.has(known) || known === UNKNOWN) && !made(known), held: false, same: [] };
      if (!one.owned) one.held = true;
      scope.tables.push(one);
      return one;
    };
    const find = (alias: string): Table | null => { for (const s of scopes) { const t = s.tables.find(x => x.alias === alias.toLowerCase()); if (t) return t; } return null; };
    /** The college column standing at this place: the table it belongs to, "held" for a value or a table read elsewhere, null for anything else. */
    const college = (list: Token[], i: number, step: 1 | -1): Table | "held" | null => {
      const [a, b, c] = step === 1 ? [list[i], list[i + 1], list[i + 2]] : castless(list, i);
      if (step === 1 ? b === "." : b === ".") {
        const [alias, column] = step === 1 ? [a, c] : [c, a];
        if (typeof alias !== "string" || typeof column !== "string") return null;
        if (alias === UNKNOWN) return "held";
        const t = find(alias);
        if (column.toLowerCase() === "institution_id" || t?.table === "institution" && column.toLowerCase() === "id") return t ? t.owned ? t : "held" : "held";
        return t && !t.owned || !t && column !== UNKNOWN ? "held" : null;
      }
      if (is(a, "institution_id")) return scope.tables.find(t => t.owned && t.table !== "institution") ?? "held";
      if (is(a, "id") && scope.tables.length === 1 && scope.tables[0].table === "institution") return scope.tables[0];
      if (a === PARAM || a === UNKNOWN || a === TEXT) return "held";
      if (step === 1 && is(a, "ANY") || Array.isArray(a) && query(a)) return "held";
      return null;
    };
    const castless = (list: Token[], i: number): (Token | undefined)[] => { while (list[i - 1] === "::") i -= 2; return [list[i], list[i - 1], list[i - 2]]; };
    const equal = (left: Table | "held" | null, right: Table | "held" | null, only: Table | null) => {
      if (!left || !right) return;
      for (const [a, b] of [[left, right], [right, left]] as const) if (a !== "held" && scope.tables.includes(a) && (!only || a === only)) {
        // Tied to a table of the statement around this one: that table is judged there.
        if (b === "held" || !scope.tables.includes(b)) a.held = true; else a.same.push(b);
      }
    };
    /** The conditions that every row must meet. */
    const conditions = (list: Token[], only: Table | null) => {
      let choice = 0;
      // An OR inside CASE … END belongs to that choice; any other one lets rows in past the filter.
      for (const item of list) { if (is(item, "CASE")) choice++; else if (is(item, "END")) choice--; else if (!choice && is(item, "OR")) return; }
      list.forEach((item, i) => {
        if (is(item, "CASE")) choice++; else if (is(item, "END")) choice--;
        if (choice) return;
        const next = list[i + 1];
        if (item === "=") {
          const left = list[i - 1];
          if (Array.isArray(left) && Array.isArray(next) && !query(left) && !(name(list[i - 2]) && !reserved.has(String(list[i - 2]).toUpperCase()))) {
            const [a, b] = [columns(left), query(next) ? null : columns(next)];
            a.forEach((column, n) => equal(college(column, 0, 1), b ? b[n] ? college(b[n], 0, 1) : null : "held", only));
          } else equal(college(list, i - 1, -1), college(list, i + 1, 1), only);
        } else if (is(item, "IN") && Array.isArray(next) && !is(list[i - 1], "NOT")) {
          const left = list[i - 1];
          if (Array.isArray(left)) columns(left).forEach(column => equal(college(column, 0, 1), "held", only)); else equal(college(list, i - 1, -1), "held", only);
        } else if (Array.isArray(item) && !query(item) && (i === 0 || is(list[i - 1], "AND", "WHERE", "ON"))) conditions(item, only);
      });
    };
    let i = 0;
    /** One table (or what stands for one) in FROM, and its short name. */
    const relation = (list: Token[], from: number): [number, Table[]] => {
      let at = from;
      while (is(list[at], "ONLY", "LATERAL")) at++;
      const first = list[at++], found: Table[] = [];
      if (Array.isArray(first) && !query(first)) return [at, joins(first)];
      let table = "", called = false;
      if (typeof first === "string") { table = first; while (list[at] === ".") { table = String(list[at + 1]); at += 2; } if (Array.isArray(list[at])) { called = true; at++; } }
      if (is(list[at], "WITH") && is(list[at + 1], "ORDINALITY")) at += 2;
      if (is(list[at], "AS")) at++;
      const alias = name(list[at]) && !reserved.has(String(list[at]).toUpperCase()) ? String(list[at++]) : table;
      if (Array.isArray(list[at]) && !is(list[at - 1], "USING")) at++;
      found.push(add(called || !table ? "(made here)" : table, alias));
      return [at, found];
    };
    function joins(list: Token[]): Table[] {
      const all: Table[] = [], filters: [Token[], Table | null][] = [];
      let at = 0, left = false;
      const take = () => { const [after, found] = relation(list, at); at = after; all.push(...found); return found; };
      let last = take();
      while (at < list.length) {
        const token = list[at];
        if (is(token, "LEFT")) { left = true; at++; }
        else if (is(token, "JOIN") || token === ",") { at++; last = take(); if (token === ",") left = false; }
        else if (is(token, "ON")) {
          let end = ++at, choice = 0;
          while (end < list.length && (choice || !is(list[end], "LEFT", "RIGHT", "FULL", "INNER", "CROSS", "JOIN", ",") || is(list[end], "LEFT", "RIGHT") && Array.isArray(list[end + 1]))) { if (is(list[end], "CASE")) choice++; if (is(list[end], "END")) choice--; end++; }
          filters.push([list.slice(at, end), left ? last[0] : null]); at = end; left = false;
        } else if (is(token, "USING") && Array.isArray(list[at + 1])) {
          if ((list[at + 1] as Token[]).some(c => is(c, "institution_id"))) for (const t of last) for (const other of all) if (t !== other) { t.same.push(other); if (!left) other.same.push(t); }
          at += 2; left = false;
        } else at++;
      }
      pending.push(...filters);
      return all;
    }
    const pending: [Token[], Table | null][] = [];
    const clause = (list: Token[], from: number, ...ends: string[]) => { let end = from; while (end < list.length && !(is(list[end], ...ends) && !(is(list[end], "FROM") && is(list[end - 1], "DISTINCT")) && !(is(list[end], "FOR") && !is(list[end + 1], "UPDATE", "SHARE", "NO", "KEY")))) end++; return end; };
    const stops = ["WHERE", "GROUP", "ORDER", "LIMIT", "OFFSET", "HAVING", "RETURNING", "FOR", "WINDOW", "FETCH", "SET"];

    if (is(items[0], "INSERT")) {
      let table = String(items[2]); i = 3;
      if (is(items[i], "AS")) i += 2;
      const listed = Array.isArray(items[i]) ? columns(items[i] as Token[]).map(c => String(c[0]).toLowerCase()) : null;
      if (listed) i++;
      table = table.toLowerCase();
      // A new row that does not say its college would be refused by the database; it is said here because it is easy to see.
      if (owned.has(table) && table !== "institution" && !(listed?.includes("institution_id") || listed?.includes(UNKNOWN))) misses.push({ table, alias: "new row" });
      while (is(items[i], "OVERRIDING", "SYSTEM", "USER", "VALUE")) i++;
      const conflict = items.findIndex((item, n) => n >= i && is(item, "ON") && is(items[n + 1], "CONFLICT"));
      const source = items.slice(i, conflict < 0 ? undefined : conflict);
      if (source.length) statement(source, outer, { tables: [], made: new Set() });
      if (conflict >= 0) inside(items.slice(conflict), [{ tables: [{ alias: table, table, owned: false, held: true, same: [] }, { alias: "excluded", table, owned: false, held: true, same: [] }], made: new Set() }, ...outer]);
      return;
    }
    if (is(items[0], "UPDATE")) relation(items, 1);
    if (is(items[0], "DELETE")) relation(items, 2);
    const from = is(items[0], "DELETE") ? items.findIndex((x, n) => n > 2 && is(x, "USING")) : clause(items, 1, "FROM", "WHERE");
    if (from > 0 && is(items[from], "FROM", "USING")) joins(items.slice(from + 1, clause(items, from + 1, ...stops)));
    const where = clause(items, 1, "WHERE");
    if (where < items.length) pending.push([items.slice(where + 1, clause(items, where + 1, "GROUP", "ORDER", "LIMIT", "OFFSET", "HAVING", "RETURNING", "FOR", "WINDOW", "FETCH")), null]);
    for (const [list, only] of pending) conditions(list, only);
    // The college travels from table to table until nothing changes.
    for (let changed = true; changed;) { changed = false; for (const t of scope.tables) if (!t.held && t.same.some(other => other.held)) t.held = changed = true; }
    for (const t of scope.tables) if (!t.held) misses.push({ table: t.table, alias: t.alias });
    inside(items, scopes);
  }
}
/** The parts of a bracketed list, by its commas. */
function columns(list: Token[]): Token[][] {
  const out: Token[][] = [[]];
  for (const item of list) if (item === ",") out.push([]); else out.at(-1)!.push(item);
  return out;
}
