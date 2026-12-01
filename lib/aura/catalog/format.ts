import { viewerLocale } from "../../locale-format";
// Small shared formatters for catalog agents. Dates are always shown in the institution's time zone.
export const when = (value: Date | string, timezone: string) =>
  new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(value));
export const day = (value: Date | string, timezone: string) =>
  new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: timezone }).format(new Date(value));
export const isoDay = (value: Date, timezone: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short" }).format(value);
export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export const clip = (text: string, length = 160) => text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
