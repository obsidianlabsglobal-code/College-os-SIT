import { dateFormat } from "./time-format";
// Student to-do: sorts the student's own assignment summaries (already tenant-, role- and roster-scoped by
// studentAssignmentSummaries) into due-state groups, the way Google Classroom's To-do and Linear's "My issues" do.
export const dueGroups = ["overdue", "week", "later", "done"] as const;
/** "before": its deadline had passed when the student joined the class, so it is never overdue. Shown only when there is any. */
export type DueGroup = (typeof dueGroups)[number] | "before";

export const dueGroupLabels: Record<DueGroup, string> = {
  overdue: "Overdue", week: "Due this week", later: "Later", done: "Done", before: "Before you joined",
};

const week = 7 * 86_400_000;

type Dated = { deadline: Date; submitted: boolean; before_joining?: boolean };
/** "This week" means the next seven days, so Sunday evening never hides Monday's deadline. */
export function dueGroup(item: Dated, now: Date): DueGroup {
  if (item.submitted) return "done";
  if (item.before_joining) return "before";
  const left = item.deadline.getTime() - now.getTime();
  return left < 0 ? "overdue" : left <= week ? "week" : "later";
}

export function groupByDue<T extends Dated>(items: readonly T[], now: Date) {
  const groups: Record<DueGroup, T[]> = { overdue: [], week: [], later: [], done: [], before: [] };
  for (const item of items) groups[dueGroup(item, now)].push(item);
  // Open work soonest first; overdue and done most recent first, so the freshest miss or result leads.
  for (const key of [...dueGroups, "before"] as const) groups[key].sort((a, b) => (key === "week" || key === "later" ? 1 : -1) * (a.deadline.getTime() - b.deadline.getTime()));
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
