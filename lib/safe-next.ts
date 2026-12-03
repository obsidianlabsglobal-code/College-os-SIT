/** Only same-site paths, so a link cannot send people elsewhere after sign-in. */
export function safeNextPath(value: unknown): string | null {
  return typeof value === "string" && /^\/(?!\/)[\w\-/?=&%.]*$/.test(value) && value.length < 300 ? value : null;
}
