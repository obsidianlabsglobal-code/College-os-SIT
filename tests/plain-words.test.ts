import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

// The words people read on the ten pages used most: a student's home, attendance, bus, notices and new request; a teacher's home, class roll,
// marks entry and leave; the office's student approvals. None of the words below, which a first-year student would have to ask about.
const files = globSync(["app/page.tsx", "app/home/*.tsx", "app/semester-note.tsx", "app/experience/first-steps.tsx", "app/experience/walkthrough.tsx", "app/attendance/**/*.tsx",
  "app/timetable/page.tsx", "app/timetable/forecast.tsx", "app/transport/{page,your-bus,week-trips,alerts-prompt,timeline,rider-schedule,seat-availability,stop-place,lost-items}.tsx", "app/notices/*.tsx", "app/requests/*.tsx",
  "app/marks/*.tsx", "app/leave/page.tsx", "app/approvals/students/*.tsx", "lib/home.ts", "lib/home-*.ts"]);
const hard = /\b(workspaces?|institution(al|s)?|rosters?|cohorts?|offerings?|tenants?|deterministic|evidence|governance|SLA|queue[ds]?|provision(ed|ing)?|authori[sz]ed|entitlements?|AURA|NEXUS|CLUBVERSE|modules?|configured?|metadata|revisions?|scopes?|instances?|lifecycle|escalate[ds]?|deployments?|adapters?|workers?|pilot)\b/i;

/** What a page can put on the screen: text between tags, words in labels, and sentences kept in strings. Not SQL, class names, keys or addresses. */
function shown(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), out: string[] = [];
  const add = (node: ts.Node, text: string) => {
    if (hard.test(text)) out.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${text.trim().replace(/\s+/g, " ").slice(0, 140)}`);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const attribute = ts.isJsxAttribute(node.parent) ? node.parent.name.getText() : "";
      const sentence = /[a-z] [a-z]/i.test(node.text) && !/^[#.[]/.test(node.text) && !/\b(SELECT|FROM|WHERE|JOIN|INSERT|UPDATE|AND [a-z]\.|ORDER BY)\b/.test(node.text);
      if (!/^(className|href|id|name|value|key|action|operation|type|d|viewBox)$/.test(attribute) && (sentence || /^(label|title|hint|placeholder|alt|aria-label|heading|detail)$/.test(attribute))) add(node, node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

test("the ten pages used most hold no word that needs explaining", () => {
  assert.ok(files.length >= 25, files.join());
  assert.deepEqual(files.flatMap(shown), []);
});
