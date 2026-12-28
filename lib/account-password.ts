import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { auth } from "./auth";
import { db, transaction } from "./db";
import { weakPassword } from "./password-rules";
import { countTry, clearTries } from "./sign-in-lock";
import { WorkflowError } from "./workflow-error";

// A password for someone who signs in with an email code or Google. They prove again that it is them: they signed in a few minutes
// ago, or they type a new code from their own inbox. The sign-in library's rule stays: a password typed before the email was
// confirmed is removed at the first email-code sign-in, so nobody can plant one on another person's email.
export const FRESH_MINUTES = 10;
export type Me = { id: string; email: string; name: string; session: string };
export type PasswordRefusal = { error: string; box?: "new" | "again" | "code"; stale?: boolean; wait?: number };

/** True for a few minutes after a real sign-in. Using the app does not renew it. */
export async function signedInJustNow(account: string, session: string) {
  return !!(await db.query(`SELECT 1 FROM session s JOIN "user" u ON u.id=s."userId" WHERE s.id=$1 AND s."userId"=$2 AND u."emailVerified"
    AND s."createdAt" > clock_timestamp()-make_interval(mins => $3)`, [session, account, FRESH_MINUTES])).rowCount;
}

/** The person's own notice in every college they belong to, with the event the audit trail keeps. Neither holds the password or the email. */
export async function tellPasswordChange(client: PoolClient, account: string, action: "account.password_set" | "account.password_changed", title: string) {
  await client.query(`WITH mine AS (SELECT DISTINCT institution_id FROM membership WHERE account_id=$1 AND ended_at IS NULL),
      event AS (INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id) SELECT institution_id,$1,institution_id,$2,$1 FROM mine RETURNING institution_id,id)
    INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) SELECT institution_id,$1,id,'account',institution_id,$3 FROM event`, [account, action, title]);
}

export async function setFirstPassword(me: Me, typed: { password: string; code: string }): Promise<PasswordRefusal | null> {
  const weak = weakPassword(typed.password, [me.name, me.email]);
  if (weak) return { error: weak, box: "new" };
  if (!await signedInJustNow(me.id, me.session)) {
    if (!typed.code) return { error: `You signed in more than ${FRESH_MINUTES} minutes ago. Get a code by email first.`, stale: true };
    if (!/^\d{6}$/.test(typed.code)) return { error: "Enter the 6 numbers from the email.", box: "code" };
    const lock = `${me.email} password code`, wait = await countTry(lock);
    if (wait) return { error: "", box: "code", wait };
    const right = await auth.api.checkVerificationOTP({ body: { email: me.email, type: "sign-in", otp: typed.code } }).then(answer => answer.success, () => false);
    // The code is used up here, so it opens nothing else.
    if (!right || !(await db.query("DELETE FROM verification WHERE identifier=$1", [`sign-in-otp-${me.email.toLowerCase()}`])).rowCount)
      return { error: "That code is not right or has expired. Use the one in your newest email, or get a new one.", box: "code" };
    await clearTries(lock);
  }
  const hash = await (await auth.$context).password.hash(typed.password);
  return transaction(async client => {
    // One at a time for one person, so two forms sent together cannot set two passwords.
    const { rows: [user] } = await client.query<{ confirmed: boolean }>(`SELECT "emailVerified" AS confirmed FROM "user" WHERE id=$1 FOR UPDATE`, [me.id]);
    if (!user?.confirmed) throw new WorkflowError("Your email is not confirmed yet. Sign out, then sign in with an email code first.");
    const { rows: [login] } = await client.query<{ id: string; set: boolean }>(`SELECT id,password IS NOT NULL AS set FROM account WHERE "userId"=$1 AND "providerId"='credential' ORDER BY password NULLS LAST LIMIT 1`, [me.id]);
    if (login?.set) return { error: "Your account already has a password. Change it here with your present one.", stale: true };
    if (login) await client.query(`UPDATE account SET password=$2,"updatedAt"=clock_timestamp() WHERE id=$1`, [login.id, hash]);
    else await client.query(`INSERT INTO account (id,"accountId","providerId","userId",password,"createdAt","updatedAt") VALUES ($1,$2,'credential',$2,$3,clock_timestamp(),clock_timestamp())`, [randomUUID(), me.id, hash]);
    await client.query('DELETE FROM session WHERE "userId"=$1 AND id<>$2', [me.id, me.session]);
    await tellPasswordChange(client, me.id, "account.password_set", "A password was set for your account. If this was not you, change it in Settings and tell the college office.");
    return null;
  });
}
