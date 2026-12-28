// covers: ID-004, SA-015, DH-032
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement as h, type FunctionComponent, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import { fieldErrors, summary } from "../lib/field-errors";
import { quickDays } from "../lib/quick-days";

// Style sheets are only class names here.
registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) })", shortCircuit: true } : next(url, context) });
type FieldProps = { label: string; name: string; as?: string; hint?: string; children?: ReactNode; [more: string]: unknown };
const load = async () => await import("../app/field") as unknown as { Field: FunctionComponent<FieldProps>; FormProblems: FunctionComponent<{ value?: Record<string, string>; children?: ReactNode }> };

test("a problem stands beside its box in the page, linked for a screen reader, and only there", async () => {
  const { Field, FormProblems } = await load();
  const html = renderToStaticMarkup(h(FormProblems, { value: { reason: "Enter a reason." } },
    h(Field, { label: "Reason", name: "reason", as: "textarea", hint: "Short is fine." }), h(Field, { label: "First day", name: "from", type: "date" })));
  const box = /<textarea[^>]*name="reason"[^>]*>/.exec(html)![0], ids = /aria-describedby="([^"]+)"/.exec(box)![1].split(" ");
  assert.match(box, /aria-invalid="true"/);
  assert.equal(ids.length, 2, "the problem and the help line");
  assert.ok(html.includes(`id="${ids[0]}">Enter a reason.</p>`) && html.includes(`id="${ids[1]}">Short is fine.</span>`));
  assert.doesNotMatch(/<input[^>]*name="from"[^>]*>/.exec(html)![0], /aria-invalid|aria-describedby/);
  assert.match(html, /<label>Reason<textarea/, "the box keeps its label");
});

test("each box gets the first of its problems, under the name it has in the form", () => {
  const form = z.object({ kind: z.string().min(1, "Choose the kind of leave."), halfDay: z.boolean(), day: z.iso.date("Choose the first day.") }).refine(v => !v.halfDay, { message: "A half day is a single day.", path: ["halfDay"] });
  const problems = (value: unknown) => { const r = form.safeParse(value); return r.success ? {} : fieldErrors(r.error, { halfDay: "half" }); };
  assert.deepEqual(problems({ kind: "", halfDay: false, day: "" }), { kind: "Choose the kind of leave.", day: "Choose the first day." });
  assert.deepEqual(problems({ kind: "Casual", halfDay: true, day: "2026-12-28" }), { half: "A half day is a single day." });
  assert.equal(summary({ kind: "Choose the kind of leave." }), "Choose the kind of leave.");
  assert.equal(summary(problems({ kind: "", halfDay: false, day: "" })), "Nothing was sent yet. Fix the 2 boxes marked below.");
  assert.equal(fieldErrors(z.object({ n: z.number() }).safeParse({}).error!).n, "Check this and try again.", "no computer words reach the page");
});

test("the quick days are the college's own today and tomorrow", () => {
  // 20:00 UTC on the 28th is already the 29th in Mysuru.
  assert.deepEqual(quickDays("Asia/Kolkata", "en-IN", 3, new Date("2026-12-28T20:00:00Z")).map(d => [d.iso, d.label]), [["2026-12-29", "Today"], ["2026-12-30", "Tomorrow"], ["2026-12-31", "Thu, 31 Dec"]]);
});
