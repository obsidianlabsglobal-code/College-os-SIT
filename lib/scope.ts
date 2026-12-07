import { headers } from "next/headers";
import { redirect, notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { auth } from "./auth";
import { db } from "./db";
import { notSuspendedSql } from "./suspension-sql";
import { setViewerLocale } from "./locale-format";
import { signInPath } from "./sign-in-path";

export type Role = "student" | "faculty" | "hod" | "admin" | "principal" | "transport" | "driver";
export type Scope = { institution: string; account: string; role: Role };

// Pages, Chrome and scope() each ask for these; cache() runs them once per request (a no-op outside a page render).
export const account = cache(async function account() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect(signInPath());
  return session.user;
});

export const workspaces = cache(async function workspaces(accountId: string) {
  const { rows } = await db.query<{ id: string; name: string; role: Role; timezone: string }>(
    `SELECT DISTINCT i.id,i.name,i.timezone,m.role FROM membership m
     JOIN institution i ON i.id=m.institution_id
     WHERE account_id=$1 AND ended_at IS NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")} ORDER BY i.name,m.role`, [accountId],
  );
  return rows;
});

export async function scope(institution: unknown, role: unknown): Promise<Scope> {
  const user = await account();
  const id = z.uuid().safeParse(institution);
  if (!id.success) notFound();
  const workspace = (await workspaces(user.id)).find(row => row.id === id.data && row.role === role);
  if (!workspace) notFound();
  // SL-010 / ID-011: dates and numbers on this page follow the viewer's own saved format, or else the college's.
  setViewerLocale((await db.query<{ locale: string | null }>(`SELECT coalesce((SELECT locale FROM account_preference WHERE institution_id=$1 AND account_id=$2),
    (SELECT locale FROM institution_profile WHERE institution_id=$1)) AS locale`, [workspace.id, user.id])).rows[0]?.locale);
  return { institution: workspace.id, account: user.id, role: workspace.role };
}

export function workspaceQuery(scope: Scope) {
  return new URLSearchParams({ institution: scope.institution, role: scope.role }).toString();
}
