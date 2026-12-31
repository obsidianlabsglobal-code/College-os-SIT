import { localeDateFormat } from "../locale-format";
import type { Read } from "./words";

// Dates, times and head counts said in an ask. Days are the college's own dates (YYYY-MM-DD); `today` comes from the caller.
export type Said = { from: string | null; to: string | null; half: boolean; time: string | null; people: number | null; minutes: number | null;
  /** A day was named but not understood whole: a form then leaves its date empty rather than guess. */
  unclear: boolean;
  /** "For 3 days" beside no day that starts them. */ days: number | null };

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthOf = (word: string | undefined) => word && /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)$/.test(word) ? months.indexOf(word.slice(0, 3)) : -1;
const weekdays = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const numbers: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ek: 1, teen: 3, char: 4, ondu: 1, eradu: 2, yeradu: 2, mooru: 3, muru: 3, nalku: 4, naalku: 4, aidu: 5 };
export const plusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const real = (y: number, m: number, d: number) => { const at = new Date(Date.UTC(y, m, d)); return at.getUTCMonth() === m && at.getUTCDate() === d ? at.toISOString().slice(0, 10) : null; };

/** Words that put the sentence in the past, so "friday" and "kal" are behind us. */
export const pastTense = /\b(?:was|were|did|didnt|had|got(?! (?:a |an |to |high |bad |severe )*(?:fever|cold|cough|sick|ill|headache|hurt|injured|jaundice|dengue|typhoid|marriage|function|work|go)\b)|missed|happened|taught|gave|took|came|tha|thi|thay|hua|hui|hue|gaya|gayi|gaye|aaya|aayi|ittu|itta|aytu|aytha|aaytu|aaytha|hodru|bandilla)\b/;
/** How long after a date without a year it is still that date and not the next one: "28 dec" on 29 December, "20 nov" in January. */
const justGone = { month: 60, day: 7 };

/** The date with this day (and month) that is nearest in talk: the one just gone, else the coming one. In the past tense always the last one. */
function dated(d: number, m: number | null, today: string, past: boolean, justComing = false) {
  const [year, month] = today.split("-").map(Number), look = (step: 1 | -1) => {
    for (let n = 0; n < 49; n++) { const k = month - 1 + n * step, y = year + Math.floor(k / 12), at = (k % 12 + 12) % 12; if (m !== null && at !== m) continue; const day = real(y, at, d); if (day && (step > 0 ? day >= today : day <= today)) return day; if (m !== null && n > 12) return null; }
    return null;
  };
  const last = justComing ? null : look(-1);
  return last && (past || Date.parse(today) - Date.parse(last) <= (m === null ? justGone.day : justGone.month) * 86_400_000) ? last : look(1);
}

/** A day in words, with its year when that is not this one: "28 Dec" said in January is never left to guess. */
export function dayWriter(today: string, timeZone: string) {
  const parts = { weekday: "short", day: "numeric", month: "short" } as const, clock = { hour: "numeric", minute: "2-digit" } as const, local = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" });
  const write = (zone: string, more: object) => { const near = localeDateFormat({ timeZone: zone, ...parts, ...more }), far = localeDateFormat({ timeZone: zone, ...parts, year: "numeric", ...more }); return (at: Date, day: string) => (day.slice(0, 4) === today.slice(0, 4) ? near : far).format(at).replace(/(\p{L}), (?=20\d\d)/u, "$1 "); };
  const day = write("UTC", {}), moment = write(timeZone, clock);
  return { day: (d: string) => day(new Date(`${d}T12:00:00Z`), d), dayOf: (at: Date) => { const d = local.format(at); return day(new Date(`${d}T12:00:00Z`), d); }, moment: (at: Date) => moment(at, local.format(at)), localDay: (at: Date) => local.format(at) };
}

