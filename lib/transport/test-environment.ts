/** A startup check. Do not include environment values (one is a secret) in errors. */
export function assertTransportStartup(env: Readonly<Record<string, string | undefined>>, productionStart = false) {
  if (!productionStart && env.NODE_ENV !== "production" && env.NEXUS_FICTIONAL_PILOT !== "true") return;
  const forbidden = ["NEXUS_TRANSPORT_LOCAL_TEST", "NEXUS_TRANSPORT_SIMULATION_ENABLED", "NEXUS_TRANSPORT_BOARDING_SECRET"]
    .filter(key => env[key] !== undefined);
  if (forbidden.length) {
    throw new Error("NEXUS transport: remove test-only settings before starting production or pilot: " + forbidden.join(", "));
  }
}

export function transportBoardingSecret() {
  const value = process.env.NEXUS_TRANSPORT_LIVE_BOARDING_SECRET ??
    (process.env.NODE_ENV !== "production" && process.env.NEXUS_FICTIONAL_PILOT !== "true" ? process.env.NEXUS_TRANSPORT_BOARDING_SECRET : undefined);
  return value && value.length >= 32 ? value : null;
}
