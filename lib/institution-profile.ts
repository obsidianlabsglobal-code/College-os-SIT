import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// ID-011: the office keeps the college's short name, current academic year and campuses. Every member can read them.
const unavailable = () => new WorkflowError("This action is unavailable.");
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("profile"), shortName: z.string().trim().max(24).optional(),
    academicYear: z.string().trim().regex(/^20\d{2}-\d{2}$/, "Write the academic year like 2026-27.").optional() }),
  z.object({ operation: z.literal("campus-add"), name: z.string().trim().min(1).max(80), address: z.string().trim().max(200).optional() }),
  z.object({ operation: z.literal("campus-retire"), campus: z.uuid() }),
]);

export async function changeInstitution(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  if (x.operation === "profile" && x.academicYear) {
    const [from, to] = x.academicYear.split("-").map(Number);
    if ((from + 1) % 100 !== to) throw new WorkflowError("The second year must follow the first, like 2026-27.");
  }
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    let id: string = scope.institution;
    if (x.operation === "profile") {
      await client.query(`INSERT INTO institution_profile (institution_id,short_name,academic_year,updated_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id) DO UPDATE SET short_name=EXCLUDED.short_name,academic_year=EXCLUDED.academic_year,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
        [scope.institution, x.shortName || null, x.academicYear || null, scope.account]);
    } else if (x.operation === "campus-add") {
      try {
        id = (await client.query<{ id: string }>("INSERT INTO campus (institution_id,name,address) VALUES ($1,$2,$3) RETURNING id",
          [scope.institution, x.name, x.address || null])).rows[0].id;
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError("A campus with this name already exists.");
        throw error;
      }
    } else {
      const { rowCount: n } = await client.query("UPDATE campus SET retired_at=clock_timestamp() WHERE institution_id=$1 AND id=$2 AND retired_at IS NULL",
        [scope.institution, x.campus]);
      if (!n) throw unavailable();
      id = x.campus;
    }
    await audit(client, scope, id, `institution.${x.operation}`);
    return id;
  });
}

export async function institutionProfile(scope: Scope) {
  const { rows: [profile] } = await db.query<{ name: string; timezone: string; short_name: string | null; academic_year: string | null }>(`
    SELECT i.name,i.timezone,p.short_name,p.academic_year FROM institution i LEFT JOIN institution_profile p ON p.institution_id=i.id
    WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=i.id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`,
    [scope.institution, scope.account, scope.role]);
  if (!profile) return null;
  const { rows: campuses } = await db.query<{ id: string; name: string; address: string | null }>(
    "SELECT id,name,address FROM campus WHERE institution_id=$1 AND retired_at IS NULL ORDER BY name", [scope.institution]);
  return { ...profile, campuses };
}
