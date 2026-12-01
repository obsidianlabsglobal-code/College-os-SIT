/**
 * Local development and the fictional demo only: when BETTER_AUTH_URL is a loopback address, accept the app at either
 * loopback name, so opening http://localhost:3000 or http://127.0.0.1:3000 both sign in (Better Auth otherwise answers
 * "Invalid origin" for the one that differs from BETTER_AUTH_URL). Production starts and the fictional pilot get no
 * extra origins, so hosted behaviour is unchanged.
 */
export function loopbackTrustedOrigins(env: Readonly<Record<string, string | undefined>>): string[] {
  if (env.NODE_ENV === "production" || env.NEXUS_FICTIONAL_PILOT === "true") return [];
  let url: URL;
  try { url = new URL(env.BETTER_AUTH_URL ?? ""); } catch { return []; }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) return [];
  const port = url.port ? `:${url.port}` : "";
  return [`http://127.0.0.1${port}`, `http://localhost${port}`];
}
