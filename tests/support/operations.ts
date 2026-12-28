// Reads from the source which operations every server action answers to. A page sends an action a form with a hidden "operation";
// the action, or the library function it hands the form to, compares it with a fixed word or checks it with a zod schema. This
// follows each exported action through the functions and schemas it hands the form to and collects those words. Nothing is run.
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";

type Unit = { name: string; node: ts.Node };
type Module = { file: string; source: ts.SourceFile; units: Map<string, ts.Node>; imports: Map<string, { file: string; name: string }>; exports: Map<string, { file: string; name: string }> };
const slash = (file: string) => file.replace(/\\/g, "/");
const modules = new Map<string, Module>();
const resolve = (from: string, to: string) => {
  if (!to.startsWith(".")) return null;
  const base = normalize(join(dirname(from), to));
  return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].map(slash).find(file => /\.tsx?$/.test(file) && existsSync(file)) ?? null;
};

function read(file: string): Module {
  const known = modules.get(file);
  if (known) return known;
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const made: Module = { file, source, units: new Map(), imports: new Map(), exports: new Map() };
  modules.set(file, made);
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) made.units.set(statement.name.text, statement);
    else if (ts.isVariableStatement(statement)) for (const d of statement.declarationList.declarations) {
      if (ts.isIdentifier(d.name)) made.units.set(d.name.text, d);
      else for (const e of d.name.elements) if (ts.isBindingElement(e) && ts.isIdentifier(e.name)) made.units.set(e.name.text, d);
    }
    else if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly && ts.isStringLiteral(statement.moduleSpecifier)) {
      const to = resolve(file, statement.moduleSpecifier.text), named = statement.importClause?.namedBindings;
      if (to && named && ts.isNamedImports(named)) for (const e of named.elements) if (!e.isTypeOnly) made.imports.set(e.name.text, { file: to, name: (e.propertyName ?? e.name).text });
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      const to = resolve(file, statement.moduleSpecifier.text);
      if (to) for (const e of statement.exportClause.elements) made.exports.set(e.name.text, { file: to, name: (e.propertyName ?? e.name).text });
    }
  }
  return made;
}
/** The function or constant behind a name used in this file. */
function find(module: Module, name: string): { module: Module; unit: Unit } | null {
  const node = module.units.get(name);
  if (node) return { module, unit: { name, node } };
  const next = module.imports.get(name) ?? module.exports.get(name);
  return next ? find(read(next.file), next.name) : null;
}

const isOperation = (node: ts.Expression): boolean => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ? isOperation(node.expression)
  : ts.isIdentifier(node) ? node.text === "operation" : ts.isPropertyAccessExpression(node) ? node.name.text === "operation"
  : ts.isCallExpression(node) && (node.arguments.some(a => ts.isStringLiteral(a) && a.text === "operation") || ts.isIdentifier(node.expression) && node.expression.text === "String" && node.arguments.length === 1 && isOperation(node.arguments[0]));
const literals = (node: ts.Node, into: Set<string>) => { if (ts.isStringLiteralLike(node)) into.add(node.text); else ts.forEachChild(node, child => literals(child, into)); };

/** The words this piece of code compares the operation with, or lets through a schema. */
function words(node: ts.Node, module: Module, into: Set<string>) {
  const visit = (n: ts.Node) => {
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(n.operatorToken.kind)) {
      if (isOperation(n.left) && ts.isStringLiteral(n.right)) into.add(n.right.text);
    } else if (ts.isSwitchStatement(n) && isOperation(n.expression)) for (const c of n.caseBlock.clauses) { if (ts.isCaseClause(c) && ts.isStringLiteral(c.expression)) into.add(c.expression.text); }
    else if (ts.isPropertyAssignment(n) && n.name.getText() === "operation") {
      if (ts.isCallExpression(n.initializer)) {
        const call = n.initializer;
        if (/^z\.(literal|enum)$/.test(call.expression.getText())) {
          const [first] = call.arguments;
          if (first && ts.isIdentifier(first)) { const list = find(module, first.text); if (list) literals(list.unit.node, into); } else if (first) literals(first, into);
        }
      }
    } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "includes" && n.arguments.length > 0 && isOperation(n.arguments[0])) {
      const list = n.expression.expression;
      if (ts.isIdentifier(list)) { const found = find(module, list.text); if (found) literals(found.unit.node, into); } else literals(list, into);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
}

/** Calls that give back what they were given in another shape, so the operation is still inside. */
const reshapes = /^(parse|safeParse|parseAsync|fromEntries|entries|String|trim|get|omit|assign)$/;
/** Does this expression still hold the operation the page sent? `form.get("title")` and `x.title` do not. */
function carries(node: ts.Node, names: Set<string>, own: Set<string>): boolean {
  if (ts.isIdentifier(node)) return names.has(node.text);
  if (ts.isPropertyAccessExpression(node)) return /^(operation|data)$/.test(node.name.text) && carries(node.expression, names, own);
  if (ts.isCallExpression(node)) {
    const on = ts.isPropertyAccessExpression(node.expression) ? node.expression : null, called = on ? on.name.text : ts.isIdentifier(node.expression) ? node.expression.text : "";
    if (called === "get" && on) return carries(on.expression, names, own) && node.arguments.some(a => ts.isStringLiteral(a) && a.text === "operation");
    if (called === "getAll" || called === "has") return false;
    return (reshapes.test(called) || own.has(called)) && (node.arguments.some(a => carries(a, names, own)) || !!on && carries(on.expression, names, own));
  }
  if (ts.isConditionalExpression(node)) return carries(node.whenTrue, names, own) || carries(node.whenFalse, names, own);
  if (ts.isObjectLiteralExpression(node)) {
    const said = node.properties.find(p => p.name?.getText() === "operation");
    if (said) return carries(said, names, own);
  }
  if (ts.isPropertyAssignment(node)) return carries(node.initializer, names, own);
  if (ts.isShorthandPropertyAssignment(node)) return names.has(node.name.text);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return false;
  return !!ts.forEachChild(node, child => carries(child, names, own) || undefined);
}
const bound = (name: ts.BindingName): string[] => ts.isIdentifier(name) ? [name.text] : name.elements.flatMap(e => ts.isBindingElement(e) && (e.dotDotDotToken || /^operation$/.test((e.propertyName ?? e.name).getText())) ? bound(e.name) : []);