/** Reads the days, time and people out of the words. `used` marks the words that were part of them. `past`: the sentence looks back. */
export function readDates(words: Read[], today: string, past = false): { said: Said; used: Set<number> } {
  const used = new Set<number>(), said: Said = { from: null, to: null, half: false, time: null, people: null, minutes: null, unclear: false, days: null };
  const take = (...at: number[]) => at.forEach(i => used.add(i));
  const number = (i: number) => /^\d{1,3}$/.test(words[i]?.word ?? "") ? Number(words[i].word) : numbers[words[i]?.word ?? ""] ?? null;
  /** `after`: the same words read from another day on, for the end of a range. */
  const days: { day: string; at: number; end: number; weekday: boolean; after: (day: string) => string | null }[] = [];
  const yearAt = (i: number) => /^20\d{2}$/.test(words[i]?.word ?? "") ? Number(words[i].word) : null;
  let length: number | null = null;
  for (let i = 0; i < words.length; i++) {
    if (used.has(i)) continue;
    const { word, meaning } = words[i], n = number(i), after = words[i + 1]?.word, fixed = (day: string | null, at: number[], after?: (day: string) => string | null) => { take(...at); if (day) days.push({ day, at: i, end: Math.max(...at), weekday: weekdays.includes(meaning ?? ""), after: after ?? (() => null) }); else said.unclear = true; };
    const add = (day: string | null, ...at: number[]) => fixed(day, at), on = (d: number, m: number | null, ...at: number[]) => { const last = Math.max(...at) + 1, y = m === null ? null : yearAt(last); fixed(y === null ? dated(d, m, today, past) : real(y, m!, d), y === null ? at : [...at, last], base => y === null ? dated(d, m, base, false, true) : null); };
    if (meaning === "TODAY") add(today, i);
    else if (meaning === "TOMORROW") add(plusDays(today, 1), i);
    else if (meaning === "KAL") add(plusDays(today, past ? -1 : 1), i);
    else if (meaning === "DAYAFTER") add(plusDays(today, word === "parso" && past ? -2 : 2), i);
    else if (meaning === "YESTERDAY") add(plusDays(today, /before|monne/.test(word) ? -2 : -1), i);
    else if (meaning && weekdays.includes(meaning)) {
      const before = words[i - 1], next = before?.meaning === "NEXT", last = /^(last|previous|prev|past|pichle|pichla|hinde|hindina|kaleda)$/.test(before?.word ?? "");
      const ahead = (from: string) => (weekdays.indexOf(meaning) - new Date(`${from}T00:00:00Z`).getUTCDay() + 7) % 7, days = ahead(today);
      fixed(plusDays(today, last || past && !next ? days ? days - 7 : last ? -7 : 0 : days || (next ? 7 : 0)), [i, ...(next || last ? [i - 1] : [])], base => plusDays(base, ahead(base)));
    } else if (meaning === "HALF") { said.half = true; take(i); if (words[i + 1]?.word === "day") take(i + 1); }
    else if (/^\d{4}-\d{2}-\d{2}$/.test(word)) { const [y, m, d] = word.split("-").map(Number); add(real(y, m - 1, d), i); }
    else if (/^\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?$/.test(word) && !/^\d{1,2}\.(?:1[3-9]|[2-5]\d)$/.test(word)) { const [d, m, y] = word.split(/[/.-]/).map(Number); if (m > 12) add(null, i); else if (y) add(real(y < 100 ? 2000 + y : y, m - 1, d), i); else on(d, m - 1, i); }
    else if (/^\d{1,2}[:.]\d{2}$/.test(word) || n !== null && /^(am|pm)$/.test(after ?? "") || n !== null && words[i - 1]?.word === "at") {
      const [h, m] = word.split(/[:.]/).map(Number), end = /^(am|pm)$/.test(after ?? "") ? after : null, hour = end === "pm" && h < 12 ? h + 12 : end === "am" && h === 12 ? 0 : !end && h < 8 ? h + 12 : h;
      take(i, ...(end ? [i + 1] : [])); if (hour < 24 && (m || 0) < 60 && !said.time) said.time = `${String(hour).padStart(2, "0")}:${String(m || 0).padStart(2, "0")}`;
    } else if (n !== null) {
      const suffix = /^(st|nd|rd|th)$/.test(after ?? "") ? 1 : 0, next = words[i + 1 + suffix], m = monthOf(next?.word), before = monthOf(words[i - 1]?.word);
      // "20 to 22 dec": the first day takes the month of the second.
      const j = i + 1 + suffix, joined = /^(to|till|until|upto)$/.test(next?.word ?? "") && number(j + 1) !== null ? j + 1 : -1;
      const later = joined < 0 ? -1 : /^(st|nd|rd|th)$/.test(words[joined + 1]?.word ?? "") ? joined + 1 : joined, shared = later < 0 ? -1 : monthOf(words[later + 1]?.word);
      if (joined >= 0 && (shared >= 0 || suffix || later > joined)) on(n, shared >= 0 ? shared : null, i, ...(suffix ? [i + 1] : []));
      else if (m >= 0) on(n, m, i, ...(suffix ? [i + 1] : []), i + 1 + suffix);
      else if (before >= 0) on(n, before, i - 1, i, ...(suffix ? [i + 1] : []));
      else if (suffix && !/^(sem|semester|year|hour|class|period|floor)$/.test(next?.word ?? "")) on(n, null, i, i + 1);
      else if (/^(days?|din|dina)$/.test(next?.word ?? "") && /^(ago|back|pehle|pahle|munche|hinde)$/.test(words[i + 2]?.word ?? "")) add(plusDays(today, -n), i, i + 1, i + 2);
      else if (/^(days?|din|dina)$/.test(next?.word ?? "") && (/^(later|baad)$/.test(words[i + 2]?.word ?? "") || /^(in|after)$/.test(words[i - 1]?.word ?? ""))) add(plusDays(today, n), i, i + 1, ...(/^(later|baad)$/.test(words[i + 2]?.word ?? "") ? [i + 2] : []));
      else if (/^(days?|din|dina)$/.test(next?.word ?? "")) { length = n; take(i, i + 1); }
      else if (/^weeks?$/.test(next?.word ?? "")) { said.unclear = true; take(i, i + 1); }
      else if (next?.meaning === "PEOPLE" || next?.meaning === "STUDENT") { said.people = n; take(i, i + 1); }
      else if (/^(hours?|hrs?)$/.test(next?.word ?? "") || /^(min|mins|minutes)$/.test(next?.word ?? "")) { said.minutes = /^h/.test(next!.word) ? n * 60 : n; take(i, i + 1); }
    } else if (/^weeks?$/.test(word)) { said.unclear = true; take(i, ...(words[i - 1]?.meaning === "NEXT" ? [i - 1] : [])); }
  }
  // "Monday 28 dec" is one day said twice; when the two do not agree, neither is believed.
  if (days.length > 1) for (let k = 0; k < days.length - 1;) {
    const [a, b] = days.slice(k, k + 2), date = a.weekday ? b : a, name = a.weekday ? a : b;
    if (a.weekday === b.weekday || words.slice(a.end + 1, b.at).some(x => x.meaning !== "FILLER" || /^(to|till|until|upto|se|and|or)$/.test(x.word))) { k++; continue; }
    if (new Date(date.day).getUTCDay() !== new Date(name.day).getUTCDay()) said.unclear = true;
    days.splice(k, 2, { ...date, at: a.at, end: b.end });
  }
  // "From A to B" is a range; two days said together ("Friday and Monday") are not one, so the form leaves them to the person.
  if (!days.length) said.days = length;
  if (days.length === 1) { said.from = days[0].day; said.to = length ? plusDays(days[0].day, length - 1) : days[0].day; }
  else if (days.length === 2 && ["to", "till", "until", "upto", "se"].includes(words.slice(days[0].end + 1, days[1].at).map(x => x.word).join(" "))) {
    // "28 dec to 2 jan", "monday to wednesday": the end is the first such day after the start, and never months away.
    const [{ day: start }, last] = days, end = last.day >= start ? last.day : last.after(start);
    said.from = start; said.to = end && Date.parse(end) - Date.parse(start) <= 120 * 86_400_000 ? end : null; if (!said.to) said.unclear = true;
  } else if (days.length) said.unclear = true;
  if (said.unclear) { said.from = null; said.to = null; }
  return { said, used };
}
