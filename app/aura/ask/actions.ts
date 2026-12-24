"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { recordAsk } from "../../../lib/aura/ask";
import { scope, workspaceQuery, workspaces } from "../../../lib/scope";

/** Stores one asked question and opens its answer. Only sending the form stores anything; opening or refreshing an address never does. */
export async function askQuestion(form: FormData) {
  const actor = await scope(form.get("institution"), form.get("role"));
  const query = workspaceQuery(actor);
  const input = z.object({ q: z.string().trim().min(2).max(200), id: z.uuid() }).safeParse({ q: form.get("q"), id: form.get("id") });
  if (!input.success) redirect(`/aura/ask?${query}`);
  const zone = (await workspaces(actor.account)).find(w => w.id === actor.institution && w.role === actor.role)?.timezone;
  const run = await recordAsk(actor, input.data.q, zone, input.data.id);
  redirect(`/aura/ask?${query}&run=${run.id}`);
}
