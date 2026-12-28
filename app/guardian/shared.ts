import type { RecordType } from "../../lib/guardian";
import type { IconName } from "../experience/workspace-icon";

// What a parent or guardian sees, in their words (lib/guardian.ts recordLabel is written for the student who chooses what to share).
export const shared: Record<RecordType, { what: string; why: string; icon: IconName; family: string }> = {
  attendance: { what: "Attendance", why: "Classes attended in the last 60 days", icon: "check", family: "mint" },
  progress: { what: "Marks so far", why: "From published results only", icon: "exam", family: "lavender" },
  transport: { what: "Bus today", why: "Route, stop and today's trips", icon: "bus", family: "sky" },
  notices: { what: "Notices", why: "News the college writes for guardians", icon: "notice", family: "rose" },
  messages: { what: "Write to a teacher", why: "Messages with the current teachers", icon: "send", family: "sky" },
  meetings: { what: "Meet a teacher", why: "Ask for a meeting and see its answer", icon: "calendar", family: "sky" },
  service_requests: { what: "Ask the college office", why: "A letter, fees, exams or something else", icon: "inbox", family: "apricot" },
};
/** Everyday order: what a parent checks first. */
export const sharedOrder = Object.keys(shared) as RecordType[];
