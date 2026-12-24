// Lists every entry point a browser can reach (exported server actions, "use server" files and route handlers) and, by following
// the TypeScript call graph into lib/, says which guards their code contains. It proves the presence of a check, not that the
// check is right; entries without all three (session, role, college) are judged by hand in scripts/maturity.py. Output: JSON on stdout.
//   npx tsx scripts/audit-entrypoints.ts > entrypoints.json
import { globSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "typescript";

const root = process.cwd();
const files = globSync(["app/**/*.{ts,tsx}", "lib/**/*.ts", "scripts/worker.ts"]).map(f => `${root}/${f}`);
const config = ts.parseJsonConfigFileContent(JSON.parse(readFileSync("tsconfig.json", "utf8")), ts.sys, root);
const program = ts.createProgram(files, { ...config.options, noEmit: true });
const checker = program.getTypeChecker();

type Unit = { key: string; name: string; file: string; line: number; text: string; node: ts.Node; uses: Set<string>; exported: boolean };
const units = new Map<string, Unit>();
const keyOf = (node: ts.Node) => `${relative(root, node.getSourceFile().fileName)}#${node.pos}`;
const own = (f: ts.SourceFile) => !f.isDeclarationFile && !f.fileName.includes("node_modules");

for (const source of program.getSourceFiles().filter(own)) {
  for (const statement of source.statements) {
    const exported = ts.canHaveModifiers(statement) && !!ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
    const add = (node: ts.Node, name: string) => units.set(keyOf(node), { key: keyOf(node), name, file: relative(root, source.fileName),
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.getText(), node, uses: new Set(), exported });
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))) add(statement, statement.name?.text ?? "default");
    else if (ts.isVariableStatement(statement)) for (const d of statement.declarationList.declarations) add(d, d.name.getText());
  }
}
for (const unit of units.values()) {
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node)) {
      let symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      for (const d of symbol?.declarations ?? []) {
        const key = keyOf(d);
        if (key !== unit.key && units.has(key)) unit.uses.add(key);
      }
    }
    // const { name } = await import("..."): follow the names taken from our own module.
    if (ts.isObjectBindingPattern(node) && ts.isVariableDeclaration(node.parent) && /\bimport\(/.test(node.parent.initializer?.getText() ?? "")) {
      const type = checker.getTypeAtLocation(node.parent.initializer!);
      for (const element of node.elements) for (const d of type.getProperty((element.propertyName ?? element.name).getText())?.declarations ?? [])
        if (units.has(keyOf(d))) unit.uses.add(keyOf(d));
    }
    ts.forEachChild(node, visit);
  };
  visit(unit.node);
}
const closures = new Map<string, Set<string>>();
const closure = (key: string) => {
  const known = closures.get(key);
  if (known) return known;
  const seen = new Set<string>([key]);
  const queue = [key];
  while (queue.length) for (const next of units.get(queue.pop()!)!.uses) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  closures.set(key, seen);
  return seen;
};
const textOf = (keys: Iterable<string>) => [...keys].map(k => units.get(k)!.text).join("\n");
const WRITE = /\b(INSERT INTO|UPDATE\s+(?!SKIP|OF)[a-z_"]+\s+(?:[a-z]+\s+)?SET|DELETE FROM)\b/;
const facts = (text: string) => ({
  reads: /\bSELECT\b/.test(text), writes: WRITE.test(text),
  role: /\.role\b|\brole\s*(?:=|IN|in|===|!==)|holdsRole|requireRole/.test(text),
  tenant: /\.institution\b|institution_id/.test(text),
  audit: /\baudit\(|recordTransition\(|INTO audit_event/.test(text),
});
// Everything the shared helpers mention would make every closure look guarded, so facts skip these plumbing units.
const plumbing = new Set([...units.values()].filter(u => /^lib\/(scope|db|db-connect|database-target|auth|locale-format|suspension-sql)\.ts$/.test(u.file)).map(u => u.key));
const lean = (key: string) => [...closure(key)].filter(k => !plumbing.has(k) || k === key);

const entry = [...units.values()].filter(u => u.exported && u.file.startsWith("app/") &&
  (/\/route\.ts$/.test(u.file) ? /^(GET|POST|PUT|PATCH|DELETE)$/.test(u.name)
    : /^\s*["']use server["']/.test(program.getSourceFile(`${root}/${u.file}`)!.getFullText()) && ts.isFunctionLike(u.node)));
const row = (u: Unit) => {
  const names = [...closure(u.key)].map(k => units.get(k)!);
  const direct = [...u.uses].map(k => units.get(k)!).filter(x => x.file.startsWith("lib/") && !plumbing.has(x.key) && (ts.isFunctionDeclaration(x.node) || /=>/.test(x.text)));
  const signedIn = names.some(n => n.file === "lib/scope.ts" && (n.name === "scope" || n.name === "account")) || /getSession/.test(textOf(closure(u.key)));
  const f = facts(textOf(lean(u.key)));
  return { kind: u.file.endsWith("route.ts") ? "route" : "action", name: u.name, file: u.file, line: u.line, signedIn, ...f,
    calls: direct.map(d => ({ name: d.name, file: d.file, line: d.line, ...facts(textOf(lean(d.key))) })) };
};
// Exported lib functions that write and take a scope or actor: does their own code (with helpers) look at the role and tenant?
const services = [...units.values()].filter(u => u.exported && u.file.startsWith("lib/") && ts.isFunctionLike(u.node) && !plumbing.has(u.key))
  .map(u => ({ name: u.name, file: u.file, line: u.line, scoped: /^\S*[^)]*\b(scope|current|actor|s|viewer)\??\s*:\s*(?:Pick<)?Scope/.test(u.text.slice(0, 600)), ...facts(textOf(lean(u.key))) }));
// Pages and the lib files each one reaches (for the maturity register).
const pages = [...units.values()].filter(u => /^app\/(.*\/)?page\.tsx$/.test(u.file) && u.exported && /default/.test(u.text.slice(0, 40)))
  .map(u => { const reach = [...closure(u.key)].map(k => units.get(k)!); return { file: u.file, reach: [...new Set(reach.map(r => r.file))], ...facts(textOf(lean(u.key))), signedIn: reach.some(r => r.file === "lib/scope.ts") }; });
const reachable = new Set<string>([...entry, ...[...units.values()].filter(u => u.file.startsWith("app/") || u.file === "scripts/worker.ts" || u.file === "lib/worker-pass.ts")].flatMap(u => [...closure(u.key)]));
const unreached = [...units.values()].filter(u => u.exported && u.file.startsWith("lib/") && ts.isFunctionLike(u.node) && !reachable.has(u.key)).map(u => ({ name: u.name, file: u.file, line: u.line }));
const entryFiles = entry.map(u => ({ name: u.name, file: u.file, reach: [...new Set([...closure(u.key)].map(k => units.get(k)!.file))] }));
// What each file's exports read, write and check, helpers included.
const exportsOf = new Map<string, Unit[]>();
for (const u of units.values()) if (u.exported && !plumbing.has(u.key)) exportsOf.set(u.file, [...exportsOf.get(u.file) ?? [], u]);
const fileFacts = Object.fromEntries([...exportsOf].map(([file, list]) => [file, facts(textOf(new Set(list.flatMap(u => lean(u.key)))))]));
console.log(JSON.stringify({ fileFacts, entries: entry.map(row), services, pages, unreached, entryFiles }, null, 1));
