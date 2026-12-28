import { z } from "zod";
import { openCase } from "./cases";
import { requestLetter } from "./prepared-message";
import type { Scope } from "./scope";
import { WorkflowError } from "./workflow-error";

const input = z.object({
  type: z.enum(["leave", "permission"], "Choose the kind of letter."),
  recipient: z.string("Say who the letter is to.").trim().min(1, "Say who the letter is to, for example the Principal.").max(100, "Use at most 100 letters."),
  from: z.iso.date("Choose the first day."), through: z.iso.date("Choose the last day."),
  reason: z.string().trim().max(250, "Use at most 250 letters.").default(""),
}).refine(v => v.through >= v.from, { message: "The last day cannot be before the first day.", path: ["through"] })
  .refine(v => v.type === "leave" || v.reason, { message: "Say what you need permission for.", path: ["reason"] });

/** AD-020: writes the letter from the form and sends it to the office as a case only the sender and the office read. */
export function sendLetter(scope: Scope, raw: unknown, sender: { person: string; affiliation: string; institution: string }, key?: string) {
  const v = input.parse(raw);
  const body = requestLetter({ ...sender, type: v.type, recipient: v.recipient, firstDate: v.from, lastDate: v.through, reason: v.reason });
  if (!body) throw new WorkflowError("Check who the letter is to, the days and the reason.");
  return openCase(scope, { kind: "letter", title: `${v.type === "leave" ? "Leave" : "Permission"} request · ${v.from} to ${v.through}`, body }, [], key);
}
