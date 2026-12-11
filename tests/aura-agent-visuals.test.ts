// covers: Design Bible rows 315-321, 345 (charts drawn from an AURA agent's own result text)
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentVisuals, answerVisual, clocks, count, isoDate, percent, ratio, visualAgents } from "../lib/aura/agent-visuals";

// Fictional result text in the exact shapes the agents write; nothing here reads the database.

test("readers take figures back out of the text an agent wrote", () => {
  assert.deepEqual(ratio("3 of 5 milestones done"), { value: 3, max: 5 });
  assert.deepEqual(ratio("12 out of 20"), { value: 12, max: 20 });
  assert.equal(ratio("no figures here"), null);
  assert.equal(percent("Attendance 72.5% (minimum 75%)"), 72.5);
  assert.equal(count("Reassign 3 open tasks", "open tasks?"), 3);
  assert.deepEqual(clocks("11 Dec 2026, 10:00 am to 4:30 pm"), [600, 990]);
  assert.deepEqual(clocks("Shift 1 · 09:00 to 13:30"), [540, 810]);
  assert.deepEqual(clocks("Dec 11, 2026, 10:00 AM"), [600]);
  assert.equal(isoDate("Due 11 Dec 2026, 10:00 am"), "2026-12-11");
  assert.equal(isoDate("Closes Dec 3, 2026 (in 2 days)"), "2026-12-03");
  assert.equal(isoDate("Week of 2026-12-07"), "2026-12-07");
  const kannada = new Intl.DateTimeFormat("kn-IN", { dateStyle: "medium", timeZone: "UTC" }).format(Date.UTC(2026, 11, 11));
  assert.equal(isoDate(kannada), "2026-12-11");
  assert.equal(isoDate("No date"), null);
});

test("every agent family has at least one agent with a chart", () => {
  for (const prefix of ["AGST", "AGFT", "AGHD", "AGEX", "AGOF", "AGCM", "AGCP"])
    assert.ok(visualAgents.some(id => id.startsWith(prefix)), prefix);
});

test("a result without the figures a chart needs gives no chart, and an unknown agent none", () => {
  assert.deepEqual(agentVisuals("AGHD-007", [{ heading: "Busiest rooms and labs", items: [] }], "2026-12-11"), []);
  assert.deepEqual(agentVisuals("AGST-999", [{ heading: "Anything", items: [{ title: "3 of 4", detail: "" }] }], "2026-12-11"), []);
});

test("study planner, rubric and workflow results become calendar blocks, a rubric matrix and a state graph", () => {
  const [calendar, matrix] = agentVisuals("AGST-004", [
    { heading: "Revision plan", items: [
      { title: "12 Dec 2026 at 18:00 · 45 minutes", detail: "Signals · before Midterm on 15 Dec 2026" },
      { title: "13 Dec 2026 at 18:00 · 45 minutes", detail: "Filters · before Midterm on 15 Dec 2026" },
    ] },
  ], "2026-12-11");
  assert.equal(calendar.kind, "calendar");
  assert.deepEqual(calendar.kind === "calendar" && calendar.blocks.map(block => [block.day, block.start, block.end, block.label]),
    [["2026-12-12", 1080, 1125, "Signals"], ["2026-12-13", 1080, 1125, "Filters"]]);
  assert.equal(matrix.kind, "matrix");
  assert.deepEqual(matrix.kind === "matrix" && matrix.rows, [{ label: "Signals", cells: [45, null] }, { label: "Filters", cells: [null, 45] }]);

  const [rubric] = agentVisuals("AGFT-003", [{ heading: "Scoring sheet", items: [
    { title: "Clarity: 4 of 5", detail: "Saved score" }, { title: "Method: ___ of 10", detail: "Not scored yet" }] }], "2026-12-11");
  assert.deepEqual(rubric, { kind: "rubric", title: "Rubric matrix: each criterion, scored so far", rows: [{ label: "Clarity", score: 4, max: 5 }, { label: "Method", score: null, max: 10 }] });

  const [graph] = agentVisuals("AGOF-009", [
    { heading: "States", items: [{ title: "Draft", detail: "First state" }, { title: "Approved", detail: "Final state" }, { title: "Review", detail: "Leads to Approved" }] },
    { heading: "Transition table", items: [{ title: "Draft → Review", detail: "" }, { title: "Review → Approved", detail: "" }, { title: "Review → Draft", detail: "" }] },
  ], "2026-12-11");
  assert.deepEqual(graph, { kind: "graph", title: "Workflow state graph", start: "Draft", finals: ["Approved"],
    edges: [{ from: "Draft", to: "Review" }, { from: "Review", to: "Approved" }, { from: "Review", to: "Draft" }] });
});

test("capacity, bracket and network results keep every figure the text states", () => {
  const [capacity] = agentVisuals("AGCP-005", [{ heading: "Busiest departure hours", items: [{ title: "07:00 to 07:59", detail: "3 trips · 14 boardings in 12 seats (117%)" }] }], "2026-12-11");
  assert.deepEqual(capacity.kind === "bars" && capacity.rows[0], { label: "07:00 to 07:59", value: 14, max: 12, note: "14 of 12 seats", tone: "low" });

  const [bracket] = agentVisuals("AGCM-010", [{ heading: "Round 1 · 11 Dec 2026", items: [
    { title: "Lions vs Tigers", detail: "Not scheduled yet. The sports office books the venue and official." }, { title: "Bears rests", detail: "No match this round." }] }], "2026-12-11");
  assert.deepEqual(bracket.kind === "bracket" && bracket.rounds, [{ label: "Round 1 · 11 Dec 2026", matches: [{ home: "Lions", away: "Tigers", played: false }], rest: "Bears" }]);

  const [network] = agentVisuals("AGCM-008", [{ heading: "Students who share these interests", items: [{ title: "Asha Sen", detail: "Interested in: robotics, signals" }] }], "2026-12-11");
  assert.deepEqual(network.kind === "network" && network.nodes, [{ label: "Asha Sen", group: "Student", links: ["robotics", "signals"] }]);
});

test("an AURA attendance answer becomes bars from its own lines", () => {
  const visual = answerVisual("list_my_attendance", "Your recorded attendance", [{ title: "Signals · Term 1 · 18 of 24 (75%)", detail: "Open timetable" }], "2026-12-11");
  assert.deepEqual(visual, { kind: "bars", title: "Your attendance in each course", unit: "classes", rows: [{ label: "Signals", value: 18, max: 24, note: "18 of 24 classes" }] });
  assert.equal(answerVisual("list_notices", "Notices", [{ title: "Exam notice", detail: "All" }], "2026-12-11"), null);
});
