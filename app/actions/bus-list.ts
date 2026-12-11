"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { scope } from "../../lib/scope";
import { changeMyBus, importBusSheet, markBusChangesSeen, setBusDetails, type BusImportPreview } from "../../lib/transport/bus-list";
import type { ActionState } from "./workflow";

const refresh = () => { revalidatePath("/transport"); revalidatePath("/transport/buses"); };
const failure = (e: unknown, label: string): ActionState => {
  if (e instanceof WorkflowError) return { error: e.message };
  if (e instanceof z.ZodError) return { error: "Check the form and try again." };
  if ((e as { code?: string }).code === "23505") return { error: "This changed in another window. Refresh the page and try again." };
  console.error(label, { code: (e as { code?: string }).code ?? "unknown" });
  return { error: "Could not save this change. Refresh the page and try again." };
};

/** Rider and office steps on the bus list: change my bus and stop (student or teacher), number plate and live route,
 * mark rider changes seen (admin or transport office). Each step re-checks the role in lib/transport/bus-list.ts. */
export async function busListAction(_prior: ActionState, form: FormData): Promise<ActionState> {
  const s = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  try {
    if (operation === "change-my-bus") {
      const [bus, stop] = String(form.get("choice") ?? "").split(":");
      await changeMyBus(s, { bus, stop });
      refresh();
      return { message: "Saved. The transport office can see this change." };
    }
    if (operation === "set-bus-details") {
      await setBusDetails(s, { bus: form.get("bus"), plate: String(form.get("plate") ?? ""), route: String(form.get("route") ?? "") });
      refresh();
      return { message: "Bus details saved." };
    }
    if (operation === "mark-changes-seen") {
      const n = await markBusChangesSeen(s, { change: String(form.get("change") ?? "") });
      refresh();
      return { message: n ? "Marked as seen." : "Nothing new to mark." };
    }
    return { error: "Choose what to change." };
  } catch (e) { return failure(e, "Bus list change failed"); }
}

export type BusImportState = { preview?: BusImportPreview; message?: string; error?: string };
/** Bus list import: preview first, then save with the signed preview token. Admin or transport office. */
export async function importBusListAction(_prior: BusImportState, form: FormData): Promise<BusImportState> {
  const s = await scope(form.get("institution"), form.get("role"));
  const intent = form.get("intent");
  try {
    if (intent !== "preview" && intent !== "confirm") return { error: "Choose preview or save." };
    const result = await importBusSheet(s, form.get("sheet") ?? "", intent === "confirm" ? (form.get("token") ?? "") : null);
    if ("problems" in result) return { preview: result };
    refresh();
    return { message: `Saved ${result.buses} ${result.buses === 1 ? "bus" : "buses"} (${result.created} new): ${result.stops} stops and ${result.riders} riders. ${result.linked} ${result.linked === 1 ? "rider was" : "riders were"} matched to an account; the rest join when they choose their bus.` };
  } catch (e) {
    const out = failure(e, "Bus list import failed");
    return out.error === "Check the form and try again." ? { error: "Check the sheet and preview it again before saving." } : out;
  }
}
