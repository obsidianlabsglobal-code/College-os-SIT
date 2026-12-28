"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth, WAIT_CODE, CODES_PER_EMAIL_PER_HOUR, googleSignInEnabled, secondsUntilNewCode, signInCodesThisHour } from "../../lib/auth";
import { signInPath } from "../../lib/sign-in-path";
import { safeNextPath } from "../../lib/safe-next";
import { SECOND_STEP_PAGE } from "../../lib/second-step-plugin";
import { db } from "../../lib/db";
import { signInLimitMessage, withSignInAllowance } from "../../lib/email/quota";

/** Counted for the office's pilot health page; never shown to the person signing in. */
const recordFailure = (email: string, method: "password" | "code") =>
  db.query("INSERT INTO sign_in_failure (email,method) VALUES ($1,$2)", [email.trim().toLowerCase().slice(0, 254), method]).catch(() => undefined);
import type { ActionState } from "./workflow";

async function forwardCookies(response: Response) {
  const cookieStore = await cookies();
  for (const value of response.headers.getSetCookie()) {
    const { parseSetCookieHeader, toCookieOptions } = await import("better-auth/cookies");
    for (const [name, attributes] of parseSetCookieHeader(value)) {
      cookieStore.set(name, attributes.value, toCookieOptions(attributes));
    }
  }
}

