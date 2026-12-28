import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import qrcodegen from "./transport/vendor/qrcodegen";

// The optional second step at sign-in: who may use it, who has it on, and the way back for someone who lost their phone and their
// codes. The secret and the codes stay with the sign-in library (lib/second-step-plugin.ts); nothing here reads them.
export const secondStepRoles: readonly string[] = ["admin", "hod", "principal"];
const unavailable = () => new WorkflowError("This action is unavailable.");

export async function secondStepState(account: string) {
  const { rows: [row] } = await db.query<{ on: boolean; staff: boolean; password: boolean }>(`SELECT coalesce(u."twoFactorEnabled",false) AS on,
      EXISTS (SELECT 1 FROM membership m WHERE m.account_id=u.id AND m.role=ANY($2::text[]) AND m.ended_at IS NULL) AS staff,
      EXISTS (SELECT 1 FROM account a WHERE a."userId"=u.id AND a."providerId"='credential' AND a.password IS NOT NULL) AS password
    FROM "user" u WHERE u.id=$1`, [account, secondStepRoles]);
  return { on: !!row?.on, offered: !!row && (row.staff || row.on), password: !!row?.password };
}

/** The picture an authenticator app scans, as one SVG path. Drawn here, so the key never goes to another service. */
export function scanPicture(uri: string) {
  const qr = qrcodegen.QrCode.encodeText(uri, qrcodegen.QrCode.Ecc.MEDIUM);
  let path = "";
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.getModule(x, y)) path += `M${x} ${y}h1v1h-1z`;
  return { size: qr.size, path };
}

export type StaffSignIn = { account: string; name: string; roles: string; on: boolean; can_switch_off: boolean };
/** The office sees which office, HOD and principal accounts have the second step on. */
export async function staffSecondSteps(scope: Scope): Promise<StaffSignIn[]> {
  if (scope.role !== "admin") return [];
  return (await db.query<StaffSignIn>(`SELECT u.id AS account,coalesce(nullif(btrim(u.name),''),u.email) AS name,string_agg(DISTINCT m.role,',' ORDER BY m.role) AS roles,
      coalesce(u."twoFactorEnabled",false) AS on,
      coalesce(u."twoFactorEnabled",false) AND u.id<>$2 AND NOT ${elsewhere} AS can_switch_off
    FROM membership m JOIN "user" u ON u.id=m.account_id WHERE m.institution_id=$1 AND m.ended_at IS NULL AND m.role=ANY($3::text[])
      AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role='admin' AND a.ended_at IS NULL)
    GROUP BY u.id ORDER BY 2,1`, [scope.institution, scope.account, secondStepRoles])).rows;
}
/** The account is used at another college too, so one college's office may not weaken it. */
const elsewhere = `EXISTS (SELECT 1 FROM membership o WHERE o.account_id=u.id AND o.institution_id<>$1 AND o.ended_at IS NULL)`;

const offInput = z.object({ account: z.string().min(1).max(100), checked: z.literal("on", "Check who is asking first, in person or on a phone number you already have.") });
/** For someone who lost both their phone and their codes: another office member switches the step off, and every session of that account ends. */
export async function switchOffFor(scope: Scope, raw: unknown) {
  if (scope.role !== "admin") throw unavailable();
  const x = offInput.parse(raw);
  if (x.account === scope.account) throw new WorkflowError("Switch off your own second step in Settings.");
  return transaction(async client => {
    const { rowCount: office } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
    if (!office) throw unavailable();
    const { rows: [person] } = await client.query<{ on: boolean }>(`SELECT coalesce(u."twoFactorEnabled",false) AS on FROM "user" u WHERE u.id=$2 AND NOT ${elsewhere}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=u.id AND m.role=ANY($3::text[]) AND m.ended_at IS NULL) FOR UPDATE`, [scope.institution, x.account, secondStepRoles]);
    if (!person) throw new WorkflowError("Only this college's own office, HOD and principal accounts can be changed here.");
    if (!person.on) throw new WorkflowError("The second step is already off for this person.");
    await client.query('UPDATE "user" SET "twoFactorEnabled"=false,"updatedAt"=now() WHERE id=$1', [x.account]);
    await client.query('DELETE FROM "twoFactor" WHERE "userId"=$1', [x.account]);
    await client.query("DELETE FROM verification WHERE value=$1 AND identifier LIKE 'trust-device-%'", [x.account]);
    await client.query('DELETE FROM session WHERE "userId"=$1', [x.account]);
    await audit(client, scope, scope.institution, "account.second_step_off_by_office", undefined, x.account);
  });
}
