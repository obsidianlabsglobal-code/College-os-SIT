import type { z } from "zod";

export type FieldErrors = Record<string, string>;
/** The first problem of each box, by the box's name in the form. `names` maps an input's name to the form's where they differ. */
export function fieldErrors(error: z.ZodError, names: Record<string, string> = {}): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? ""), name = names[key] ?? key;
    if (name && !out[name]) out[name] = /^(Invalid|Too|Unrecognized|Expected)/.test(issue.message) ? "Check this and try again." : issue.message;
  }
  return out;
}
/** One line for the whole form: the problem itself when there is one, otherwise how many boxes to look at. */
export function summary(fields: FieldErrors) {
  const problems = Object.values(fields);
  return problems.length === 1 ? problems[0] : problems.length ? `Nothing was sent yet. Fix the ${problems.length} boxes marked below.` : "Check the form and try again.";
}
