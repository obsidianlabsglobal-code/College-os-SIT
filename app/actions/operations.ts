"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addHolding, endorseBooking, setRoomDetails, moveEquipment, cancelBooking, cancelHold, decideBooking, issueLoan, placeHold, releaseHold, renewLoan, requestBooking, restoreCopy, returnLoan } from "../../lib/operations";
import { changeLabInduction } from "../../lib/lab-induction";
import { scope } from "../../lib/scope";
import { sendKey } from "../../lib/send-once";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { book: "Booking requested from the office.", decide: "Decision recorded.", cancel: "Booking cancelled.",
  holding: "Added to the library.", issue: "Loan issued.", return: "Return recorded.", "restore-copy": "The copy is back on the shelf.",
  hold: "You are on the waiting list.", unhold: "Hold cancelled.", "release-hold": "Hold released. They were told, and the copy goes to the next person waiting.", renew: "Loan renewed for 14 days.", move: "New location recorded.", endorse: "Recorded for the office.",
  "room-details": "Room details saved.",
  "lab-policy":"Lab requirement saved.", "lab-clear-policy":"Lab requirement removed.", "lab-verify":"Induction recorded.", "lab-revoke":"Induction revoked." };

export async function operationsAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "book") await requestBooking(current, { room: value("room"), purpose: value("purpose"), supervisor: value("supervisor"), start: value("start"), minutes: value("minutes"),
      attendance: value("attendance") }, sendKey(form));
    else if (operation === "decide") await decideBooking(current, { booking: value("booking"), decision: value("decision"), reason: value("reason"),
      room: value("decision") === "approved" ? value("room") : undefined });
    else if (operation === "room-details") await setRoomDetails(current, { room: value("room"), capacity: value("capacity"), type: value("type") });
    else if (operation === "cancel") await cancelBooking(current, value("booking"));
    else if (operation === "holding") await addHolding(current, { title: value("title"), author: value("author"), copies: value("copies") });
    else if (operation === "issue") await issueLoan(current, { item: value("item")?.toString().split(":")[1], kind: value("item")?.toString().split(":")[0], borrower: value("borrower"), due: value("due") });
    else if (operation === "return") await returnLoan(current, { loan: value("loan"), condition: value("condition") });
    else if (operation === "restore-copy") await restoreCopy(current, value("loan"));
    else if (operation === "hold") await placeHold(current, value("book"));
    else if (operation === "unhold") await cancelHold(current, value("hold"));
    else if (operation === "release-hold") await releaseHold(current, { hold: value("hold"), reason: value("reason") });
    else if (operation === "renew") await renewLoan(current, value("loan"));
    else if (operation === "move") await moveEquipment(current, { item: value("item"), location: value("location"), reason: value("reason") });
    else if (operation === "endorse") await endorseBooking(current, { booking: value("booking"), decision: value("decision"), reason: value("reason") });
    else if (operation==="lab-policy" || operation==="lab-clear-policy" || operation==="lab-verify" || operation==="lab-revoke")
      await changeLabInduction(current,{operation,room:value("room"),department:value("department"),student:value("student"),validThrough:value("validThrough")});
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Operations write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
