"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { setFirstPassword, tellPasswordChange } from "../../lib/account-password";
import { auth } from "../../lib/auth";
import { transaction } from "../../lib/db";
import { weakPassword } from "../../lib/password-rules";
import { safeNextPath } from "../../lib/safe-next";
import { account, scope } from "../../lib/scope";
import { scanPicture, secondStepState, switchOffFor } from "../../lib/second-step";
import { authPost, sendCode } from "../../lib/sign-in-code";
import { clearTries, countTry } from "../../lib/sign-in-lock";
import type { ActionState } from "./workflow";

// The person's own password and second step, and the step's page at sign-in. Every change asks for the password or a code again.
async function call(path: string, body: unknown) {
  const response = await authPost(path, body);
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

const twice = { again: "The two new passwords are not the same." };

/** Someone with a password changes it by giving the present one. */
export async function changePasswordAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await account();
  // Everything about the new password first: it says nothing about the present one, so it is not a try and never clears the count.
  if (text(form, "new") !== text(form, "again")) return { error: twice.again, fields: twice };
  const weak = weakPassword(text(form, "new"), [user.name, user.email]);
  if (weak) return { error: weak, fields: { new: weak } };
  if (text(form, "new") === text(form, "current")) return { error: "This is your present password. Choose a new one.", fields: { new: "This is your present password. Choose a new one." } };
  const wait = await countTry(user.email);
  if (wait) return { error: slow(wait) };
  try {
    const answer = await call("/change-password", { currentPassword: text(form, "current"), newPassword: text(form, "new"), revokeOtherSessions: true });
    if (!answer.ok) {
      if (answer.status === 429) return { error: "Too many tries. Wait a moment, then try again." };
      return { error: "Your present password is not right.", fields: { current: "Your present password is not right." } };
    }
  } catch { return { error: "The password could not be changed right now. Your old one still works." }; }
  await clearTries(user.email);
  // The password is changed whatever happens to the notice.
  await transaction(client => tellPasswordChange(client, user.id, "account.password_changed", "Your password was changed. If this was not you, sign in with an email code and tell the college office."))
    .catch(error => console.error("Password notice failed", { code: (error as { code?: string }).code ?? "unknown" }));
  revalidatePath("/settings");
  return { message: "Password changed. Every other device was signed out." };
}

/** A code to the person's own email, to prove it is them before a first password. No form field names the email. */
export async function sendPasswordCode(): Promise<ActionState> {
  const user = await account();
  if ((await secondStepState(user.id)).password) return { error: "Your account already has a password. Change it with your present one." };
  const refusal = await sendCode(user.email, { "x-nexus-code-for": "password" });
  return refusal ? { error: refusal } : { message: `Code sent to ${user.email}. It works once, for 10 minutes. Check Spam too.` };
}

/** Someone who signs in with an email code or Google sets a first password. */
export async function setPasswordAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await account(), session = await auth.api.getSession({ headers: await headers() });
  if (text(form, "new") !== text(form, "again")) return { error: twice.again, fields: twice };
  try {
    const refusal = await setFirstPassword({ id: user.id, email: user.email, name: user.name, session: session!.session.id }, { password: text(form, "new"), code: text(form, "code").replace(/[\s-]/g, "") });
    if (refusal?.stale) revalidatePath("/settings");  // the page then shows the box this needs
    if (refusal) { const error = refusal.wait ? slow(refusal.wait) : refusal.error; return { error, ...(refusal.box ? { fields: { [refusal.box]: error } } : {}) }; }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    console.error("Password could not be set", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "The password could not be set right now. You can still sign in with an email code." };
  }
  revalidatePath("/settings");
  return { message: "Password set. You can now sign in with it or with an email code. Every other device was signed out." };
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
