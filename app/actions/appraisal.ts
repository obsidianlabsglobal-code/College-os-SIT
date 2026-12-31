"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { decideAppraisal, saveAppraisal, switchAppraisal, takeBackAppraisal } from "../../lib/appraisal";
import { WorkflowError } from "../../lib/assignments";
import { summary, type FieldErrors } from "../../lib/field-errors";
import { scope, workspaceQuery } from "../../lib/scope";
import { STALE } from "../../lib/workflow-error";
import type { ActionState } from "./workflow";

const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value.trim() : ""; };
/** An empty number box is nothing, not 0; letters in it are a mistake to say. */
const number = (form: FormData, name: string) => { const value = text(form, name); return value === "" ? undefined : Number(value); };
/** The part of a box's name after its first word: "note-attendance" gives "attendance". */
const named = (form: FormData, start: string) => [...form.keys()].filter(key => key.startsWith(start)).map(key => key.slice(start.length));

/** The boxes of the teacher's page as lib/appraisal.ts reads them, and which row of the page each target came from. */
function page(form: FormData) {
  const rows: number[] = [], targets: Record<string, unknown>[] = [], year = Number(form.get("year"));
  for (const n of named(form, "target-id-").map(Number)) {
    const title = text(form, `target-title-${n}`), count = number(form, `target-number-${n}`);
    if (!title && count === undefined) continue;  // an empty row is no target
    rows.push(n);
    targets.push({ id: form.get(`target-id-${n}`), kind: form.get(`target-kind-${n}`), title, number: count, year: Number(form.get(`target-year-${n}`)), from: text(form, `target-from-${n}`) || undefined });
  }
  const results = Object.fromEntries(named(form, "done-").map(id => [id, { done: number(form, `done-${id}`) ?? null, note: text(form, `how-${id}`) }]));
  // "Carry on next year": what is left of a target becomes one of next year's. Its new id is on the page already, so a second press makes the same one.
  for (const from of named(form, "carry-")) {
    const left = Number(form.get(`left-${from}`)) - (results[from]?.done ?? 0);
    if (left > 0) { rows.push(-1); targets.push({ id: form.get(`carry-${from}`), kind: form.get(`carried-kind-${from}`), title: text(form, `carried-title-${from}`), number: left, year: year + 1, from }); }
  }
  const input = { year, revision: Number(form.get("revision")), send: form.get("send") === "yes", seen: text(form, "seen"), results, targets,
    words: { teaching: text(form, "word-teaching"), research: text(form, "word-research"), service: text(form, "word-service") },
    notes: Object.fromEntries(named(form, "note-").map(key => [key, { text: text(form, `note-${key}`), wrong: form.get(`wrong-${key}`) === "on" }])) };
  return { input, rows };
}
function boxes(error: z.ZodError, rows: number[]) {
  const fields: FieldErrors = {};
  for (const { path: [part, key, box], message } of error.issues) {
    const name = part === "notes" ? `note-${String(key)}` : part === "words" ? `word-${String(key)}` : part === "results" ? `${box === "note" ? "how" : "done"}-${String(key)}`
      : part === "targets" && typeof key === "number" ? `target-${String(box)}-${rows[key]}` : String(part ?? "");
    fields[name] ??= /^(Invalid|Too|Unrecognized|Expected)/.test(message) ? "Check this and try again." : message;
  }
  return fields;
}

// A teacher's yearly appraisal. Each write goes through lib/appraisal.ts; the page then says the result with ?done=.
export async function appraisalAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role")), query = workspaceQuery(current), operation = form.get("operation");
  let destination: string, rows: number[] = [];
  try {
    if (operation === "save") {
      const read = page(form);
      rows = read.rows;
      const done = await saveAppraisal(current, read.input);
      destination = `/appraisal?${query}&year=${read.input.year}&done=${done}`;
    } else if (operation === "take-back") {
      const year = await takeBackAppraisal(current, { appraisal: form.get("appraisal"), revision: Number(form.get("revision")) });
      destination = `/appraisal?${query}&year=${year}&done=taken_back`;
    } else if (operation === "decide") {
      const { state, year } = await decideAppraisal(current, { appraisal: form.get("appraisal"), revision: Number(form.get("revision")), decision: form.get("decision"), comment: text(form, "comment") });
      destination = `/appraisal?${query}&year=${year}&done=${state === "draft" ? "returned" : state}`;
    } else if (operation === "switch") {
      const on = form.get("on") === "yes";
      await switchAppraisal(current, { on, revision: Number(form.get("revision")) });
      destination = `/appraisal?${query}&done=${on ? "on" : "off"}`;
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message, fields: error.fields };
    if (error instanceof z.ZodError) { const fields = boxes(error, rows); return { error: summary(fields).replace("Nothing was sent yet", "Nothing was saved yet"), fields }; }
    console.error("Appraisal write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "We could not confirm this. What you typed is still here. Press the button again; nothing is sent twice." };
  }
  revalidatePath("/", "layout");
  redirect(destination);
}
