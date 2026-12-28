// The one way the app shows a time of day to people: the 12-hour clock with an upper-case AM or PM and no leading zero
// ("8:00 AM", "2:30 PM"), in the college's time zone (Asia/Kolkata) unless a page passes its institution's own. Stored
// values, form fields (<input type="time">), URL parameters, API payloads and logs keep their 24-hour "HH:MM".

export const collegeTimeZone = "Asia/Kolkata";

const made = new Map<string, Intl.DateTimeFormat>();
/** A date formatter, made once for each kind. Making one takes longer than formatting a hundred dates with it, and a page asks for the same few
 * hundreds of times. They never change, so everyone can use the same one. */
export function dateFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale} ${JSON.stringify(options)}`;
  let format = made.get(key);
  if (!format) {
    if (made.size > 500) made.clear();
    made.set(key, format = new Intl.DateTimeFormat(locale, options));
  }
  return format;
}

/** The college's date, "2026-12-28", at a moment. The server runs on UTC, where the day changes only at 5:30 in the morning in India. */
export const collegeDay = (at: Date = new Date()) => dateFormat("sv-SE", { dateStyle: "short", timeZone: collegeTimeZone }).format(at);

type Part = Intl.DateTimeFormatPart | Intl.DateTimeRangeFormatPart;

/** Options with the 12-hour clock forced on wherever an hour is shown (an explicit `hour` or a `timeStyle`). */
export function twelveHourOptions(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
  const shown = { ...options };
  delete shown.hour12;
  if (shown.hour === "2-digit") shown.hour = "numeric";
  return shown.hour || shown.timeStyle ? { ...shown, hourCycle: "h12" } : shown;
}

/** Upper-case AM/PM, no leading zero on the hour, and an ordinary space before AM/PM (ICU writes a narrow one). */
const tidy = (parts: Part[]) => parts.map(p => p.type === "dayPeriod" ? p.value.toUpperCase()
  : p.type === "hour" && /^0\d$/.test(p.value) ? p.value.slice(1)
  : p.type === "literal" ? p.value.replace(/ /g, " ") : p.value).join("");

/** An Intl.DateTimeFormat look-alike that always shows 12-hour time ("2:30 PM"); dates are left to the locale. */
export function twelveHourFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions) {
  const format = dateFormat(locale, twelveHourOptions(options));
  return {
    format: (value?: Date | number) => tidy(format.formatToParts(value)),
    formatToParts: (value?: Date | number) => format.formatToParts(value),
    formatRange: (start: Date | number, end: Date | number) => tidy(format.formatRangeToParts(start, end)),
    formatRangeToParts: (start: Date | number, end: Date | number) => format.formatRangeToParts(start, end),
    resolvedOptions: () => format.resolvedOptions(),
  };
}

const clockFormats = new Map<string, ReturnType<typeof twelveHourFormat>>();
const clockFormat = (timeZone: string) => {
  let made = clockFormats.get(timeZone);
  if (!made) clockFormats.set(timeZone, made = twelveHourFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }));
  return made;
};

/** "2:30 PM" for an instant, in the college's time zone (or the one given). Returns "" for a missing or invalid value. */
export function clockTime(at: Date | number | string | null | undefined, timeZone: string = collegeTimeZone) {
  if (at === null || at === undefined || at === "") return "";
  const instant = at instanceof Date ? at : new Date(at);
  return Number.isNaN(instant.getTime()) ? "" : clockFormat(timeZone).format(instant);
}

/** "2:30 PM" from minutes after midnight (870). */
export function minutesClock(minutes: number) {
  const whole = ((Math.round(minutes) % 1440) + 1440) % 1440, h = Math.floor(whole / 60), m = whole % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/**
 * "2:30 PM" from a stored wall-clock time ("14:30", "14:30:00", "9:05"). Text that is not a time is returned unchanged,
 * so a label such as "Not set" passes through.
 */
export function wallTime(hhmm: string | null | undefined) {
  if (!hhmm) return "";
  const m = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(hhmm.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return hhmm;
  return minutesClock(Number(m[1]) * 60 + Number(m[2]));
}

/** "9 AM" for an hour of the day (0 to 23), for chart axes. */
export const hourLabel = (hour: number) => {
  const h = ((Math.round(hour) % 24) + 24) % 24;
  return `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;
};

/** Every 24-hour "HH:MM" inside a piece of text rewritten as 12-hour ("Bus at 07:20" becomes "Bus at 7:20 AM"). */
export const twelveHourText = (text: string) =>
  text.replace(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\b(?!\s?(?:[AaPp]\.?[Mm]\b))/g, (_all, h: string, m: string) => minutesClock(Number(h) * 60 + Number(m)));

/** "9 AM" on the hour and "9:30 AM" otherwise, for chart axes where space is short. */
export const axisClock = (at: Date | number | string, timeZone: string = collegeTimeZone) => clockTime(at, timeZone).replace(/:00 /, " ");
