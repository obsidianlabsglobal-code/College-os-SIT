import { cache } from "react";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { defaultLocale, formatLocales, type FormatLocale } from "./locale-format";
import type { Scope } from "./scope";
import { stale } from "./workflow-error";

// SL-010 / SL-011: a member's own display, locale, discovery and notification choices for one institution.
export const notificationKinds = ["assignment", "reminder", "result", "class", "correction", "case", "attendance", "request", "followup", "escalation", "sport", "partnership", "meeting", "attendance_shortage", "attendance_digest", "fee", "library_hold", "loan_due", "feedback"] as const;
/** Kinds NEXUS sends to phones (push_message.kind). */
export const phoneKinds = ["bus", "transport", "class", "reminder", "fee", "library_hold", "loan_due", "notice"] as const;
export type Preferences = { large_text: boolean; reduced_motion: boolean; discoverable: boolean; muted_kinds: string[]; locale: FormatLocale; muted_push_kinds: string[] };
const defaults: Preferences = { large_text: false, reduced_motion: false, discoverable: true, muted_kinds: [], locale: defaultLocale, muted_push_kinds: [] };

// `locale` is the format in use: the member's own choice, or else the college's (ID-011).
export async function preferences(scope: Scope): Promise<Preferences> {
  return (await localeChoice(scope)).preferences;
}

/** The member's preferences with where their format comes from: `own` is null while they follow the college's format. */
// cache(): scope() reads it first for the date format, then the menu and the page use the same answer. One query per page.
export const localeChoice = cache(async function localeChoice(scope: Scope) {
  const { rows: [row] } = await db.query<{ saved: Omit<Preferences, "locale"> & { locale: FormatLocale | null } | null; college: string | null }>(`SELECT
      (SELECT json_build_object('large_text',p.large_text,'reduced_motion',p.reduced_motion,'discoverable',p.discoverable,'muted_kinds',p.muted_kinds,'locale',p.locale,'muted_push_kinds',p.muted_push_kinds)
        FROM account_preference p WHERE p.institution_id=$1 AND p.account_id=$2) AS saved,
      (SELECT locale FROM institution_profile WHERE institution_id=$1) AS college`, [scope.institution, scope.account]);
  const saved = row.saved, college = formatLocales.find(l => l === row.college) ?? defaultLocale;
  return { preferences: { ...defaults, ...saved, locale: saved?.locale ?? college } as Preferences, own: saved?.locale ?? null, college };
});

const member = "EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)";

// Fields left out keep their saved value (notification mutes are managed on the Notifications page).
const input = z.object({ large_text: z.boolean(), reduced_motion: z.boolean(), discoverable: z.boolean(), locale: z.enum(formatLocales).optional(),
  muted_kinds: z.array(z.enum(notificationKinds)).max(notificationKinds.length).optional() });
export function savePreferences(scope: Scope, raw: unknown) {
  const value = input.parse(raw);
  return transaction(async client => {
    // Choosing the college's own format means "follow the college" (stored as null), so a later change by the office reaches
    // this member too. Leaving the locale out keeps whatever is saved.
    const college = (await client.query<{ locale: string }>("SELECT locale FROM institution_profile WHERE institution_id=$1", [scope.institution])).rows[0]?.locale ?? defaultLocale;
    const own = value.locale === undefined ? null : value.locale === college ? null : value.locale;
    const { rowCount } = await client.query(`INSERT INTO account_preference (institution_id,account_id,large_text,reduced_motion,discoverable,muted_kinds,locale)
      SELECT $1,$2,$4,$5,$6,coalesce($7::text[],'{}'),$8 WHERE ${member}
      ON CONFLICT (institution_id,account_id) DO UPDATE SET large_text=EXCLUDED.large_text,reduced_motion=EXCLUDED.reduced_motion,
        discoverable=EXCLUDED.discoverable,muted_kinds=coalesce($7::text[],account_preference.muted_kinds),
        locale=CASE WHEN $9 THEN $8 ELSE account_preference.locale END,updated_at=clock_timestamp()`,
    [scope.institution, scope.account, scope.role, value.large_text, value.reduced_motion, value.discoverable,
      value.muted_kinds ? [...new Set(value.muted_kinds)] : null, own, value.locale !== undefined]);
    if (!rowCount) throw stale();
    await audit(client, scope, scope.institution, "preferences.updated", undefined, scope.account);
  });
}

