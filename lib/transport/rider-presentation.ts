import type { StudentTimeline } from "./student-timeline";

export function riderPresentation(data: StudentTimeline, offline: boolean) {
  const pickup = data.timeline.find(stop => stop.pickup);
  if (offline) return { status: "offline", minutes: null, pickup } as const;
  if (data.disruption === "breakdown") return { status: "breakdown", minutes: null, pickup } as const;
  const minutes = pickup?.expected != null && !pickup.passed && data.state !== "no-signal"
    ? Math.max(0, Math.ceil((Date.parse(pickup.expected) - Date.parse(data.estimatedAt)) / 60_000))
    : null;
  const status = data.disruption === "delayed" || (pickup?.delay ?? 0) > 0 ? "delayed"
    : pickup?.passed ? "passed" : minutes !== null && !data.usedBackup ? "on-time" : "schedule";
  return { status, minutes, pickup } as const;
}
