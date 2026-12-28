import { cache } from "react";
import { unreadNoticesSql } from "./connected";
import { consentNeededSql, NOTICE } from "./consent";
import { db } from "./db";
import { walkthroughDueSql } from "./guide";
import { brandingSql, type Branding } from "./institution-profile";
import type { Scope } from "./scope";

export type ShellFacts = { consent: boolean; branding: Branding | null; unread: number; tour: boolean };
/** What the frame around every page needs, read in one round trip: whether the privacy notice must be accepted first, the college's name and
 * logo, unread notices, and whether the first tour is still due. Each part is the SQL of the function that owns it. cache(): the menu and
 * the page share one answer. */
export const shellFacts = cache(async function shellFacts(scope: Scope): Promise<ShellFacts> {
  return (await db.query<ShellFacts>(`SELECT coalesce(${consentNeededSql("$4")},false) AS consent,(SELECT row_to_json(b) FROM (${brandingSql}) b) AS branding,
    ${unreadNoticesSql} AS unread,${walkthroughDueSql} AS tour`, [scope.institution, scope.account, scope.role, NOTICE.version])).rows[0];
});
