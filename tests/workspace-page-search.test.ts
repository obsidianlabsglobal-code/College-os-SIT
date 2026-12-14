import assert from "node:assert/strict";
import { test } from "node:test";
import { findWorkspacePages } from "../lib/workspace-page-search";

const pages = [
  { label: "Transport", hint: "Your bus and pickup stop", group: "Every day" },
  { label: "Study materials", hint: "Notes for your subject", group: "Marks and learning" },
  { label: "Marks", hint: "Published internal marks", group: "Marks and learning" },
  { label: "Notices", hint: "Messages from your college", group: "Every day" },
];

test("page discovery understands familiar task words and multiword queries", () => {
  assert.deepEqual(findWorkspacePages(pages, " BUS pickup ").map(p => p.label), ["Transport"]);
  assert.deepEqual(findWorkspacePages(pages, "subject notes").map(p => p.label), ["Study materials"]);
});
test("exact page names rank above contextual matches", () => {
  assert.equal(findWorkspacePages(pages, "marks")[0]?.label, "Marks");
});
test("blank searches preserve order; unrelated or unauthorized pages are not invented", () => {
  assert.deepEqual(findWorkspacePages(pages, " "), pages);
  assert.deepEqual(findWorkspacePages(pages, "staff approvals"), []);
  assert.deepEqual(findWorkspacePages(pages.slice(1), "bus"), []);
});
