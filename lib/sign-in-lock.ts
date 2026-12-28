import { db } from "./db";

// Wrong passwords on one email, counted wherever they come from (the limit per network address is separate, in lib/auth.ts).
// After six tries in a day the next one waits, and the wait grows: 1 minute, then 2, 4, 8, 15, 30 and at most 60. It is never
// permanent, a right password clears it, and an email code still signs the person in while they wait. An email without an account
// is counted the same way, so the wait does not say whether an account exists.
export const TRIES_BEFORE_WAIT = 6;
const waits = [1, 2, 4, 8, 15, 30, 60];
/** Minutes to wait after this many tries without a right password. */
export const waitAfter = (tries: number) => tries < TRIES_BEFORE_WAIT ? 0 : waits[Math.min(tries - TRIES_BEFORE_WAIT, waits.length - 1)];

const tidy = (email: string) => email.trim().toLowerCase().slice(0, 254);

/**
 * Counts a try before the password is checked, so many tries sent at the same moment cannot slip past, and says how many seconds
 * to wait. 0 means the password may be checked now.
 */
export async function countTry(email: string): Promise<number> {
  const address = tidy(email);
  const { rowCount } = await db.query(`INSERT INTO sign_in_lock AS l (email,tries) VALUES ($1,1)
    ON CONFLICT (email) DO UPDATE SET last_at=clock_timestamp(),
      tries=CASE WHEN l.last_at < clock_timestamp()-interval '1 day' THEN 1 ELSE least(l.tries+1,100000) END,
      locked_until=CASE WHEN l.last_at >= clock_timestamp()-interval '1 day' AND l.tries+1 >= $2
        THEN clock_timestamp()+make_interval(mins => ($3::int[])[least(l.tries+2-$2, cardinality($3::int[]))]) END
    WHERE l.locked_until IS NULL OR l.locked_until <= clock_timestamp()`, [address, TRIES_BEFORE_WAIT, waits]);
  return rowCount ? 0 : secondsToWait(address);
}

export async function secondsToWait(email: string): Promise<number> {
  const { rows: [row] } = await db.query<{ seconds: number }>("SELECT ceil(extract(epoch FROM locked_until-clock_timestamp()))::int AS seconds FROM sign_in_lock WHERE email=$1", [tidy(email)]);
  return Math.max(1, row?.seconds ?? 1);
}

/** A right password: the count starts again. */
export const clearTries = (email: string) => db.query("DELETE FROM sign_in_lock WHERE email=$1", [tidy(email)]);

/** The same words for every email, with or without an account. */
export function waitMessage(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  return `Too many wrong passwords for this email. Try again in ${minutes === 1 ? "1 minute" : `${minutes} minutes`}, or sign in with an email code.`;
}

/** Wrong passwords on the signed-in person's own account in the last 30 days, for their Settings page. */
export async function myWrongPasswords(email: string) {
  const { rows: [row] } = await db.query<{ count: number; last: Date | null }>(
    "SELECT count(*)::int AS count,max(failed_at) AS last FROM sign_in_failure WHERE email=$1 AND method='password' AND failed_at > clock_timestamp()-interval '30 days'", [tidy(email)]);
  return row;
}
