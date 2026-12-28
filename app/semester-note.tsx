import { formats, viewerLocale } from "../lib/locale-format";
import type { Scope } from "../lib/scope";
import { semesterNotes } from "../lib/semester-dates";

/** Between two semesters: when the old classes end or ended and when the new ones begin, so an empty day is not read as a mistake. Draws
 * nothing when the person's classes are in the middle of a semester. */
export async function SemesterNote({ current }: { current: Scope }) {
  const { notes, unplaced } = await semesterNotes(current);
  if (!notes.length && !unplaced) return null;
  const day = (value: string) => formats(viewerLocale(), "UTC").date(new Date(`${value}T00:00:00Z`));
  return <section className="panel stack" aria-label="Your next semester">
    {unplaced && <p>Your class has started a new semester and you are not on its list. Ask the college office which class you are in. Your earlier marks and exams are still here.</p>}
    {notes.map(n => <p key={n.section}><strong>{current.role === "faculty" ? `${n.section}: ` : ""}{n.term} starts on {day(n.first_day)}.</strong>{" "}
      {n.ended ? `Classes of the last semester ended on ${day(n.last_day)}. Marks, corrections and exams of that semester are still open.`
        : `Classes of this semester go on until ${day(n.last_day)}.`}</p>)}
  </section>;
}
