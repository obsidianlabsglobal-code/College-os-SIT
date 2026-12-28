"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { sessionDetail } from "../../lib/academic-day";
import { auth } from "../../lib/auth";
import { parseRollEntry, readMarks, type Marks } from "../../lib/roll-entry";
import { saveRollSheet, type RollResult } from "../../lib/roll-sheet";
import { workspaces, type Scope } from "../../lib/scope";
import { signInPath } from "../../lib/sign-in-path";

/** `at` tells one answer from the next. `marks` lets the page show the sheet again as it was sent, also without JavaScript. */
export type RollAnswer = { at: number; marks: Marks; reason: string } & (
  | Exclude<RollResult, { kind: "review" }>
  | { kind: "review" | "edit"; message?: string }
  | { kind: "signed-out"; href: string });

/**
 * One action for the whole sheet, so it works as a plain form too: "review" shows the numbers and names and saves nothing,
 * "edit" goes back to the list, and only "save" with the confirmed numbers writes attendance.
 */
export async function rollSheetAction(_previous: RollAnswer | null, form: FormData): Promise<RollAnswer> {
  const marks = readMarks(form), reason = String(form.get("reason") ?? "").trim();
  const sent = { at: Date.now(), marks, reason };
  // Answer in words instead of leaving the page, so a teacher who was signed out keeps the marks on the screen.
  const signedIn = await auth.api.getSession({ headers: await headers() });
  if (!signedIn) return { ...sent, kind: "signed-out", href: signInPath() };
  const institution = String(form.get("institution") ?? "");
  if (!(await workspaces(signedIn.user.id)).some(w => w.id === institution && w.role === "faculty")) {
    return { ...sent, kind: "refused", stale: true, message: "Your account no longer teaches in this college, so attendance was not saved." };
  }
  const current: Scope = { institution, account: signedIn.user.id, role: "faculty" };
  if (form.get("step") !== "save") {
    // Roll numbers typed into the box and sent without JavaScript.
    const numbers = String(form.get("numbers") ?? "").slice(0, 1000), session = z.uuid().safeParse(form.get("session"));
    if (numbers.trim() && session.success) {
      const entry = parseRollEntry(numbers, (await sessionDetail(current, session.data))?.learners ?? []);
      for (const student of entry.matched) if (student in marks) marks[student] = "absent";
      if (entry.problems.length) return { ...sent, kind: "edit", message: entry.problems.join(" ") };
    }
    return { ...sent, kind: form.get("step") === "edit" ? "edit" : "review" };
  }
  try {
    const result = await saveRollSheet(current, { session: form.get("session"), revision: form.get("revision"), marks, reason, confirmed: form.get("confirmed") });
    if (result.kind === "saved") revalidatePath("/", "layout");
    return result.kind === "review" ? { ...sent, kind: "review", message: "The numbers changed. Check them again before saving." } : { ...sent, ...result };
  } catch (error) {
    console.error("Attendance save failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { ...sent, kind: "refused", stale: false, message: "The save could not be confirmed. Your marks are still here. Press Save again; nothing is saved twice." };
  }
}
