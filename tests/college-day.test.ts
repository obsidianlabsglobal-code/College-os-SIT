// covers: AD-004
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { actionMeasures } from "../lib/improvement";
import { collegeDay } from "../lib/time-format";

// The server's clock is UTC, so between midnight and 5:30 in the morning in India a UTC date is still yesterday's.
test("a date shown or compared is the college's day", () => {
  const early = new Date("2026-01-09T19:30:00Z");   // 1:00 AM on 10 January in India
  assert.equal(collegeDay(early), "2026-01-10");
  const action = { state: "done", closed_at: early, due_on: "2026-01-09", overdue: false, milestones: [] } as unknown as Parameters<typeof actionMeasures>[0][number];
  assert.equal(actionMeasures([action]).onTime, 0, "closed the day after it was due");
  assert.equal(actionMeasures([{ ...action, due_on: "2026-01-10" }]).onTime, 1);
});

test("no page or file takes today's date from UTC or shows a date in the server's time zone", () => {
  const found: string[] = [];
  for (const file of (readdirSync("app", { recursive: true }) as string[]).filter(f => /\.tsx?$/.test(f)))
    for (const [n, line] of readFileSync(join("app", file), "utf8").split("\n").entries())
      if (/new Date\(\)\.toISOString\(\)\.slice\(0, ?10\)/.test(line) || (/toLocaleDateString\(|new Intl\.DateTimeFormat\([^)]*\{[^}]*\}/.test(line) && !/timeZone|\.\.\.|options/.test(line))) found.push(`${file}:${n + 1}`);
  assert.deepEqual(found, []);
});
