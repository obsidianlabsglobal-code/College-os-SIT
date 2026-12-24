import type { MySeat } from "../../../lib/exam-seating";
import styles from "./seating.module.css";

/** A student's own seat, beside the exam it is for. */
export function SeatNote({ seat }: { seat: MySeat | undefined }) {
  if (!seat) return null;
  if (seat.lost) return <p className="tag tag-attention">You have no seat now. Ask the exam office.</p>;
  if (!seat.ready) return <p className="tag tag-attention">Your seat is being changed. Look here again before the exam.</p>;
  return <p className={styles.mySeat}><span>Your seat</span><strong>{seat.room}, row {seat.row}, seat {seat.seat}</strong><span>{seat.location} · Row 1 is at the front</span></p>;
}
