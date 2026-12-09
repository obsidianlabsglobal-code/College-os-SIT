"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../../lib/assignments";
import { FileReadError } from "../../../lib/office-files";
import { scope } from "../../../lib/scope";
import { readDraft, type Draft } from "../../../lib/timetable-draft";
import { readTimetableTables } from "../../../lib/timetable-file";
import { dismissUpload, handOverClasses, saveUpload, sendUpload, undoUpload, uploadContext } from "../../../lib/timetable-upload";

export type ReadState = { error?: string; draft?: Draft; photo?: boolean };
export type UploadState = { error?: string; message?: string; done?: boolean };

const plain = (error: unknown, fallback: string) => {
  if (error instanceof WorkflowError || error instanceof FileReadError) return error.message;
  if (error instanceof z.ZodError) return "The timetable draft is incomplete. Read the file again.";
  console.error("Timetable upload failed", { code: (error as { code?: string }).code ?? "unknown", name: (error as Error)?.name });
  return fallback;
};

/** Reads an uploaded file into a draft week for one class. Nothing is saved. */
export async function readTimetableFile(_state: ReadState, form: FormData): Promise<ReadState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const file = form.get("file");
  const section = String(form.get("section") ?? "");
  if (!(file instanceof File) || !file.size) return { error: "Choose a timetable file first." };
  try {
    const context = await uploadContext(current, section);
    if (!context) return { error: "Choose one of your classes." };
    const { tables, photo } = await readTimetableTables(new Uint8Array(await file.arrayBuffer()), file.name);
    const table = form.get("table");
    const draft = readDraft(tables, context, file.name.slice(0, 200) || "timetable", table === null || table === "" ? undefined : Number(table));
    if ("error" in draft) return { error: draft.error };
    return { draft, photo };
  } catch (error) {
    return { error: plain(error, "This file couldn't be read. Try the sample sheet, or save the file again as .xlsx or .pdf.") };
  }
}

export async function saveTimetableUpload(_state: UploadState, form: FormData): Promise<UploadState> {
  const current = await scope(form.get("institution"), form.get("role"));
  let message: string;
  try {
    const input = { section: form.get("section"), draft: JSON.parse(String(form.get("draft") ?? "null")), upload: form.get("upload") || undefined };
    if (current.role === "faculty") {
      const sent = await sendUpload(current, input);
      message = `Sent. The college office, principal or HOD checks it and saves it as ${sent.section}'s timetable.`;
    } else {
      const saved = await saveUpload(current, input);
      if (!saved) return { error: "Could not confirm the change. Refresh to check the timetable." };
      message = `Saved. ${saved.section} now has ${saved.classes} weekly class${saved.classes === 1 ? "" : "es"}${saved.cancelled ? `, replacing the classes that were coming up` : ""}.`
        + (saved.subjectsAdded ? ` ${saved.subjectsAdded} subject${saved.subjectsAdded === 1 ? " was" : "s were"} added to the class.` : "")
        + (saved.periodsChanged ? " The college's period times now match the file." : "") + " Students and teachers see it now.";
    }
  } catch (error) {
    return { error: plain(error, "Could not confirm the change. Refresh to check the timetable.") };
  }
  revalidatePath("/", "layout");
  return { message, done: true };
}

export async function timetableUploadAction(_state: UploadState, form: FormData): Promise<UploadState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  let message: string;
  try {
    if (operation === "undo") {
      const result = await undoUpload(current, { upload: form.get("upload") });
      message = `Undone. The uploaded week is removed${result.restored ? " and the week before it is back" : ""}.`;
    } else if (operation === "dismiss") {
      await dismissUpload(current, { upload: form.get("upload") });
      message = "Dismissed. Nothing on the timetable changed.";
    } else if (operation === "hand-over") {
      const result = await handOverClasses(current, { name: form.get("name"), teacher: form.get("teacher") });
      message = `Handed over. ${result.classes} class${result.classes === 1 ? " is" : "es are"} now on the teacher's own timetable.`;
    } else return { error: "This timetable action is unavailable." };
  } catch (error) {
    return { error: plain(error, "Could not confirm the change. Refresh to check the timetable.") };
  }
  revalidatePath("/", "layout");
  return { message };
}
