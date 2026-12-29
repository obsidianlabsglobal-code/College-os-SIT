import { subjectHue } from "../../lib/areas";
import { daysAway } from "../../lib/home-prompts";
import { localeDateFormat } from "../../lib/locale-format";
import styles from "./ticket.module.css";

type Sitting = { id: string; course: string; title: string; start: Date; finish: Date };

/** A student's next exam as a ticket: how long until it, what, when and where. Everything else about it stays in the list below. */
export function ExamTicket({ exam, place, seat, timezone, now }: { exam: Sitting; place: string | null; seat: string | null; timezone: string; now: Date }) {
  const days = daysAway(exam.start, now, timezone), day = localeDateFormat({ weekday: "long", day: "numeric", month: "long", timeZone: timezone }), time = localeDateFormat({ timeStyle: "short", timeZone: timezone });
  const [big, small] = exam.start <= now ? ["Now", "going on"] : days === 0 ? ["Today", time.format(exam.start)] : days === 1 ? ["1", "day to go"] : [String(days), "days to go"];
  return <section className={styles.ticket} aria-labelledby="next-exam" data-hue={subjectHue(exam.course)}>
    <p className={styles.count}><strong data-word={/\d/.test(big) ? undefined : ""}>{big}</strong> <span>{small}</span></p>
    <div className={styles.exam}>
      <p className={styles.kind}>Next exam</p>
      <h2 id="next-exam"><a href={`#exam-${exam.id}`}>{exam.course}</a></h2>
      <p>{exam.title}</p>
      <p className={styles.when}><strong><time dateTime={exam.start.toISOString()}>{day.format(exam.start)}</time></strong><span>{time.format(exam.start)} to {time.format(exam.finish)}</span></p>
      <p className={styles.where}>{[place, seat].filter(Boolean).join(" · ") || "Your room shows here once it is known"}</p>
    </div>
  </section>;
}
