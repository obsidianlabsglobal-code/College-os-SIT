"use server";

import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { removeGuardianPushSubscriptions, removePushSubscriptions, saveGuardianPushSubscription, savePushSubscription } from "../../lib/push";
import { account, scope } from "../../lib/scope";

export async function subscribePush(context: { institution: string; role: string }, endpoint: string) {
  const current = await scope(context.institution, context.role);
  try {
    await savePushSubscription(current, { endpoint });
    return { ok: true as const };
  } catch (error) {
    if (error instanceof WorkflowError || error instanceof z.ZodError) return { ok: false as const, error: "Notifications could not be turned on here." };
    throw error;
  }
}

export async function unsubscribePush(context: { institution: string; role: string }) {
  await removePushSubscriptions(await scope(context.institution, context.role));
  return { ok: true as const };
}

/** A linked parent turns bus alerts on for this phone from their page for one child (lib/push.ts). */
export async function subscribeGuardianPush(link: string, endpoint: string) {
  const user = await account();
  try {
    await saveGuardianPushSubscription({ id: user.id, email: user.email }, link, { endpoint });
    return { ok: true as const };
  } catch (error) {
    if (error instanceof WorkflowError || error instanceof z.ZodError) return { ok: false as const, error: "Bus alerts could not be turned on here." };
    throw error;
  }
}

export async function unsubscribeGuardianPush(link: string) {
  const user = await account();
  try { await removeGuardianPushSubscriptions({ id: user.id, email: user.email }, link); } catch (error) { if (!(error instanceof z.ZodError)) throw error; }
  return { ok: true as const };
}
