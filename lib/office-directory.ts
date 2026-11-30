import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// SL-007: a directory of college offices with their requirements and service channels. The office (admin) publishes and
// withdraws entries; every current member of the institution reads the current ones.
export const officeChannels = ["counter", "phone", "email", "request"] as const;
export type OfficeEntry = { id: string; name: string; location: string; hours: string; requirements: string; channel: (typeof officeChannels)[number]; contact: string };

export async function officeDirectory(scope: Scope) {
  return (await db.query<OfficeEntry>(`SELECT o.id,o.name,o.location,o.hours,o.requirements,o.channel,o.contact FROM office_directory_entry o
    WHERE o.institution_id=$1 AND o.withdrawn_at IS NULL
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=o.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY o.name,o.id LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

const text = (max: number) => z.string().trim().min(1).max(max);
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("publish"), name: text(120), location: text(200), hours: text(120), requirements: text(1000),
    channel: z.enum(officeChannels), contact: text(200) }),
  z.object({ operation: z.literal("withdraw"), entry: z.uuid() }),
]);

export async function changeOfficeDirectory(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "admin") throw new WorkflowError("This action is unavailable.");
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw new WorkflowError("This action is unavailable.");
    let id: string;
    if (x.operation === "publish") {
      id = (await client.query<{ id: string }>(`INSERT INTO office_directory_entry (institution_id,name,location,hours,requirements,channel,contact,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [scope.institution, x.name, x.location, x.hours, x.requirements, x.channel, x.contact, scope.account])).rows[0].id;
    } else {
      const changed = await client.query(`UPDATE office_directory_entry SET withdrawn_by=$3,withdrawn_at=clock_timestamp()
        WHERE institution_id=$1 AND id=$2 AND withdrawn_at IS NULL`, [scope.institution, x.entry, scope.account]);
      if (!changed.rowCount) throw new WorkflowError("This office is unavailable or already withdrawn.");
      id = x.entry;
    }
    await audit(client, scope, id, `office_directory.${x.operation}`);
    return id;
  });
}
