import { headers } from "next/headers";
import { auth, CODES_PER_EMAIL_PER_HOUR, secondsUntilNewCode, signInCodesThisHour } from "./auth";
import { signInLimitMessage, withSignInAllowance } from "./email/quota";

/** A form's request to one of the sign-in library's own addresses, with the caller's cookies and network address. */
export async function authPost(path: string, body: unknown, extra: Record<string, string> = {}) {
  const requestHeaders = new Headers(await headers());
  for (const [key, value] of Object.entries(extra)) requestHeaders.set(key, value);
  requestHeaders.set("content-type", "application/json");
  requestHeaders.delete("content-length");
  return auth.handler(new Request(new URL(`/api/auth${path}`, process.env.BETTER_AUTH_URL), { method: "POST", headers: requestHeaders, body: JSON.stringify(body) }));
}

/** Emails a 6-digit code under the limits every code has. Answers why it was not sent, or null. Never says whether an account exists. */
export async function sendCode(email: string, extra: Record<string, string> = {}): Promise<string | null> {
  try {
    // A new request voids the last emailed code, so past the hourly limit stop here and keep that code working.
    if (await signInCodesThisHour(email) >= CODES_PER_EMAIL_PER_HOUR)
      return "Too many codes for this email in the last hour. Use the code in your newest NEXUS email (check Spam), or try again in an hour.";
    // One code a minute per email: a second tap would void the code that is still on its way.
    const { seconds: wait } = await secondsUntilNewCode(email);
    if (wait > 0) return `A code was sent less than a minute ago. Check your inbox and Spam, or send a new code in ${wait} s.`;
    // AD-002: the email is reserved from the deployment's allowance first, so a person is told plainly when email is at its
    // limit instead of waiting for a code that never comes.
    const outcome = await withSignInAllowance(() => authPost("/email-otp/send-verification-otp", { email, type: "sign-in" }, extra));
    if (outcome.refused) return signInLimitMessage(outcome.refused);
    if (outcome.value.status === 429) return "Too many codes requested. Wait a while and try again.";
    return outcome.value.ok ? null : "We could not send a code right now. Try again shortly.";
  } catch {
    return "We could not send a code right now. Try again shortly.";
  }
}
