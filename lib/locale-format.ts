import { cache } from "react";
import { twelveHourFormat, wallTime } from "./time-format";

// SL-010 / ID-011: the shared date, time and number formatting. The locale is the member's own choice in Settings, or else
// the college's format set by the office (en-IN until changed). Only formatting changes; the interface text stays in
// English. Pages pass the institution's time zone; code that formats without a page's locale uses `viewerLocale()`.
export const formatLocales = ["en-IN", "en-GB", "en-US", "kn-IN"] as const;
export type FormatLocale = (typeof formatLocales)[number];
export const defaultLocale: FormatLocale = "en-IN";
export const localeLabels: Record<FormatLocale, string> = {
  "en-IN": "English (India)", "en-GB": "English (UK)", "en-US": "English (US)", "kn-IN": "Kannada (India)",
};

const known = (value: string | null | undefined): FormatLocale => formatLocales.find(l => l === value) ?? defaultLocale;

/** Formatters for one viewer: `dateTime` (date and time), `date`, `time`, `dayMonth` (short day and month) and `number`. */
export function formats(locale: string | null | undefined, timeZone: string) {
  const tag = known(locale);
  const make = (options: Intl.DateTimeFormatOptions) => twelveHourFormat(tag, { ...options, timeZone });
  const dateTime = make({ dateStyle: "medium", timeStyle: "short" }), date = make({ dateStyle: "medium" }), time = make({ timeStyle: "short" });
  const dayMonth = make({ day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const long = make({ weekday: "long", day: "numeric", month: "long" });
  const number = new Intl.NumberFormat(tag);
  return {
    locale: tag,
    dateTime: (value: Date) => dateTime.format(value),
    date: (value: Date) => date.format(value),
    time: (value: Date) => time.format(value),
    dayMonth: (value: Date) => dayMonth.format(value),
    weekday: (value: Date) => long.format(value),
    number: (value: number) => number.format(value),
  };
}
export type Formats = ReturnType<typeof formats>;

// The signed-in viewer's locale for this request (their own, or else the college's). `scope()` records it once the workspace is resolved, so any server
// component rendered after that formats in the viewer's locale. Outside a request render (server actions, the worker,
// tests) the default is used.
const slot = cache(() => ({ locale: defaultLocale as FormatLocale }));
export const setViewerLocale = (locale: string | null | undefined) => { slot().locale = known(locale); };
export const viewerLocale = (): FormatLocale => slot().locale;

/**
 * A date formatter that reads the viewer's locale each time it formats (safe to create at module level). Times of day
 * always show on the 12-hour clock with AM/PM ("2:30 PM"), whatever the locale.
 */
export function localeDateFormat(options: Intl.DateTimeFormatOptions) {
  const make = () => twelveHourFormat(viewerLocale(), options);
  return { format: (value?: Date | number) => make().format(value), formatToParts: (value?: Date | number) => make().formatToParts(value),
    formatRange: (start: Date | number, end: Date | number) => make().formatRange(start, end),
    formatRangeToParts: (start: Date | number, end: Date | number) => make().formatRangeToParts(start, end), resolvedOptions: () => make().resolvedOptions() };
}
/** A number formatter that reads the viewer's locale each time it formats (safe to create at module level). */
export function localeNumberFormat(options?: Intl.NumberFormatOptions) {
  const make = () => new Intl.NumberFormat(viewerLocale(), options);
  return { format: (value: number | bigint) => make().format(value), formatToParts: (value: number | bigint) => make().formatToParts(value) };
}

/** A stored wall-clock time ("HH:MM", e.g. a period or study block) shown like every other time: "9:00 AM". */
export const wallClock = (hhmm: string) => wallTime(hhmm);
