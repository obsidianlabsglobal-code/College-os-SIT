"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { scope } from "../../lib/scope";
import { changeMyBus, importBusSheet, joinLookAlikeStops, markBusChangesSeen, placeRouteStop, prepareBusTrips, prepareReturnTrips, saveMyStopPlace, setBusDetails, type BusImportPreview,
  type BusTripPreview } from "../../lib/transport/bus-list";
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
      await setBusDetails(s, { bus: form.get("bus"), plate: String(form.get("plate") ?? ""), route: String(form.get("route") ?? ""), seats: form.get("seats") ?? "" });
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

const some = (list: string[], most = 40) => list.slice(0, most).join("; ") + (list.length > most ? `; and ${list.length - most} more` : "");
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
    return { message: `Saved ${result.buses} ${result.buses === 1 ? "bus" : "buses"} (${result.created} new): ${result.stops} stops and ${result.riders} riders. ${result.linked} ${result.linked === 1 ? "rider was" : "riders were"} matched to an account; the rest join when they choose their bus.`
      + (result.routes ? ` ${result.routes} ${result.routes === 1 ? "bus" : "buses"} took over the new stops for coming trips, morning and evening.` : "")
      + (result.kept ? ` Trips keep their old stops on ${result.kept.join(", ")}: change those on the route map.` : "")
      + (result.renamed ? ` Taken as a new name for the same stop, so its riders stay: ${some(result.renamed.map(x => `${x.from} is now ${x.to} (${x.bus})`))}. If a stop moved, check its place on the map.` : "")
      + (result.removed ? ` ${result.removed.length === 1 ? "1 rider lost their stop and was" : `${result.removed.length} riders lost their stop and were`} told in the app to choose another: ${
        some(result.removed.map(x => `${x.name} (${x.stop}, ${x.bus})`))}.` : "") };
  } catch (e) {
    const out = failure(e, "Bus list import failed");
    return out.error === "Check the form and try again." ? { error: "Check the sheet and preview it again before saving." } : out;
  }
}

export type BusTripsState = { preview?: BusTripPreview; message?: string; error?: string };
/** "Get these buses ready for trips": preview first, then do it with the signed preview token. Admin or transport office. */
export async function busTripsAction(_prior: BusTripsState, form: FormData): Promise<BusTripsState> {
  const s = await scope(form.get("institution"), form.get("role"));
  const intent = form.get("intent");
  try {
    if (intent !== "preview" && intent !== "confirm") return { error: "Choose preview or confirm." };
    const input = { seats: form.get("seats"), days: form.getAll("days") };
    const result = await prepareBusTrips(s, input, intent === "confirm" ? (form.get("token") ?? "") : null);
    if ("plan" in result) return { preview: result };
    refresh();
    revalidatePath("/transport/setup");
    const n = (x: number, one: string, many = one + "s") => `${x} ${x === 1 ? one : many}`;
    return { message: [`Ready: ${n(result.buses, "bus", "buses")} now run as routes, with ${n(result.stops, "stop")} (no map places yet) and ${n(result.schedules, "weekly service")}.`,
      `${n(result.vehicles, "vehicle")} and ${n(result.drivers, "driver")} added${result.reused ? `, ${n(result.reused, "driver")} already in NEXUS` : ""}; ${n(result.choices, "student")} will ride from their own stop.`,
      result.noDriver.length ? `No driver for ${result.noDriver.join(", ")}: choose one when setting up the bus phone.` : "",
      result.skipped.length ? `Not done: ${result.skipped.join(", ")} (see the preview notes).` : "",
      "Next: set up each bus phone, then create trips for the next 7 days."].filter(Boolean).join(" ") };
  } catch (e) {
    const out = failure(e, "Getting buses ready failed");
    return out.error === "Check the form and try again." ? { error: "Tick at least one day, and enter seats as a number from 1 to 250 or leave it empty." } : out;
  }
}

/** "Add the evening trips back from college": one step, nothing to preview (stops and drop times come from the morning). */
export async function returnTripsAction(_prior: ActionState, form: FormData): Promise<ActionState> {
  const s = await scope(form.get("institution"), form.get("role"));
  try {
    const r = await prepareReturnTrips(s, { departure: form.get("departure"), lead: form.get("lead"), days: form.getAll("days") });
    refresh();
    revalidatePath("/transport/setup");
    return { message: `Evening trips added for ${r.buses} ${r.buses === 1 ? "bus" : "buses"} (${r.stops} stops in reverse order, ${r.schedules} weekly services).`
      + (r.skipped.length ? ` Not done: ${r.skipped.join(", ")}.` : "") + " Next: create trips for the next 7 days on the Transport page." };
  } catch (e) {
    const out = failure(e, "Evening trips failed");
    return out.error === "Check the form and try again." ? { error: "Enter the leaving time, minutes to the first stop (0 to 120) and tick at least one day." } : out;
  }
}

/** A rider's "I'm at my stop now": one fix saved as their own stop's place. Student or teacher. */
export async function saveStopPlaceAction(institution: string, role: string, fix: { lat: number; lon: number; accuracy: number }): Promise<ActionState> {
  const s = await scope(institution, role);
  try {
    await saveMyStopPlace(s, fix);
    refresh();
    return { message: "Saved. Your stop is on the map now. The transport office will check it." };
  } catch (e) { return failure(e, "Stop place save failed"); }
}

/** The office places, confirms or clears a bus-list stop's pin. Admin or transport office. */
export async function stopPinAction(institution: string, role: string, input: { operation: "place" | "confirm" | "clear" | "move" | "join"; route: string; stop: string;
  lat?: number; lon?: number; direction?: "up" | "down"; into?: string }): Promise<ActionState> {
  const s = await scope(institution, role);
  try {
    await placeRouteStop(s, input);
    refresh();
    revalidatePath("/transport/buses/places");
    return { message: input.operation === "place" ? "Pin saved." : input.operation === "confirm" ? "Pin confirmed."
      : input.operation === "move" ? "Stop order saved. Pickup times stay in order."
      : input.operation === "join" ? "Joined into one stop. Its riders moved to the stop that stays, on the morning and evening trips." : "Pin removed." };
  } catch (e) { return failure(e, "Stop pin change failed"); }
}

/** Joins every stop the bus list shows twice (look-alike names next to each other, same pickup time). Admin or transport office. */
export async function joinLookAlikesAction(_prior: ActionState, form: FormData): Promise<ActionState> {
  const s = await scope(form.get("institution"), form.get("role"));
  try {
    const r = await joinLookAlikeStops(s);
    refresh();
    revalidatePath("/transport/buses/places");
    return { message: `${r.joined} ${r.joined === 1 ? "stop" : "stops"} joined into the stop listed next to it. Riders kept their times.`
      + (r.skipped.length ? ` Not joined: ${r.skipped.join(", ")}.` : "") };
  } catch (e) { return failure(e, "Stop join failed"); }
}
