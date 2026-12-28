import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { resolveDriverPhone } from "./transport/driver-phone";

// ID-017: whether the member still gets the first sign-in walkthrough for this role, saved per member in the database.
const member = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL";

/** SQL for `walkthroughDue`: $1 institution, $2 account, $3 role. */
export const walkthroughDueSql = `(EXISTS (${member}) AND NOT EXISTS (SELECT 1 FROM guide_walkthrough
    WHERE institution_id=$1 AND account_id=$2 AND (role=$3 OR outcome='turned_off')))`;
/** True while the member has an active membership in this role and has not finished, skipped or turned off the walkthrough. */
export async function walkthroughDue(scope: Scope) {
  const { rows: [row] } = await db.query<{ due: boolean }>(`SELECT ${walkthroughDueSql} AS due`, [scope.institution, scope.account, scope.role]);
  return row.due;
}

const input = z.object({ outcome: z.enum(["finished", "skipped", "turned_off"]) });
export function saveWalkthrough(scope: Scope, raw: unknown) {
  const { outcome } = input.parse(raw);
  return transaction(async client => {
    if (!(await client.query(`${member} FOR SHARE`, [scope.institution, scope.account, scope.role])).rowCount) throw new WorkflowError("This action is unavailable.");
    await client.query(`INSERT INTO guide_walkthrough (institution_id,account_id,role,outcome) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id,account_id,role) DO UPDATE SET outcome=EXCLUDED.outcome,updated_at=clock_timestamp()`,
    [scope.institution, scope.account, scope.role, outcome]);
    await audit(client, scope, scope.institution, `guide.walkthrough_${outcome}`, undefined, scope.account);
  });
}

// ID-019: the "Start here" card on a staff member's Today, hidden for good per member, college and role (guide_first_steps).
/** True once the member hid the card in this role (kept even if that membership later ends). */
export async function firstStepsHidden(scope: Scope) {
  const { rows: [row] } = await db.query<{ hidden: boolean }>(`SELECT EXISTS (SELECT 1 FROM guide_first_steps
    WHERE institution_id=$1 AND account_id=$2 AND role=$3) AS hidden`, [scope.institution, scope.account, scope.role]);
  return row.hidden;
}

const hideInput = z.object({ hide: z.literal(true) });
export function hideFirstSteps(scope: Scope, raw: unknown) {
  hideInput.parse(raw);
  return transaction(async client => {
    const { rows: [membership] } = await client.query<{ id: string }>(`SELECT id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3
      AND ended_at IS NULL ORDER BY id LIMIT 1 FOR SHARE`, [scope.institution, scope.account, scope.role]);
    if (!membership) throw new WorkflowError("This action is unavailable.");
    const { rowCount } = await client.query(`INSERT INTO guide_first_steps (institution_id,account_id,role) VALUES ($1,$2,$3)
      ON CONFLICT DO NOTHING`, [scope.institution, scope.account, scope.role]);
    if (rowCount) await audit(client, scope, membership.id, "guide.first_steps_hidden", undefined, scope.account);
  });
}

// ID-017: the NEXUS Driver bus-phone tour. The phone has no NEXUS web session: the driver is the one who unlocked this
// bound phone (resolveDriverPhone checks the phone and session cookies and the active driver membership).
/** True while this driver has not finished, skipped or turned off the bus-phone tour, and has not turned tours off on the web. */
export async function driverPhoneTourDue(scope: Scope) {
  if (scope.role !== "driver") return false;
  const { rows: [row] } = await db.query<{ due: boolean }>(`SELECT EXISTS (${member}) AND NOT EXISTS (SELECT 1 FROM guide_phone_walkthrough
    WHERE institution_id=$1 AND account_id=$2) AND NOT EXISTS (SELECT 1 FROM guide_walkthrough
    WHERE institution_id=$1 AND account_id=$2 AND outcome='turned_off') AS due`, [scope.institution, scope.account, scope.role]);
  return row.due;
}

export function saveDriverPhoneWalkthrough(phone: unknown, session: unknown, raw: unknown) {
  const { outcome } = input.parse(raw);
  return transaction(async client => {
    const bound = await resolveDriverPhone(client, phone, session);
    if (!bound) throw new WorkflowError("This action is unavailable.");
    const scope: Scope = { institution: bound.institution_id, account: bound.session_driver, role: "driver" };
    if (!(await client.query(`${member} FOR SHARE`, [scope.institution, scope.account, scope.role])).rowCount) throw new WorkflowError("This action is unavailable.");
    await client.query(`INSERT INTO guide_phone_walkthrough (institution_id,account_id,outcome) VALUES ($1,$2,$3)
      ON CONFLICT (institution_id,account_id) DO UPDATE SET outcome=EXCLUDED.outcome,updated_at=clock_timestamp()`,
    [scope.institution, scope.account, outcome]);
    await audit(client, scope, scope.institution, `guide.phone_walkthrough_${outcome}`, undefined, scope.account);
  });
}
