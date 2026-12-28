/** The college's today and the next days, for the quick choices of a date box: "Today", "Tomorrow", then "Wed 30 Dec". */
export function quickDays(timeZone: string, locale: string, count = 4, now = new Date()) {
  const today = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone }).format(now);
  const day = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return Array.from({ length: count }, (_, n) => { const at = new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000);
    return { iso: at.toISOString().slice(0, 10), label: n === 0 ? "Today" : n === 1 ? "Tomorrow" : day.format(at) }; });
}
