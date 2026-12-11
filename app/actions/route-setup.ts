"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { scope } from "../../lib/scope";
import { discardRouteDraft, importRouteSheet, publishRouteDraft, saveRouteDraft, type RouteImportPreview } from "../../lib/transport/route-setup-store";
import type { ActionState } from "./workflow";

const refresh = () => { revalidatePath("/transport"); revalidatePath("/transport/setup"); revalidatePath("/transport/setup/map"); };
const failure = (e: unknown, label: string): ActionState => {
  if (e instanceof WorkflowError) return { error: e.message };
  if (e instanceof z.ZodError) return { error: "Check every stop has a name, a position and a pickup time, then try again." };
  console.error(label, { code: (e as { code?: string }).code ?? "unknown" });
  return { error: "Could not confirm this change. Refresh and check the current route." };
};

/** Map editor: save the stops as a draft, publish the waiting draft, or set it aside. Transport office only. */
export async function routeDraftAction(_prior: ActionState, form: FormData): Promise<ActionState> {
  const s = await scope(form.get("institution"), "transport");
  const operation = form.get("operation");
  try {
    if (operation === "save-route-draft") {
      let stops: unknown;
      try { stops = JSON.parse(String(form.get("stops") ?? "")); } catch { return { error: "The stop list could not be read. Reload the editor." }; }
      await saveRouteDraft(s, { route: form.get("route"), after: Number(form.get("after")), stops });
      refresh();
      return { message: "Draft saved. Riders still see the published stops until you publish this draft." };
    }
    if (operation === "publish-route-draft" || operation === "discard-route-draft") {
      const input = { route: form.get("route"), draft: Number(form.get("draft")) };
      if (operation === "publish-route-draft") await publishRouteDraft(s, input); else await discardRouteDraft(s, input);
      refresh();
      return { message: operation === "publish-route-draft" ? "Stops published. Riders can now choose these stops." : "Draft set aside. The published stops are unchanged." };
    }
    return { error: "Choose save, publish or set aside." };
  } catch (e) { return failure(e, "Route draft write failed"); }
}

export type RouteImportState = { preview?: RouteImportPreview; message?: string; error?: string };
export async function importRoutesAction(_prior: RouteImportState, form: FormData): Promise<RouteImportState> {
  const s = await scope(form.get("institution"), "transport");
  const intent = form.get("intent");
  try {
    if (intent !== "preview" && intent !== "confirm") return { error: "Choose preview or save." };
    const result = await importRouteSheet(s, form.get("sheet"), intent === "confirm" ? (form.get("token") ?? "") : null);
    if ("rows" in result) return { preview: result };
    refresh();
    return { message: `Saved ${result.routes} ${result.routes === 1 ? "route" : "routes"} as drafts (${result.created} new, ${result.stops} stops). Nothing is published yet: check each route on the map, then publish it.` };
  } catch (e) {
    const out = failure(e, "Route import failed");
    return out.error?.startsWith("Check every stop") ? { error: "Check the sheet and preview it again before saving." } : out;
  }
}
