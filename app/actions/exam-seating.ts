"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addSittings, bringUpToDate, changeInvigilators, copySeating, draftSeating, makeSeating, parseSeats, placeStudent, publishSeating, recordInRoom, releaseSeat,
  removeSeatingRoom, saveSeatingRoom, setEasySeat, setInvigilators, withdrawSeating } from "../../lib/exam-seating";
import type { SeatRef } from "../../lib/exam-seating-layout";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value.trim() : ""; };
const list = (form: FormData, name: string) => form.getAll(name).map(String).filter(Boolean);
const people = (n: number) => `${n} student${n === 1 ? "" : "s"}`;

/** Seats that are easy to reach: the front row and the ends of each row when ticked, and any typed one by one. */
function easySeats(form: FormData, rows: number, perRow: number): SeatRef[] {
  if (!(rows >= 1 && rows <= 40 && perRow >= 1 && perRow <= 40)) return [];
  const seats = parseSeats(text(form, "easy"));
  if (form.get("front") === "on") for (let seat = 1; seat <= perRow; seat++) seats.push({ row: 1, seat });
  if (form.get("ends") === "on") for (let row = 1; row <= rows; row++) seats.push({ row, seat: 1 }, { row, seat: perRow });
  return seats;
}

// Seating plans. Every write goes through lib/exam-seating.ts, which checks the role, the college and the revision.
export async function seatingAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const query = workspaceQuery(current), operation = form.get("operation");
  const target = { plan: text(form, "plan"), revision: Number(form.get("revision")) };
  let destination: string | undefined, message = "Saved.";
  try {
    if (operation === "draft") destination = `/exams/seating/${await draftSeating(current, { sittings: list(form, "sittings") })}?${query}&done=drafted`;
    else if (operation === "add-exams") { await addSittings(current, { ...target, sittings: list(form, "sittings") }); message = "Exams added."; }
    else if (operation === "room") {
      const rows = Number(text(form, "rows")), perRow = Number(text(form, "perRow"));
      const { dropped } = await saveSeatingRoom(current, { ...target, room: text(form, "room"), rows, perRow, unusable: parseSeats(text(form, "unusable")), easy: easySeats(form, rows, perRow) });
      message = `Room saved. ${dropped.length ? `This room no longer has ${dropped.length === 1 ? "seat" : "seats"} ${dropped.slice(0, 8).join(", ")}${dropped.length > 8 ? ` and ${dropped.length - 8} more` : ""}, so ${dropped.length === 1 ? "it was" : "they were"} taken off your lists. ` : ""}Make the seating again if you want to use its seats.`;
    } else if (operation === "remove-room") { await removeSeatingRoom(current, { ...target, room: text(form, "room") }); message = "Room removed."; }
    else if (operation === "invigilators") { await setInvigilators(current, { ...target, room: text(form, "room"), people: list(form, "people") }); message = "Invigilators saved."; }
    else if (operation === "change-invigilators") { await changeInvigilators(current, { ...target, room: text(form, "room"), people: list(form, "people") }); message = "Invigilators changed. Anyone new was told."; }
    else if (operation === "easy") { await setEasySeat(current, { student: text(form, "student"), needed: form.get("needed") === "yes" }); }
    else if (operation === "make") { await makeSeating(current, target); message = "Seating made. Look at it below."; }
    else if (operation === "place") { await placeStudent(current, { ...target, student: text(form, "student"), room: text(form, "room"), row: text(form, "row"), seat: text(form, "seat") }); message = "Student moved. This seat stays when you make the seating again."; }
    else if (operation === "release") { await releaseSeat(current, { ...target, student: text(form, "student") }); message = "This seat can change again."; }
    else if (operation === "update") {
      const { placed, moved, removed } = await bringUpToDate(current, target);
      message = `Brought up to date: ${people(placed)} given a seat, ${moved} moved, ${removed} taken out.`;
    } else if (operation === "publish") {
      const { told } = await publishSeating(current, { ...target, note: text(form, "note") || undefined });
      destination = `/exams/seating/${target.plan}?${query}&done=${told ? "published" : "published-same"}`;
    } else if (operation === "copy") destination = `/exams/seating/${await copySeating(current, target)}?${query}&done=copied`;
    else if (operation === "withdraw") { await withdrawSeating(current, { ...target, reason: text(form, "reason") }); destination = `/exams/seating?${query}&done=withdrawn`; }
    else if (operation === "absent" || operation === "present") { await recordInRoom(current, { plan: target.plan, room: text(form, "room"), kind: operation, student: text(form, "student") }); message = operation === "absent" ? "Marked absent." : "Marked present."; }
    else if (operation === "incident") { await recordInRoom(current, { plan: target.plan, room: text(form, "room"), kind: "incident", note: text(form, "note") }); message = "Note added."; }
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(issue => issue.message && !issue.message.startsWith("Invalid") && !issue.message.startsWith("Too"))?.message ?? "Check the highlighted fields." };
    console.error("Exam seating write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  if (destination) redirect(destination);
  return { message };
}
