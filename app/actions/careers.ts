"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { recordOutcome, saveApplication, trackListing, withdrawApplication } from "../../lib/careers";
import { changeSkillTarget } from "../../lib/career-skills";
import { changeCredential } from "../../lib/learning-credentials";
import { changeApplicationMaterial } from "../../lib/application-materials";
import { saveResumeDraft } from "../../lib/resume-draft";
import { changeResumeReview } from "../../lib/resume-review";
import { changeSkillMap } from "../../lib/career-skill-map";
import { changeGraduateOutcome } from "../../lib/graduate-outcomes";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { track: "Saved to My applications.", draft: "Draft saved.", submit: "Application marked as submitted.",
  withdraw: "Application withdrawn.", outcome: "Outcome recorded.", "skill-add": "Skill added.", "skill-remove": "Skill removed.", "skill-link": "Evidence linked.", "credential-submit": "Sent for verification.",
  "credential-withdraw": "Credential withdrawn.", "credential-review": "Decision recorded.", "resume-save":"Résumé draft saved.",
  "material-add":"Checklist item added.", "material-mark":"Checklist updated.", "material-remove":"Checklist item removed.",
  "resume-review-request":"Review requested.", "resume-review-withdraw":"Review request withdrawn.", "resume-review-comment":"Review sent to the student.",
  "skill-map-add":"Skill mapped.", "skill-map-remove":"Mapping removed.",
  "graduate-add":"Graduate added.", "graduate-outcome":"Verified outcome recorded.", "graduate-retract":"Outcome retracted." };

export async function careersAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "track") await trackListing(current, value("listing"));
    else if (operation === "draft" || operation === "submit") await saveApplication(current, { listing: value("listing"), statement: String(form.get("statement") ?? ""), submit: operation === "submit", teamSize:value("teamSize") });
    else if (operation === "withdraw") await withdrawApplication(current, value("listing"));
    else if (operation === "outcome") await recordOutcome(current, { listing: value("listing"), student: value("student"), outcome: value("outcome"), note: value("note") });
    else if (operation === "skill-add" || operation === "skill-remove") await changeSkillTarget(current, { operation, skill: value("skill"), target: value("target") });
    else if (operation === "skill-link") {
      const [source, sourceId] = String(value("evidence") ?? "").split("|");
      await changeSkillTarget(current, { operation, target: value("target"), source, sourceId });
    } else if (operation === "credential-submit" || operation === "credential-review" || operation === "credential-withdraw")
      await changeCredential(current, { operation, id:value("credential"), title:value("title"), issuer:value("issuer"),
        earnedOn:value("earnedOn"), source:value("source"), decision:value("decision"), reason:value("reason") });
    else if (operation === "resume-save") await saveResumeDraft(current,{body:value("body"),expected:Number(value("revision"))});
    else if (operation === "material-add" || operation === "material-mark" || operation === "material-remove")
      await changeApplicationMaterial(current,{operation,listing:value("listing"),id:value("material"),
        label:value("materialLabel"),done:value("done")==="true"});
    else if (operation === "resume-review-request" || operation === "resume-review-withdraw" || operation === "resume-review-comment")
      await changeResumeReview(current,{operation,reviewer:value("reviewer"),id:value("review"),comment:value("comment")});
    else if (operation === "skill-map-add" || operation === "skill-map-remove") {
      const [kind, record] = String(value("record") ?? "").split("|");
      await changeSkillMap(current,{operation,skill:value("skill"),kind,record,id:value("map")});
    } else if (operation === "graduate-add" || operation === "graduate-outcome" || operation === "graduate-retract")
      await changeGraduateOutcome(current,{operation,student:value("student"),year:value("year"),kind:value("kind"),evidence:value("evidence"),id:value("outcome")});
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Careers write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
