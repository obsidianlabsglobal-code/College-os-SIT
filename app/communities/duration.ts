// FC-024: review turnaround as plain words ("3 hours 5 minutes", "2 days 4 hours").
const unit = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;

export function duration(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined) return "None yet";
  if (seconds < 60) return "Under a minute";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return unit(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${unit(hours, "hour")} ${unit(minutes % 60, "minute")}` : unit(hours, "hour");
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${unit(days, "day")} ${unit(hours % 24, "hour")}` : unit(days, "day");
}
