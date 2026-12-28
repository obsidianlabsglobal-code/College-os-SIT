const MINUTE = 60_000;

/** The hour that ends now, at the last five minutes, as the college's clock says it. Within the first hour of a day it would begin on the day before
 * and end before it began, so it is then the last full hour of yesterday. */
export function lastHour(now: Date, timezone: string) {
  const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone });
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone });
  let end = now.getTime() - now.getTime() % (5 * MINUTE);
  if (day.format(end - 60 * MINUTE) !== day.format(end)) { const [h, m] = time.format(end).split(":").map(Number); end -= (h * 60 + m + 5) * MINUTE; }
  return { date: day.format(end), start: time.format(end - 60 * MINUTE), end: time.format(end) };
}