export type Operation = { action: string; operation: string };
/** What the pages send: `<ActionForm action={x} operation="y">`, or a hidden field or button of that name inside a form. */
function sent(): Operation[] {
  return globSync("app/**/*.tsx").map(slash).flatMap(file => {
    const page = read(file), made: Operation[] = [];
    const attribute = (node: ts.JsxOpeningLikeElement, name: string) => node.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name)?.initializer;
    const values = (node: ts.Node | undefined) => {
      const into = new Set<string>();
      const visit = (n: ts.Node) => {
        if (ts.isStringLiteralLike(n)) into.add(n.text);
        else if (ts.isConditionalExpression(n)) { visit(n.whenTrue); visit(n.whenFalse); }
        else if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n)) { if (n.expression) visit(n.expression); }
      };
      if (node) visit(node);
      return [...into].filter(Boolean);
    };
    const visit = (n: ts.Node, action: string | null) => {
      const open = ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null;
      if (open) {
        const given = attribute(open, "action"), name = given && ts.isJsxExpression(given) && given.expression && ts.isIdentifier(given.expression) ? find(page, given.expression.text) : null;
        if (name && /^app\/.*[^x]$/.test(name.module.file) && /^\s*["']use server["']/.test(name.module.source.text)) action = `${name.module.file.replace(/^app\//, "")}#${name.unit.name}`;
        const field = attribute(open, "name");
        for (const operation of [...given ? values(attribute(open, "operation")) : [], ...field && ts.isStringLiteral(field) && field.text === "operation" ? values(attribute(open, "value")) : []]) if (action) made.push({ action, operation });
      }
      ts.forEachChild(n, child => visit(child, action));
    };
    visit(page.source, null);
    return made;
  });
}
/** Every exported server action with the operations it answers to; an action without any stands once, with an empty word. */
export function operations(): Operation[] {
  const pages = sent();
  return answered().flatMap(({ action, found }) => {
    const all = new Set([...found, ...pages.filter(p => p.action === action).map(p => p.operation)]);
    return all.size ? [...all].sort().map(operation => ({ action, operation })) : [{ action, operation: "" }];
  });
}
function answered(): { action: string; found: Set<string> }[] {
  const files = globSync("app/**/*.ts").map(slash).filter(file => /^\s*["']use server["']/.test(readFileSync(file, "utf8"))).sort();
  return files.flatMap(file => {
    const here = read(file), local = new Set([...here.units].filter(([, n]) => !(ts.isFunctionDeclaration(n) && n.modifiers?.length)).map(([name]) => name));
    return [...here.units].filter(([, node]) => ts.isFunctionDeclaration(node) && node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)).map(([name, node]) => {
      const found = new Set<string>(), seen = new Set<string>();
      /** A schema or list: its words, and those of the schemas it is made of. */
      const schema = (at: Module, unit: ts.Node) => {
        const key = `${at.file} ${unit.pos}`;
        if (seen.has(key)) return;
        seen.add(key);
        words(unit, at, found);
        const visit = (n: ts.Node) => { if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) { const next = find(at, n.text); if (next && ts.isVariableDeclaration(next.unit.node)) schema(next.module, next.unit.node); } ts.forEachChild(n, visit); };
        visit(unit);
      };
      /** A function that was handed the operation in the parameters `given` (all of them for the action itself). */
      const follow = (at: Module, unit: ts.Node, given: number[] | null) => {
        const run = ts.isVariableDeclaration(unit) && unit.initializer ? unit.initializer : unit;
        if (!ts.isFunctionDeclaration(run) && !ts.isArrowFunction(run) && !ts.isFunctionExpression(run)) return;
        const key = `${at.file} ${unit.pos} ${given}`;
        if (seen.has(key)) return;
        seen.add(key);
        const names = new Set(run.parameters.flatMap((p, n) => given && !given.includes(n) ? [] : bound(p.name)));
        words(unit, at, found);
        const inside = (n: ts.Node) => { if (ts.isVariableDeclaration(n) && n.initializer && carries(n.initializer, names, local)) for (const b of bound(n.name)) names.add(b); ts.forEachChild(n, inside); };
        inside(run);
        const visit = (n: ts.Node) => {
          if (ts.isCallExpression(n)) {
            const handed = n.arguments.flatMap((a, k) => carries(a, names, local) ? [k] : []);
            const root = (e: ts.Expression): string => ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) || ts.isCallExpression(e) ? root(e.expression) : "";
            const next = handed.length ? find(at, root(n.expression)) : null;
            if (next && ts.isIdentifier(n.expression)) {
              follow(next.module, next.unit.node, handed);
              // A shared helper that is given the form and the library function to hand it to.
              for (const a of n.arguments) { const passed = ts.isIdentifier(a) ? find(at, a.text) : null; if (passed) follow(passed.module, passed.unit.node, null); }
            } else if (next) schema(next.module, next.unit.node);
          }
          ts.forEachChild(n, visit);
        };
        visit(run);
      };
      follow(here, node, null);
      return { action: `${file.replace(/^app\//, "")}#${name}`, found };
    });
  });
}