/** Kinds each role receives on a phone: riders get bus alerts (approaching, delays, cancellations, replacement buses) and
 * students a class that was cancelled, moved or put in another room, work due within a day, and fee due reminders (status only);
 * transport staff and route teachers get transport alerts (SOS, driver reports, overdue updates);
 * every role hears about a library book kept for them and a loan coming due (OP-003, OP-004). The office and the
 * principal get the safety page ('safety'), which is policy and cannot be muted, so it is not listed here. */
// Every role borrows and gets the college's notices. A notice switched off for the phone is still in the app, with its alert there.
const everyone = ["library_hold", "loan_due", "notice"] as const;
export const rolePhoneKinds: Record<Scope["role"], readonly string[]> = {
  student: ["bus", "class", "reminder", "fee", ...everyone], faculty: ["transport", ...everyone], transport: ["transport", ...everyone], admin: everyone, principal: everyone,
  hod: everyone, driver: everyone,
};

/** Reminders written by the nightly pass, which never wakes a phone (21:00 to 07:00, lib/push.ts reminderKinds). Where alerts also go out
 * after requests (lib/quick-alerts.ts) phones get them after 07:00. Where they do not, these reach people in the app only, and the
 * Notifications page says that instead of offering a phone switch that does nothing. The saved phone choice is kept either way.
 * 'library_hold' is not one of them: the library desk's own action sends that alert at once. */
export const inAppOnlyKinds: readonly string[] = ["fee", "loan_due"] satisfies (typeof phoneKinds)[number][];

const subscriptionInput = z.object({ in_app: z.array(z.enum(notificationKinds)).max(notificationKinds.length),
  phone: z.array(z.enum(phoneKinds)).max(phoneKinds.length) });
/** SL-011: which of this role's kinds stay on, per channel. Kinds of the member's other roles keep their saved choice. */
export function saveSubscriptions(scope: Scope, roleInApp: readonly string[], raw: unknown) {
  const value = subscriptionInput.parse(raw);
  const rolePhone = rolePhoneKinds[scope.role];
  if (value.in_app.some(k => !roleInApp.includes(k)) || value.phone.some(k => !rolePhone.includes(k))) throw new WorkflowError("This notification is not sent to your role.");
  const mutedInApp = roleInApp.filter(k => !value.in_app.includes(k as never)), mutedPhone = rolePhone.filter(k => !value.phone.includes(k as never));
  return transaction(async client => {
    const { rowCount } = await client.query(`INSERT INTO account_preference (institution_id,account_id,muted_kinds,muted_push_kinds)
      SELECT $1,$2,$5,$7 WHERE ${member}
      ON CONFLICT (institution_id,account_id) DO UPDATE SET
        muted_kinds=ARRAY(SELECT DISTINCT k FROM unnest(array_cat(ARRAY(SELECT unnest(account_preference.muted_kinds) EXCEPT SELECT unnest($4::text[])),$5::text[])) k ORDER BY k),
        muted_push_kinds=ARRAY(SELECT DISTINCT k FROM unnest(array_cat(ARRAY(SELECT unnest(account_preference.muted_push_kinds) EXCEPT SELECT unnest($6::text[])),$7::text[])) k ORDER BY k),
        updated_at=clock_timestamp()`,
    [scope.institution, scope.account, scope.role, [...roleInApp], mutedInApp, [...rolePhone], mutedPhone]);
    if (!rowCount) throw stale();
    await audit(client, scope, scope.institution, "preferences.notifications_updated", undefined, scope.account);
  });
}
