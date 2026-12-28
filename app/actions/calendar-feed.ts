"use server";

import { revalidatePath } from "next/cache";
import { WorkflowError } from "../../lib/assignments";
import { cancelCalendarFeed, createCalendarFeed } from "../../lib/calendar-feed";
import { scope } from "../../lib/scope";

export type CalendarFeedState = { error?: string; message?: string; address?: string };

/** Makes, replaces or stops the person's private calendar address. The address is in this one answer and nowhere else (lib/calendar-feed.ts). */
export async function calendarFeedAction(_state: CalendarFeedState, form: FormData): Promise<CalendarFeedState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    if (form.get("operation") === "stop") {
      await cancelCalendarFeed(current);
      revalidatePath("/settings");
      return { message: "Stopped. The address no longer works. You can also remove the calendar from your phone." };
    }
    const token = await createCalendarFeed(current);
    revalidatePath("/settings");
    return { address: `${process.env.BETTER_AUTH_URL ? new URL(process.env.BETTER_AUTH_URL).origin : ""}/calendar/feed/${token}.ics` };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    console.error("Calendar address failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
}
