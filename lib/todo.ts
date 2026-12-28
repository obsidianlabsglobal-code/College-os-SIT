import { dateFormat } from "./time-format";
// Student to-do: sorts the student's own assignment summaries (already tenant-, role- and roster-scoped by
// studentAssignmentSummaries) into due-state groups, the way Google Classroom's To-do and Linear's "My issues" do.
export const dueGroups = ["overdue", "week", "later", "done"] as const;
export type DueGroup = (typeof dueGroups)[number];

export const dueGroupLabels: Record<DueGroup, string> = {
  overdue: "Overdue", week: "Due this week", later: "Later", done: "Done",
};

const week = 7 * 86_400_000;

/** "This week" means the next seven days, so Sunday evening never hides Monday's deadline. */
export function dueGroup(item: { deadline: Date; submitted: boolean }, now: Date): DueGroup {
  if (item.submitted) return "done";
  const left = item.deadline.getTime() - now.getTime();
  return left < 0 ? "overdue" : left <= week ? "week" : "later";
}

export function groupByDue<T extends { deadline: Date; submitted: boolean }>(items: readonly T[], now: Date) {
  const groups: Record<DueGroup, T[]> = { overdue: [], week: [], later: [], done: [] };
  for (const item of items) groups[dueGroup(item, now)].push(item);
  // Open work soonest first; overdue and done most recent first, so the freshest miss or result leads.
  for (const key of dueGroups) groups[key].sort((a, b) => (key === "overdue" || key === "done" ? -1 : 1) * (a.deadline.getTime() - b.deadline.getTime()));
  return groups;
}

/** Short plain-English due phrase for an open item: "Due today", "Due tomorrow", "Due in 3 days", "2 days late". */
export function dueIn(deadline: Date, now: Date, timeZone: string) {
  const day = (d: Date) => dateFormat("sv-SE", { dateStyle: "short", timeZone }).format(d);
  const days = Math.round((Date.parse(day(deadline)) - Date.parse(day(now))) / 86_400_000);
  if (days < 0) return days === -1 ? "1 day late" : `${-days} days late`;
  if (days === 0) return deadline < now ? "Deadline passed today" : "Due today";
  return days === 1 ? "Due tomorrow" : `Due in ${days} days`;
}