/** The person switched on a second step: no session exists yet, only a short-lived ticket for the second step's page. */
const needsSecondStep = async (response: Response) => ((await response.clone().json().catch(() => null)) as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect === true;

export async function signIn(_state: ActionState, form: FormData): Promise<ActionState> {
  const email = form.get("email");
  const password = form.get("password");
  if (typeof email !== "string" || typeof password !== "string" || email.length > 254 || password.length > 128) {
    return { error: "Enter a valid email and password." };
  }
  let second = false;
  try {
    const url = new URL("/api/auth/sign-in/email", process.env.BETTER_AUTH_URL);
    const requestHeaders = new Headers(await headers());
    requestHeaders.set("content-type", "application/json");
    requestHeaders.delete("content-length");
    const response = await auth.handler(new Request(url, {
      method: "POST",
      headers: requestHeaders,
      body: JSON.stringify({ email, password }),
    }));
    if (!response.ok) {
      const refusal = await response.json().catch(() => null) as { code?: string; message?: string } | null;
      if (refusal?.code === WAIT_CODE && refusal.message) return { error: refusal.message };
      await recordFailure(email, "password");
      return { error: response.status === 429 ? "Too many attempts. Try again shortly." : "Sign-in failed. Check your email and password." };
    }
    await forwardCookies(response);
    second = await needsSecondStep(response);
  } catch {
    return { error: "Sign-in is temporarily unavailable." };
  }
  redirect(second ? SECOND_STEP_PAGE : "/");
}

async function authPost(path: string, body: unknown, extra: Record<string, string> = {}) {
  const requestHeaders = new Headers(await headers());
  for (const [key, value] of Object.entries(extra)) requestHeaders.set(key, value);
  requestHeaders.set("content-type", "application/json");
  requestHeaders.delete("content-length");
  return auth.handler(new Request(new URL(`/api/auth${path}`, process.env.BETTER_AUTH_URL), { method: "POST", headers: requestHeaders, body: JSON.stringify(body) }));
}
const emailInput = (value: FormDataEntryValue | null) => typeof value === "string" && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(value.trim()) ? value.trim().toLowerCase() : null;

/** Only same-site paths, so a link cannot send people elsewhere after sign-in. */
const safeNext = (value: FormDataEntryValue | null) => safeNextPath(value);

/** AD-002: send a 6-digit sign-in code to an email. The reply never says whether an account exists. */
export async function requestSignInCode(_state: ActionState, form: FormData): Promise<ActionState> {
  const email = emailInput(form.get("email"));
  if (!email) return { error: "Enter a valid email." };
  try {
    // A new request voids the last emailed code, so past the hourly limit stop here and keep that code working.
    if (await signInCodesThisHour(email) >= CODES_PER_EMAIL_PER_HOUR)
      return { error: "Too many codes for this email in the last hour. Use the code in your newest NEXUS email (check Spam), or try again in an hour." };
    // One code a minute per email: a second tap would void the code that is still on its way.
    const { seconds: wait } = await secondsUntilNewCode(email);
    if (wait > 0) return { error: `A code was sent less than a minute ago. Check your inbox and Spam, or send a new code in ${wait} s.` };
    // AD-002: the email is reserved from the deployment's allowance first, so a person is told plainly when email is at its
    // limit instead of waiting for a code that never comes.
    // The page to open after sign-in travels with the request, so the email's sign-in link lands there too (lib/auth.ts).
    const after = safeNext(form.get("next"));
    const outcome = await withSignInAllowance(() => authPost("/email-otp/send-verification-otp", { email, type: "sign-in" }, after ? { "x-nexus-next": after } : {}));
    if (outcome.refused) return { error: signInLimitMessage(outcome.refused) };
    const response = outcome.value;
    if (response.status === 429) return { error: "Too many codes requested. Wait a while and try again." };
    if (!response.ok) return { error: "We could not send a code right now. Try again shortly." };
  } catch {
    return { error: "We could not send a code right now. Try again shortly." };
  }
  const next = safeNext(form.get("next"));
  redirect(`/login/code?email=${encodeURIComponent(email)}${next ? `&next=${encodeURIComponent(next)}` : ""}`);
}

/** AD-002: sign in with the emailed code; it works once and expires in 10 minutes. */
export async function signInWithCode(_state: ActionState, form: FormData): Promise<ActionState> {
  const email = emailInput(form.get("email"));
  // A pasted "123 456" or "123-456" is the same code.
  const typed = form.get("code");
  const otp = typeof typed === "string" ? typed.replace(/[\s-]/g, "") : "";
  if (!email || !/^\d{6}$/.test(otp)) return { error: "Enter the 6-digit code from the email." };
  let second = false;
  try {
    const response = await authPost("/sign-in/email-otp", { email, otp });
    if (response.status === 429) return { error: "Too many attempts. Try again shortly." };
    if (!response.ok) {
      await recordFailure(email, "code");
      // 403: three wrong tries used up this code. OTP_EXPIRED: older than 10 minutes. Otherwise wrong or replaced by a newer code.
      const reason = response.status === 403 ? "" : ((await response.json().catch(() => null)) as { code?: string } | null)?.code;
      return { error: response.status === 403
        ? "Too many wrong tries for this code. Send a new code below."
        : reason === "OTP_EXPIRED"
          ? "This code has expired. Codes work for 10 minutes. Send a new code below."
          : "That code is not right. Check the 6 digits in your newest NEXUS email; an older email's code stops working once a new one is sent." };
    }
    await forwardCookies(response);
    second = await needsSecondStep(response);
  } catch {
    return { error: "Sign-in is temporarily unavailable." };
  }
  const next = safeNext(form.get("next"));
  if (second) redirect(`${SECOND_STEP_PAGE}${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  redirect(next ?? "/");
}

/** "Continue with Google": Google confirms the email, so no code email is needed. Returns to `next` (same site only). */
export async function signInWithGoogle(_state: ActionState, form: FormData): Promise<ActionState> {
  if (!googleSignInEnabled()) return { error: "Google sign-in is not switched on. Use an email code." };
  const next = safeNext(form.get("next")) ?? "/";
  let url: string | undefined;
  try {
    const response = await authPost("/sign-in/social", { provider: "google", callbackURL: next, errorCallbackURL: "/login/code?google=failed" });
    if (response.status === 429) return { error: "Too many attempts. Try again shortly." };
    if (!response.ok) return { error: "Google sign-in is unavailable right now. Use an email code." };
    url = ((await response.json()) as { url?: string }).url;
    await forwardCookies(response);
  } catch {
    return { error: "Google sign-in is unavailable right now. Use an email code." };
  }
  if (!url || !url.startsWith("https://accounts.google.com/")) return { error: "Google sign-in is unavailable right now. Use an email code." };
  redirect(url);
}

/** Shared phones: end every session of this account, on every device. */
export async function signOutEverywhere() {
  await auth.api.revokeSessions({ headers: await headers() }).catch(() => undefined);
  const response = await auth.api.signOut({ headers: await headers(), asResponse: true });
  await forwardCookies(response);
  redirect(signInPath());
}

export async function signOut() {
  const response = await auth.api.signOut({ headers: await headers(), asResponse: true });
  await forwardCookies(response);
  redirect(signInPath());
}
