import type { RecordType } from "../../lib/guardian";
import type { Area } from "../../lib/areas";
import type { IconName } from "../experience/workspace-icon";

// What a parent or guardian sees, in their words (lib/guardian.ts recordLabel is written for the student who chooses what to share).
export const shared: Record<RecordType, { what: string; why: string; icon: IconName; area: Area }> = {
  attendance: { what: "Attendance", why: "Classes attended in the last 60 days", icon: "check", area: "attendance" },
  progress: { what: "Marks so far", why: "From published results only", icon: "exam", area: "marks" },
  transport: { what: "Bus today", why: "Route, stop and today's trips", icon: "bus", area: "bus" },
  notices: { what: "Notices", why: "News the college writes for guardians", icon: "notice", area: "notices" },
  messages: { what: "Write to a teacher", why: "Messages with the current teachers", icon: "send", area: "help" },
  meetings: { what: "Meet a teacher", why: "Ask for a meeting and see its answer", icon: "calendar", area: "classes" },
  service_requests: { what: "Ask the college office", why: "A letter, fees, exams or something else", icon: "inbox", area: "help" },
};
/** Everyday order: what a parent checks first. */
export const sharedOrder = Object.keys(shared) as RecordType[];
