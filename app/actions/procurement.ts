"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { advanceRequest, recordOrder, recordProposal, recordReceipt, requestPurchase } from "../../lib/procurement";
import { sendKey } from "../../lib/send-once";
import type { ActionState } from "./workflow";

const done: Record<string, string> = { request: "Request sent to the office.", proposal: "Proposal recorded.", submit: "Sent to the principal.",
  authorize: "Authorization recorded.", decline: "Decision recorded.", withdraw: "Request withdrawn.",
  order: "Order recorded.", receive: "Receipt recorded." };

export async function procurementAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const field = (name: string) => form.get(name) ?? undefined;
  // The principal picks one proposal or "decline" from a single list.
  const decline = form.get("operation") === "decide" && form.get("choice") === "decline";
  const operation = form.get("operation") === "decide" ? (decline ? "decline" : "authorize") : String(form.get("operation"));
  try {
    if (operation === "request") {
      await requestPurchase(current, { department: field("department"), item: field("item"), quantity: field("quantity"), purpose: field("purpose"), needed_by: field("needed_by") }, sendKey(form));
    } else if (operation === "proposal") {
      await recordProposal(current, { request: field("request"), vendor: field("vendor"), amount: field("amount"), delivery_days: field("delivery_days"), note: field("note") });
    } else if (operation === "order") {
      await recordOrder(current, { request: field("request"), reference: field("reference"), ordered_on: field("ordered_on") });
    } else if (operation === "receive") {
      await recordReceipt(current, { request: field("request"), received_on: field("received_on"), note: field("note") });
    } else {
      await advanceRequest(current, { operation, request: field("request"), recommendation: field("recommendation"), proposal: decline ? undefined : field("choice"), reason: field("reason") });
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields. Amounts are in rupees with up to two decimals, and an order reference uses letters, digits, hyphens or slashes." };
    console.error("Purchase request write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh before retrying." };
  }
  revalidatePath("/procurement");
  revalidatePath("/approvals/delegated");
  return { message: done[operation] ?? "Saved." };
}
