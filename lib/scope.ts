import { redirect, notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { auth } from "./auth";
import { db } from "./db";
import { notSuspendedSql } from "./suspension-sql";
import { setViewerLocale } from "./locale-format";
import { localeChoice } from "./preferences";
import { sessionHeaders } from "./session-headers";
import { signInPath } from "./sign-in-path";

export type Role = "student" | "faculty" | "hod" | "admin" | "principal" | "transport" | "driver";
export type Scope = { institution: string; account: string; role: Role };

// Pages, Chrome and scope() each ask for these; cache() runs them once per request (a no-op outside a page render).
export const account = cache(async function account() {
  const session = await auth.api.getSession({ headers: await sessionHeaders() });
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

// One object for one workspace of one person in one page view, so everything that is read once per scope is.
const asked = cache((institution: string, account: string, role: Role): Scope => ({ institution, account, role }));

/** For a page that already knows which workspace it will most likely open (from the address or the cookie): asks early for what `scope` needs, in the
 * same request as the workspaces. It decides nothing and shows nothing. */
export async function expectScope(institution: unknown, role: unknown) {
  const id = z.uuid().safeParse(institution);
  if (id.success) await localeChoice(asked(id.data, (await account()).id, role as Role)).catch(() => undefined);
}

export async function scope(institution: unknown, role: unknown): Promise<Scope> {
  const user = await account();
  const id = z.uuid().safeParse(institution);
  if (!id.success) notFound();
  // SL-010 / ID-011: dates and numbers on this page follow the viewer's own saved format, or else the college's. It is read together with
  // the workspaces, one request; nothing of it is used, and nothing else is read, before the membership is found.
  const current = asked(id.data, user.id, role as Role);
  const [mine, choice] = await Promise.all([workspaces(user.id), localeChoice(current)]);
  if (!mine.some(row => row.id === id.data && row.role === role)) notFound();
  setViewerLocale(choice.preferences.locale);
  return current;
}

export function workspaceQuery(scope: Scope) {
  return new URLSearchParams({ institution: scope.institution, role: scope.role }).toString();
}
