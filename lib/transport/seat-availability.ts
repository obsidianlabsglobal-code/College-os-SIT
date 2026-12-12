const STAFF_COUNT_MAX_AGE_MS = 120_000;

export function remainingSeatEstimateMs(estimatedAt: string, observedAt: string): number | null {
  const age = Date.parse(estimatedAt) - Date.parse(observedAt);
  return age >= 0 && age <= STAFF_COUNT_MAX_AGE_MS ? STAFF_COUNT_MAX_AGE_MS - age : null;
}

/** A head count does not tell us who is sitting. Treat every counted rider as
 * seated for a conservative estimate and respect the total rider limit. */
export function estimatedAvailableSeats(input: {
  seats: number | null;
  capacity: number | null;
  occupancy: { count: number; at: string } | null;
  estimatedAt: string;
}): number | null {
  const { seats, capacity, occupancy, estimatedAt } = input;
  if (seats === null || !Number.isInteger(seats) || seats < 1 ||
      capacity === null || !Number.isInteger(capacity) || capacity < 1 || !occupancy ||
      !Number.isInteger(occupancy.count) || occupancy.count < 0) return null;
  if (remainingSeatEstimateMs(estimatedAt, occupancy.at) === null) return null;
  return Math.max(0, Math.min(seats, capacity) - occupancy.count);
}
