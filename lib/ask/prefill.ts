import type { Details } from "./understand";

// A form opened from the ask box carries what was said in its address: `fill` names the form and each `f_…` one field. The page checks
// every value again here and only puts it in the empty form; nothing is saved until the person presses the form's own button. An address
// is written to server logs, so the reason for leave, and anything for a grievance, a safety report or ragging, is never put in it.
export type FormName = "leave" | "letter" | "certificate" | "request" | "case" | "book" | "notice" | "correction";
type Params = Record<string, string | string[] | undefined>;

export function fillParams(form: FormName, details: Partial<Record<keyof Details | "audience", string | number | boolean | undefined>>) {
  const out: [string, string][] = [["fill", form]];
  for (const [key, value] of Object.entries(details)) if (value !== undefined && value !== false && value !== "") out.push([`f_${key}`, value === true ? "1" : String(value)]);
  return out;
}

const text = (value: unknown, most: number) => typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, most) || undefined : undefined;
const day = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value ? value : undefined;
const whole = (value: unknown, least: number, most: number) => typeof value === "string" && /^\d{1,4}$/.test(value) && Number(value) >= least && Number(value) <= most ? Number(value) : undefined;

/** What the address asks this form to start with; nothing when it is for another form or not well formed. */
export function prefill(params: Params, form: FormName) {
  const mine = params.fill === form, get = (key: string) => mine ? params[`f_${key}`] : undefined, from = day(get("from")), to = day(get("to"));
  const values = { from, to: to && from && to < from ? undefined : to, half: get("half") === "1", kind: text(get("kind"), 20), date: day(get("date")),
    time: typeof get("time") === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(get("time") as string) ? get("time") as string : undefined,
    people: whole(get("people"), 1, 5000), minutes: whole(get("minutes"), 15, 600), title: text(get("title"), 160), purpose: text(get("purpose"), 200),
    audience: text(get("audience"), 60) };
  return { ...values, asked: mine };
}

/** The college's own name for a kind of leave that was said; nothing when none, or more than one, fits. */
export function leaveKind(said: string | undefined, kinds: readonly string[]) {
  const word = said === "casual" ? /casual/i : said === "earned" ? /earned/i : said === "duty" ? /\bduty\b/i : null, fits = word ? kinds.filter(k => word.test(k)) : [];
  return fits.length === 1 ? fits[0] : undefined;
}
