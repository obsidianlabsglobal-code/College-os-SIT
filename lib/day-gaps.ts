type Span = { start: Date; finish: Date };
const words = (minutes: number) => [minutes >= 60 && `${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ");

/** The free time in front of each class of one day (in order of their start), from 20 minutes on: null where the next one follows on. */
export function dayGaps(classes: readonly Span[], now: Date): ({ text: string; now: boolean } | null)[] {
  let busyUntil = classes[0]?.start.getTime() ?? 0;
  return classes.map(({ start, finish }) => {
    const from = busyUntil, minutes = Math.round((start.getTime() - from) / 60_000);
    busyUntil = Math.max(from, finish.getTime());
    if (minutes < 20) return null;
    const here = from <= now.getTime() && now < start, left = Math.max(1, Math.round((start.getTime() - now.getTime()) / 60_000));
    return { text: here ? `Free now. The next class is in ${words(left)}` : `${words(minutes)} free`, now: here };
  });
}

/** The Monday of the week that holds this day (both as 2026-12-29). */
export function mondayOf(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  return new Date(at.getTime() - ((at.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
}
