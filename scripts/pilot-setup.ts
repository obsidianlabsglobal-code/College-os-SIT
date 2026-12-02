// One-time pilot class setup on a hosted database, run from scripts/vercel-db-setup.ts when NEXUS_PILOT_SETUP=1.
// It acts as the college's office account (NEXUS_BOOTSTRAP_ADMIN_EMAIL) through the app's own functions, so the same
// checks and audit records apply as when the office does it on the Academic setup page:
//   scheme NEXUS_PILOT_SCHEME, term NEXUS_PILOT_TERM, course NEXUS_PILOT_COURSE in the first switched-on department,
//   section NEXUS_PILOT_SECTION, the offering linking them, and the office account added as that class's teacher and
//   the section's mentor (through the teacher import, so it is recorded as one).
// It does nothing if the section already exists. Prints names and counts only.
import "./environment";
import { db } from "../lib/db";
import { changeInstitution } from "../lib/institution";
import { changeCatalog } from "../lib/academics";
import { applyTeacherImport, previewTeacherImport } from "../lib/roster-import";
import type { Scope } from "../lib/scope";

const env = (key: string, fallback: string) => (process.env[key] ?? "").trim() || fallback;

async function main() {
  const email = (process.env.NEXUS_BOOTSTRAP_ADMIN_EMAIL ?? "").trim().toLowerCase();
  const scheme = env("NEXUS_PILOT_SCHEME", "VTU 2022"), term = env("NEXUS_PILOT_TERM", "Odd Sem 2026-27");
  const course = env("NEXUS_PILOT_COURSE", "EEE Pilot Course"), section = env("NEXUS_PILOT_SECTION", "EEE 3A");
  const { rows: [office] } = await db.query<{ institution: string; account: string; name: string }>(
    `SELECT m.institution_id AS institution, u.id AS account, u.name FROM membership m JOIN "user" u ON u.id=m.account_id
     WHERE lower(u.email)=$1 AND m.role='admin' AND m.ended_at IS NULL ORDER BY m.institution_id LIMIT 1`, [email]);
  if (!office) throw new Error("[pilot-setup] office account not found");
  const scope: Scope = { institution: office.institution, account: office.account, role: "admin" };
  const one = async (sql: string, params: unknown[]) => (await db.query<{ id: string; name?: string }>(sql, params)).rows[0];

  const dept = await one("SELECT id,name FROM department WHERE institution_id=$1 AND active ORDER BY name LIMIT 1", [scope.institution]);
  if (!dept) throw new Error("[pilot-setup] no switched-on department");

  if (!await one("SELECT id FROM academic_scheme WHERE institution_id=$1 AND name=$2", [scope.institution, scheme]))
    await changeInstitution(scope, { operation: "scheme", name: scheme });
  const schemeId = (await one("SELECT id FROM academic_scheme WHERE institution_id=$1 AND name=$2", [scope.institution, scheme]))!.id;
  if (!await one("SELECT id FROM academic_term WHERE institution_id=$1 AND name=$2", [scope.institution, term]))
    await changeInstitution(scope, { operation: "term", name: term, scheme: schemeId });
  const termId = (await one("SELECT id FROM academic_term WHERE institution_id=$1 AND name=$2", [scope.institution, term]))!.id;
  if (!await one("SELECT id FROM course WHERE institution_id=$1 AND department_id=$2 AND name=$3", [scope.institution, dept.id, course]))
    await changeCatalog(scope, { operation: "course", name: course, department: dept.id });
  const courseId = (await one("SELECT id FROM course WHERE institution_id=$1 AND department_id=$2 AND name=$3", [scope.institution, dept.id, course]))!.id;
  if (!await one("SELECT id FROM section WHERE institution_id=$1 AND name=$2", [scope.institution, section]))
    await changeCatalog(scope, { operation: "section", name: section });
  const sectionId = (await one("SELECT id FROM section WHERE institution_id=$1 AND name=$2", [scope.institution, section]))!.id;
  if (!await one("SELECT id FROM offering WHERE institution_id=$1 AND course_id=$2 AND section_id=$3 AND term_id=$4", [scope.institution, courseId, sectionId, termId]))
    await changeCatalog(scope, { operation: "offering", course: courseId, section: sectionId, term: termId });
  console.log(`[pilot-setup] ready: scheme ${scheme}, term ${term}, course ${course} (${dept.name}), section ${section}, offering`);
  if (await one("SELECT account_id AS id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL", [scope.institution, scope.account])) {
    console.log("[pilot-setup] office account is already a teacher here; nothing more to do");
    return;
  }

  const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const csv = `name,email,phone,department,teaches,mentor_of\n${[office.name, email, "", dept.name!, `${course} / ${section}`, section].map(quote).join(",")}\n`;
  const preview = await previewTeacherImport(scope, csv, { system: "NEXUS pilot setup", authorizedBy: `${office.name}, NEXUS office` });
  const problems = preview.rows.flatMap(r => r.errors);
  if (problems.length) throw new Error(`[pilot-setup] teacher row refused: ${problems.join(" ")}`);
  const added = await applyTeacherImport(scope, preview.id);
  console.log(`[pilot-setup] office account added as teacher of ${course} / ${section} and mentor of ${section} (${added} row)`);
}

main().catch(error => { console.error((error as Error).message); process.exitCode = 1; }).finally(() => db.end());
