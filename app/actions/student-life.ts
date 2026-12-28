"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { clubInput } from "../../lib/club-contracts";
import { changeClub } from "../../lib/clubverse";
import { changeCommunityDiscussion } from "../../lib/community-discussions";
import { changeMentorshipRequest } from "../../lib/mentorship-requests";
import { changeOfficeDirectory } from "../../lib/office-directory";
import { scope } from "../../lib/scope";
import { changeRepresentative } from "../../lib/student-representatives";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { "office-publish": "Office added to the directory.", "office-withdraw": "Office removed from the directory.",
  "mentorship-request": "Request sent. The office or the mentor you named will decide.", "mentorship-withdraw": "Request withdrawn.", "mentorship-decide": "Decision recorded.",
  "representative-record": "Representative recorded.", "representative-end": "Term ended.",
  "discussion-start": "Thread posted.", "discussion-reply": "Reply posted.", "discussion-hide": "Post hidden.",
  "discussion-report": "Report sent to the moderators.", "discussion-resolve": "Moderation recorded.",
  "society-join": "Saved. Open societies add you at once; others send your request to the society." };

/** Student-life writes (SL rows). Authorization and validation live in the lib services. */
export async function studentLifeAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const fields = Object.fromEntries([...form].filter(([key, value]) => !["institution", "role", "operation"].includes(key) && !key.startsWith("$") && value !== ""));
  const [area, verb] = operation.split(/-(.*)/s);
  try {
    if (area === "office") await changeOfficeDirectory(current, { ...fields, operation: verb });
    else if (area === "mentorship") await changeMentorshipRequest(current, { ...fields, operation: verb });
    else if (area === "representative") await changeRepresentative(current, { ...fields, operation: verb });
    else if (area === "discussion") await changeCommunityDiscussion(current, { ...fields, operation: verb });
    else if (operation === "society-join") await changeClub(current, clubInput.parse({ operation: "join", club: fields.club }));
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Student-life write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  if (area === "discussion") revalidatePath("/courses/[id]/discussion", "page");
  revalidatePath({ office: "/policies", mentorship: "/mentoring", representative: "/cases", discussion: "/discussions", society: "/groups" }[area] ?? "/");
  return { message: messages[operation] ?? "Saved." };
}
