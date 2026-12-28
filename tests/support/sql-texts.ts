// Every SQL text in lib/ and app/, read from the source itself: string literals, templates and joined strings, with the constants and
// small helper functions they are made of put in place (also from other files). What cannot be known without running the code becomes
// UNKNOWN. A text with a choice in it (a ? b : c) is read both ways. Nothing is run and no type checker is needed.
import { globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";

export const UNKNOWN = "\u0001";
/** With `marks`, where the text of a helper function begins and ends, and where what was handed to it stands. */
export const MARK = { helper: "\u0002", helperEnd: "\u0003", given: "\u0004", givenEnd: "\u0005" };
export type SqlText = { file: string; line: number; /** The function the text stands in, or the constant that holds it. */ where: string; text: string };

type Bound = Map<string, string>;
const isFunction = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionDeclaration | ts.FunctionExpression | ts.MethodDeclaration =>
  ts.isArrowFunction(node) || ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node);
const sends = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && /(^|\.)(query|readQuery)$/.test(node.expression.getText());
const plain = (node: ts.Expression): ts.Expression => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) ? plain(node.expression) : node;

export class Sources {
  private files = new Map<string, ts.SourceFile | null>();
  /** Constants and functions whose text was put into another one: they are read there, with what surrounds them. */
  private used = new Set<ts.Node>();
  constructor(private readonly root: string, private readonly given: Record<string, string> = {}, private readonly marks = false) {}
  file(path: string) {
    if (!this.files.has(path)) {
      let text: string | null = this.given[path] ?? null;
      if (text === null && !Object.keys(this.given).length) try { text = readFileSync(join(this.root, path), "utf8"); } catch { text = null; }
      this.files.set(path, text === null ? null : ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
    }
    return this.files.get(path)!;
  }
  /** What a name stands for at this place: a constant's value or a function, here or in the file it is imported from. */
  private find(name: string, from: ts.Node): ts.Node | null {
    for (let at: ts.Node | undefined = from; at; at = at.parent) {
      if (isFunction(at) && at.parameters.some(p => p.name.getText() === name)) return null;
      if (!ts.isBlock(at) && !ts.isSourceFile(at) && !ts.isCaseClause(at)) continue;
      for (const s of at.statements) {
        if (ts.isFunctionDeclaration(s) && s.name?.text === name) return s;
        if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.name.text === name) return s.declarationList.flags & ts.NodeFlags.Const && d.initializer ? plain(d.initializer) : null;
        if (ts.isImportDeclaration(s) && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings)) for (const e of s.importClause.namedBindings.elements)
          if (e.name.text === name) return this.exported((s.moduleSpecifier as ts.StringLiteral).text, from.getSourceFile().fileName, (e.propertyName ?? e.name).text);
      }
    }
    return null;
  }
  private exported(module: string, from: string, name: string): ts.Node | null {
    if (!module.startsWith(".")) return null;
    const base = join(dirname(from), module);
    const file = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].map(p => this.file(p)).find(Boolean);
    if (!file) return null;
    for (const s of file.statements) if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause) && s.moduleSpecifier)
      for (const e of s.exportClause.elements) if (e.name.text === name) return this.exported((s.moduleSpecifier as ts.StringLiteral).text, file.fileName, (e.propertyName ?? e.name).text);
    return this.find(name, file);
  }
  /** The text an expression makes. `first` picks the first side of every choice, otherwise the second. */
  text(node: ts.Node, first: boolean, bound: Bound = new Map(), depth = 0): string {
    if (depth > 14) return UNKNOWN;
    const go = (n: ts.Node, b = bound) => this.text(n, first, b, depth + 1);
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(s => go(s.expression) + s.literal.text).join("");
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) return go(node.expression);
    if (ts.isConditionalExpression(node)) return go(first ? node.whenTrue : node.whenFalse);
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return go(node.left) + go(node.right);
      if ([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) return go(first ? node.left : node.right);
      return UNKNOWN;
    }
    if (ts.isIdentifier(node)) {
      if (bound.has(node.text)) return bound.get(node.text)!;
      const is = this.find(node.text, node);
      if (is) this.used.add(is);
      return is && !isFunction(is) ? this.text(is, first, new Map(), depth + 1) : UNKNOWN;
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const is = this.find(node.expression.text, node);
      if (is && ts.isObjectLiteralExpression(is)) for (const p of is.properties) if (ts.isPropertyAssignment(p) && p.name.getText() === node.name.text) { this.used.add(plain(p.initializer)); return this.text(p.initializer, first, new Map(), depth + 1); }
      return UNKNOWN;
    }
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "join") {
        const list = plain(node.expression.expression), between = node.arguments[0] ? go(node.arguments[0]) : ",";
        return ts.isArrayLiteralExpression(list) ? list.elements.map(e => go(e)).join(between) : UNKNOWN;
      }
      if (!ts.isIdentifier(node.expression)) return UNKNOWN;
      const is = this.find(node.expression.text, node);
      if (!is || !isFunction(is) || !is.body) return UNKNOWN;
      const inside: Bound = new Map();
      is.parameters.forEach((p, n) => {
        if (!ts.isIdentifier(p.name)) return;
        const arg = node.arguments[n];
        inside.set(p.name.text, arg ? this.marks ? MARK.given + go(arg) + MARK.givenEnd : go(arg) : p.initializer ? this.text(p.initializer, first, inside, depth + 1) : UNKNOWN);
      });
      const made = (body: ts.Node) => { this.used.add(body); const text = this.text(body, first, inside, depth + 1); return this.marks ? MARK.helper + text + MARK.helperEnd : text; };
      if (!ts.isBlock(is.body)) return made(is.body);
      const returns = is.body.statements.filter(ts.isReturnStatement);
      if (returns.length !== 1 || !returns[0].expression) return UNKNOWN;
      return made(returns[0].expression);
    }
    return UNKNOWN;
  }
  /** Calls whose whole text is unknown here, so that nothing about it was checked. */
  readonly unread: { file: string; line: number; where: string }[] = [];
  /** Every text of these files that holds a statement or a part of one that names a table. */
  texts(paths: string[]): SqlText[] {
    const found: (SqlText & { node: ts.Node; sent: boolean })[] = [];
    for (const path of paths) {
      const file = this.file(path);
      if (!file) continue;
      const read = (node: ts.Node, sent: boolean) => {
        for (const text of new Set([this.text(node, true), this.text(node, false)])) if (/\b(FROM|JOIN|UPDATE|INTO)\s+["\w\u0001\u0002\u0004(]/.test(text) && /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM|JOIN|FROM)\b/.test(text))
          found.push({ file: path, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, where: whereOf(node), text, node, sent });
      };
      const visit = (node: ts.Node) => {
        const literal = ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
        // A joined string is read as a whole; its parts are not statements.
        if (literal && !(ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken) && !ts.isImportDeclaration(node.parent)) read(node, false);
        // query(someConstant) and query(someText(...)): the text as it is sent.
        if (sends(node) && node.arguments[0] && [true, false].some(first => !/[A-Za-z]{3}/.test(this.text(node.arguments[0], first)))) this.unread.push({ file: path, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, where: whereOf(node) });
        if (sends(node) && node.arguments[0] && !ts.isStringLiteralLike(node.arguments[0]) && !ts.isTemplateExpression(node.arguments[0])) read(node.arguments[0], true);
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    const inside = (node: ts.Node) => {
      for (let at: ts.Node | undefined = node; at; at = at.parent) { if (this.used.has(at)) return true; if (sends(at)) return false; }
      return false;
    };
    return found.filter(t => t.sent || !inside(t.node)).map(({ file, line, where, text }) => ({ file, line, where, text }));
  }
}
function whereOf(node: ts.Node): string {
  let name = "";
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name) name = at.name.text;
    else if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) && at.parent.parent.parent && ts.isSourceFile(at.parent.parent.parent)) name = at.name.text;
    else if (ts.isMethodDeclaration(at) || ts.isClassDeclaration(at)) name = at.name?.getText() ?? name;
    // A handler in a table of handlers goes by its own name.
    else if (ts.isPropertyAssignment(at) && !name && isFunction(plain(at.initializer))) return at.name.getText().replace(/["']/g, "");
    if ((ts.isMethodDeclaration(at) && ts.isObjectLiteralExpression(at.parent))) return at.name.getText().replace(/["']/g, "");
  }
  return name || "(file)";
}

export function sqlTexts(root = resolve(import.meta.dirname, "../.."), marks = false): { texts: SqlText[]; unread: Sources["unread"] } {
  const sources = new Sources(root, {}, marks);
  const paths = globSync(["lib/**/*.ts", "lib/**/*.tsx", "app/**/*.ts", "app/**/*.tsx"], { cwd: root }).map(p => p.replace(/\\/g, "/")).filter(p => !p.endsWith(".d.ts")).sort();
  return { texts: sources.texts(paths), unread: sources.unread };
}
