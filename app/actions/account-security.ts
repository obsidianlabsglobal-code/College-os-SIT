"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { auth, WEAK_CODE } from "../../lib/auth";
import { safeNextPath } from "../../lib/safe-next";
import { account, scope } from "../../lib/scope";
import { scanPicture, secondStepState, switchOffFor } from "../../lib/second-step";
import { clearTries, countTry } from "../../lib/sign-in-lock";
import type { ActionState } from "./workflow";

// The person's own password and second step, and the step's page at sign-in. Every change asks for the password or a code again.
async function call(path: string, body: unknown) {
  const sent = new Headers(await headers());
  sent.set("content-type", "application/json");
  sent.delete("content-length");
  const response = await auth.handler(new Request(new URL(`/api/auth${path}`, process.env.BETTER_AUTH_URL), { method: "POST", headers: sent, body: JSON.stringify(body) }));
  if (response.ok) {
    const jar = await cookies();
    const { parseSetCookieHeader, toCookieOptions } = await import("better-auth/cookies");
    for (const value of response.headers.getSetCookie()) for (const [name, attributes] of parseSetCookieHeader(value)) jar.set(name, attributes.value, toCookieOptions(attributes));
  }
  return { ok: response.ok, status: response.status, body: await response.json().catch(() => ({})) as Record<string, unknown> };
}
const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value : ""; };
const code = (form: FormData) => text(form, "code").trim().replace(/\s/g, "");
const slow = (seconds: number) => `Too many wrong tries. Wait ${Math.ceil(seconds / 60)} ${Math.ceil(seconds / 60) === 1 ? "minute" : "minutes"}, then try again.`;

export async function changePasswordAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await account();
  if (text(form, "new") !== text(form, "again")) return { error: "The two new passwords are not the same." };
  const wait = await countTry(user.email);
  if (wait) return { error: slow(wait) };
  try {
    const answer = await call("/change-password", { currentPassword: text(form, "current"), newPassword: text(form, "new"), revokeOtherSessions: true });
    if (!answer.ok) {
      if (answer.body.code === WEAK_CODE || answer.body.code === "PASSWORD_TOO_SHORT" || answer.body.code === "PASSWORD_TOO_LONG") {
        await clearTries(user.email);  // a weak new password is not a wrong try at the old one
        return { error: String(answer.body.message) };
      }
      return { error: "Your present password is not right." };
    }
  } catch { return { error: "The password could not be changed right now. Your old one still works." }; }
  await clearTries(user.email);
  revalidatePath("/settings");
  return { message: "Password changed. Every other device was signed out." };
}

export type SecondStepState = ActionState & { setup?: { picture: { size: number; path: string }; key: string; codes: string[] } };

/** Step one of switching it on: a key for the authenticator app and ten codes to keep. Nothing changes until a code is entered. */
export async function startSecondStep(_state: SecondStepState, form: FormData): Promise<SecondStepState> {
  const user = await account(), state = await secondStepState(user.id);
  if (!state.offered) return { error: "The second step is for office, HOD and principal accounts." };
  if (state.on) return { error: "The second step is already on." };
  const wait = state.password ? await countTry(user.email) : 0;
  if (wait) return { error: slow(wait) };
  const answer = await call("/two-factor/enable", { password: text(form, "password") || undefined, method: "totp" }).catch(() => null);
  if (!answer?.ok) return { error: answer?.body.code === "INVALID_PASSWORD" ? "Your password is not right." : "This could not be started right now. Try again." };
  if (state.password) await clearTries(user.email);
  const uri = String(answer.body.totpURI);
  return { setup: { picture: scanPicture(uri), key: new URL(uri).searchParams.get("secret") ?? "", codes: (answer.body.backupCodes as string[]) ?? [] } };
}

/** Step two: a code from the app proves it works, and only then is the second step on. */
export async function confirmSecondStep(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await account(), state = await secondStepState(user.id);
  if (!state.offered) return { error: "The second step is for office, HOD and principal accounts." };
  if (state.on) return { error: "The second step is already on." };
  const wait = await countTry(`${user.email} second step`);
  if (wait) return { error: slow(wait) };
  if (!/^\d{6}$/.test(code(form))) return { error: "Enter the 6 numbers your app shows." };
  const answer = await call("/two-factor/verify-totp", { code: code(form) }).catch(() => null);
  if (!answer?.ok) return { error: "That code is not right. Use the newest one your app shows, and check that your phone's clock is set by itself." };
  await clearTries(`${user.email} second step`);
  revalidatePath("/settings");
  return { message: "The second step is on. You will be asked for a code the next time you sign in." };
}

/** Switching it off asks for a code (or a kept code) and, when there is one, the password: an open session alone is not enough. */
export async function stopSecondStep(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await account(), state = await secondStepState(user.id);
  if (!state.on) return { error: "The second step is already off." };
  const wait = await countTry(`${user.email} second step`);
  if (wait) return { error: slow(wait) };
  const typed = code(form), kept = typed.includes("-");
  const proof = await call(kept ? "/two-factor/verify-backup-code" : "/two-factor/verify-totp", { code: typed }).catch(() => null);
  if (!proof?.ok) return { error: "That code is not right." };
  const answer = await call("/two-factor/disable", { password: text(form, "password") || undefined }).catch(() => null);
  if (!answer?.ok) return { error: answer?.body.code === "INVALID_PASSWORD" ? "Your password is not right. The second step is still on." : "It could not be switched off right now. The second step is still on." };
  await clearTries(`${user.email} second step`);
  revalidatePath("/settings");
  return { message: "The second step is off." };
}

/** The page after the password, email code or Google: the app's code, or one of the kept codes. */
export async function finishSignIn(_state: ActionState, form: FormData): Promise<ActionState> {
  const typed = code(form), kept = typed.includes("-");
  if (!kept && !/^\d{6}$/.test(typed)) return { error: "Enter the 6 numbers your app shows, or one of the codes you kept, like ab12C-3dE4f." };
  const answer = await call(kept ? "/two-factor/verify-backup-code" : "/two-factor/verify-totp", { code: typed, trustDevice: form.get("trust") === "on" }).catch(() => null);
  if (!answer) return { error: "Sign-in is temporarily unavailable." };
  if (!answer.ok) return { error: answer.body.code === "INVALID_TWO_FACTOR_COOKIE" ? "This took too long. Go back and sign in again."
    : answer.status === 429 ? "Too many wrong codes. Wait 15 minutes, then sign in again."
    : answer.body.code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE" ? "Too many wrong codes. Go back and sign in again."
    : "That code is not right. Use the newest one your app shows." };
  redirect(safeNextPath(form.get("next")) ?? "/");
}

/** The office, for someone who lost both their phone and their codes. */
export async function officeSecondStepOff(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try { await switchOffFor(current, { account: form.get("account"), checked: form.get("checked") }); }
  catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Choose the person and tick that you checked who is asking." };
    console.error("Second step switch-off failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/admin/privacy");
  return { message: "Switched off. They were signed out everywhere and can switch it on again in Settings." };
}
