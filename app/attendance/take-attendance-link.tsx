import Link from "next/link";
import { pickClass, rollSheetHref } from "../../lib/roll-entry";
import type { WaitingClass } from "./next-waiting";

/**
 * One tap from a teacher's home to the roll sheet. Give it the classes that wait (lib/roll-sheet.ts waitingClasses, which also
 * gives `now`, or facultyAttendanceWork rows in state "published"). It names the class it opens; with several waiting it opens
 * the short list. It adds no query and no client JavaScript.
 */
export function TakeAttendanceLink({ current, waiting, now, className = "button" }: {
  current: { institution: string }; waiting: readonly WaitingClass[]; now: Date; className?: string }) {
  const picked = pickClass(waiting, now);
  return <Link className={className} href={rollSheetHref(current, picked?.id)}>
    Take attendance{picked ? ` · ${picked.course} · ${picked.section}` : waiting.length > 1 ? ` · ${waiting.length} classes wait` : ""}</Link>;
}
