import type { Read } from "./words";

// Dates, times and head counts said in an ask. Days are the college's own dates (YYYY-MM-DD); `today` comes from the caller.
export type Said = { from: string | null; to: string | null; half: boolean; time: string | null; people: number | null; minutes: number | null;
  /** A day was named but not understood whole, or it has gone by: a form then leaves its date empty rather than guess. */
  unclear: boolean };

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthOf = (word: string | undefined) => word && /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)$/.test(word) ? months.indexOf(word.slice(0, 3)) : -1;
const weekdays = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const numbers: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ek: 1, teen: 3, char: 4 };
export const plusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const real = (y: number, m: number, d: number) => { const at = new Date(Date.UTC(y, m, d)); return at.getUTCMonth() === m && at.getUTCDate() === d ? at.toISOString().slice(0, 10) : null; };

/** Reads the days, time and people out of the words. `used` marks the words that were part of them. */
export function readDates(words: Read[], today: string): { said: Said; used: Set<number> } {
  const used = new Set<number>(), said: Said = { from: null, to: null, half: false, time: null, people: null, minutes: null, unclear: false };
  const take = (...at: number[]) => at.forEach(i => used.add(i));
  const number = (i: number) => /^\d{1,3}$/.test(words[i]?.word ?? "") ? Number(words[i].word) : numbers[words[i]?.word ?? ""] ?? null;
  const [year, month, date] = today.split("-").map(Number), days: { day: string; at: number; end: number }[] = [];
  /** The coming date with this day (and month): never one that has gone by. */
  const coming = (d: number, m: number | null) => {
    for (let n = 0; n < 13; n++) { const y = year + Math.floor((month - 1 + n) / 12), k = (month - 1 + n) % 12; if (m !== null && k !== m || n === 0 && d < date) continue; const day = real(y, k, d); if (day) return day; if (m === null && n > 1) break; }
    return m === null ? null : real(year + 1, m, d);
  };
  let length: number | null = null;
  for (let i = 0; i < words.length; i++) {
    if (used.has(i)) continue;
    const { word, meaning } = words[i], n = number(i), after = words[i + 1]?.word, add = (day: string | null, ...at: number[]) => { take(...at); if (day) days.push({ day, at: i, end: Math.max(...at) }); else said.unclear = true; };
    if (meaning === "TODAY") add(today, i);
    else if (meaning === "TOMORROW" || meaning === "KAL") add(plusDays(today, 1), i);
    else if (meaning === "DAYAFTER") add(plusDays(today, 2), i);
    else if (meaning === "YESTERDAY") { take(i); said.unclear = true; }
    else if (meaning && weekdays.includes(meaning)) {
      const ahead = (weekdays.indexOf(meaning) - new Date(`${today}T00:00:00Z`).getUTCDay() + 7) % 7, next = words[i - 1]?.meaning === "NEXT";
      add(plusDays(today, ahead || (next ? 7 : 0)), i, ...(next ? [i - 1] : []));
    } else if (meaning === "HALF") { said.half = true; take(i); if (words[i + 1]?.word === "day") take(i + 1); }
    else if (/^\d{4}-\d{2}-\d{2}$/.test(word)) add(Number.isNaN(Date.parse(word)) ? null : word, i);
    else if (/^\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?$/.test(word)) { const [d, m, y] = word.split(/[/.-]/).map(Number); add(m > 12 ? null : y ? real(y < 100 ? 2000 + y : y, m - 1, d) : coming(d, m - 1), i); }
    else if (/^\d{1,2}[:.]\d{2}$/.test(word) || n !== null && /^(am|pm)$/.test(after ?? "") || n !== null && words[i - 1]?.word === "at") {
      const [h, m] = word.split(/[:.]/).map(Number), end = /^(am|pm)$/.test(after ?? "") ? after : null, hour = end === "pm" && h < 12 ? h + 12 : end === "am" && h === 12 ? 0 : !end && h < 8 ? h + 12 : h;
      take(i, ...(end ? [i + 1] : [])); if (hour < 24 && (m || 0) < 60 && !said.time) said.time = `${String(hour).padStart(2, "0")}:${String(m || 0).padStart(2, "0")}`;
    } else if (n !== null) {
      const suffix = /^(st|nd|rd|th)$/.test(after ?? "") ? 1 : 0, next = words[i + 1 + suffix], m = monthOf(next?.word), before = monthOf(words[i - 1]?.word);
      // "20 to 22 dec": the first day takes the month of the second.
      const j = i + 1 + suffix, joined = /^(to|till|until|upto)$/.test(next?.word ?? "") && number(j + 1) !== null ? j + 1 : -1;
      const later = joined < 0 ? -1 : /^(st|nd|rd|th)$/.test(words[joined + 1]?.word ?? "") ? joined + 1 : joined, shared = later < 0 ? -1 : monthOf(words[later + 1]?.word);
      if (joined >= 0 && (shared >= 0 || suffix || later > joined)) add(coming(n, shared >= 0 ? shared : null), i, ...(suffix ? [i + 1] : []));
      else if (m >= 0) add(coming(n, m), i, ...(suffix ? [i + 1] : []), i + 1 + suffix);
      else if (before >= 0) add(coming(n, before), i - 1, i, ...(suffix ? [i + 1] : []));
      else if (suffix && !/^(sem|semester|year|hour|class|period|floor)$/.test(next?.word ?? "")) add(coming(n, null), i, i + 1);
      else if (/^(days?|din|dina)$/.test(next?.word ?? "")) { length = n; take(i, i + 1); }
      else if (/^weeks?$/.test(next?.word ?? "")) { said.unclear = true; take(i, i + 1); }
      else if (next?.meaning === "PEOPLE" || next?.meaning === "STUDENT") { said.people = n; take(i, i + 1); }
      else if (/^(hours?|hrs?)$/.test(next?.word ?? "") || /^(min|mins|minutes)$/.test(next?.word ?? "")) { said.minutes = /^h/.test(next!.word) ? n * 60 : n; take(i, i + 1); }
    } else if (/^weeks?$/.test(word)) { said.unclear = true; take(i, ...(words[i - 1]?.meaning === "NEXT" ? [i - 1] : [])); }
  }
  // "From A to B" is a range; two days said together ("Friday and Monday") are not one, so the form leaves them to the person.
  if (days.length === 1) { said.from = days[0].day; said.to = length ? plusDays(days[0].day, length - 1) : days[0].day; }
  else if (days.length === 2 && ["to", "till", "until", "upto", "se"].includes(words.slice(days[0].end + 1, days[1].at).map(x => x.word).join(" "))) {
    said.from = days[0].day; said.to = days[1].day < days[0].day ? null : days[1].day; if (!said.to) said.unclear = true;
  } else if (days.length) said.unclear = true;
  if (said.unclear) { said.from = null; said.to = null; }
  return { said, used };
}
