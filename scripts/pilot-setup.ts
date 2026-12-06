// One-time pilot class setup on a hosted database, run from scripts/vercel-db-setup.ts when NEXUS_PILOT_SETUP=1.
// It acts as the college's office account (NEXUS_BOOTSTRAP_ADMIN_EMAIL) through the app's own functions, so the same
// checks and audit records apply as when the office does it on the Academic setup page:
//   scheme NEXUS_PILOT_SCHEME, term NEXUS_PILOT_TERM, course NEXUS_PILOT_COURSE in the first switched-on department,
//   section NEXUS_PILOT_SECTION, the offering linking them, and the office account added as that class's teacher and
//   the section's mentor, plus NEXUS_PILOT_TEACHERS as teachers of that class (through the teacher import, so each is
//   checked first and recorded as an import).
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
  // More classes students can join (NEXUS_PILOT_EXTRA_SECTIONS, "EEE 5A; EEE 7A"): each gets the pilot course for the term,
  // so it appears in the join list. Their students are approved by the class's teachers (who join by the faculty link),
  // the department's HOD or the office. Existing sections are left as they are.
  for (const extra of (process.env.NEXUS_PILOT_EXTRA_SECTIONS ?? "").split(";").map(v => v.trim()).filter(Boolean)) {
    if (!/^[A-Za-z0-9 ._-]{1,40}$/.test(extra)) throw new Error("[pilot-setup] NEXUS_PILOT_EXTRA_SECTIONS: use names like EEE 5A, separated by ;");
    if (!await one("SELECT id FROM section WHERE institution_id=$1 AND name=$2", [scope.institution, extra]))
      await changeCatalog(scope, { operation: "section", name: extra });
    const extraId = (await one("SELECT id FROM section WHERE institution_id=$1 AND name=$2", [scope.institution, extra]))!.id;
    if (!await one("SELECT id FROM offering WHERE institution_id=$1 AND course_id=$2 AND section_id=$3 AND term_id=$4", [scope.institution, courseId, extraId, termId])) {
      await changeCatalog(scope, { operation: "offering", course: courseId, section: extraId, term: termId });
      console.log(`[pilot-setup] class ${extra} added (${course}, ${term})`);
    }
  }
  // Teachers of the pilot class: the office account (also the section's mentor) and NEXUS_PILOT_TEACHERS, written as
  // "Name <email>; Name <email>". Anyone already a current teacher here is left as they are.
  const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const wanted = [{ name: office.name, email, mentor: true }, ...(process.env.NEXUS_PILOT_TEACHERS ?? "").split(";").map(p => p.trim()).filter(Boolean).map(p => {
    const m = /^(.{2,120}?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(p);
    if (!m) throw new Error("[pilot-setup] NEXUS_PILOT_TEACHERS must be written as Name <email>; Name <email>");
    return { name: m[1].trim(), email: m[2].toLowerCase(), mentor: false };
  })];
  const rows: string[] = [];
  for (const t of wanted) {
    const current = await one(`SELECT m.account_id AS id FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND lower(u.email)=$2 AND m.role='faculty' AND m.ended_at IS NULL`, [scope.institution, t.email]);
    if (current) { console.log(`[pilot-setup] ${t.name} is already a teacher here`); continue; }
    rows.push([t.name, t.email, "", dept.name!, `${course} / ${section}`, t.mentor ? section : ""].map(quote).join(","));
  }
  if (!rows.length) return;
  const csv = `name,email,phone,department,teaches,mentor_of\n${rows.join("\n")}\n`;
  const preview = await previewTeacherImport(scope, csv, { system: "NEXUS pilot setup", authorizedBy: `${office.name}, NEXUS office` });
  const problems = preview.rows.flatMap(r => r.errors);
  if (problems.length) throw new Error(`[pilot-setup] teacher rows refused: ${problems.join(" ")}`);
  console.log(`[pilot-setup] teacher import checked: ${preview.rows.length} row(s), no problems`);
  const added = await applyTeacherImport(scope, preview.id);
  console.log(`[pilot-setup] ${added} teacher(s) added to ${course} / ${section}: ${preview.rows.map(r => r.name).join(", ")}`);
}

main().catch(error => { console.error((error as Error).message); process.exitCode = 1; }).finally(() => db.end());
