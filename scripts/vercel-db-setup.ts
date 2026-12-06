// Runs inside a Vercel production build, before `next build`, for a Neon database added through the Vercel Neon
// integration (environment variables prefixed NEON_). It needs the owner login only here, at build time.
//   1. Creates the restricted roles nexus_app and nexus_worker (passwords from NEXUS_APP_DB_PASSWORD and
//      NEXUS_WORKER_DB_PASSWORD) if they are missing, sets their 5-second statement limit, and checks they have no extra powers.
//   2. Runs the migrations on the direct (non-pooler) host with the certificate checked.
//   3. If NEXUS_BOOTSTRAP_INSTITUTION is set and no institution exists yet, creates the college once (bootstrap-institution.ts)
//      with NEXUS_BOOTSTRAP_NO_PASSWORD=1, so no password is ever printed: the office signs in by email code.
// It prints host names and step results only: never a password or a connection string.
// Skips itself (exit 0) outside a Vercel production build or when the Neon owner URL is missing.
import { spawnSync } from "node:child_process";
import { Client } from "pg";

const owner = process.env.NEON_DATABASE_URL_UNPOOLED;
if (process.env.VERCEL_ENV !== "production" || !owner) {
  console.log("[db-setup] skipped (not a production build with a Neon owner URL)");
  process.exit(0);
}

const roleName = /^nexus_(app|worker)$/;
const passwordOk = (value: string | undefined) => !!value && /^[A-Za-z0-9]{32,128}$/.test(value);

async function main() {
  const url = new URL(owner!);
  url.search = "?sslmode=verify-full";
  const direct = url.hostname.replace(/-pooler\./, ".");
  url.hostname = direct;
  const pooled = direct.replace(/^([a-z0-9-]+?)\./, "$1-pooler.");
  console.log(`[db-setup] owner role ${url.username}; direct host ${direct}; pooled host ${pooled}; database ${url.pathname.slice(1)}`);

  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    for (const [role, secret] of [["nexus_app", process.env.NEXUS_APP_DB_PASSWORD], ["nexus_worker", process.env.NEXUS_WORKER_DB_PASSWORD]] as const) {
      if (!roleName.test(role) || !passwordOk(secret)) throw new Error(`[db-setup] password for ${role} missing or not 32+ letters and digits`);
      const { rows: [exists] } = await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]);
      // Identifiers come from the fixed list above; the password is letters and digits only, checked above.
      await client.query(`${exists ? "ALTER" : "CREATE"} ROLE ${role} LOGIN PASSWORD '${secret}'`);
      await client.query(`ALTER ROLE ${role} SET statement_timeout = '5s'`);
      console.log(`[db-setup] role ${role} ${exists ? "updated" : "created"}`);
    }
    const { rows } = await client.query(`SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls,
      COALESCE((SELECT pg_has_role(r.rolname, 'neon_superuser', 'member') FROM pg_roles s WHERE s.rolname='neon_superuser'), false) AS neon_superuser
      FROM pg_roles r WHERE rolname IN ('nexus_app','nexus_worker')`);
    for (const r of rows) {
      if (r.rolsuper || r.rolcreaterole || r.rolcreatedb || r.rolbypassrls || r.neon_superuser) throw new Error(`[db-setup] ${r.rolname} has extra powers`);
    }
    console.log("[db-setup] restricted roles checked: no extra powers");
  } finally {
    await client.end();
  }

  const target = new URL(url.href);
  target.password = "";
  target.search = "";
  const env = { ...process.env, MIGRATION_DATABASE_URL: url.href, NEXUS_MIGRATION_TARGET: target.href };
  const run = (args: string[], extra: Record<string, string> = {}) => {
    const result = spawnSync("npx", ["tsx", ...args], { stdio: "inherit", env: { ...env, ...extra } });
    if (result.status !== 0) throw new Error(`[db-setup] ${args[0]} failed`);
  };
  run(["scripts/migrate.ts"]);
  console.log("[db-setup] migrations applied");

  if (process.env.NEXUS_BOOTSTRAP_INSTITUTION) {
    const check = new Client({ connectionString: url.href });
    await check.connect();
    const { rows: [{ n }] } = await check.query<{ n: number }>("SELECT count(*)::int AS n FROM institution").finally(() => check.end());
    if (n === 0) {
      // bootstrap-institution.ts uses the runtime pool for the auth library, so it needs DATABASE_URL (nexus_app, pooled).
      run(["scripts/bootstrap-institution.ts", "--apply"], { NEXUS_BOOTSTRAP_NO_PASSWORD: "1" });
      console.log("[db-setup] college created");
    } else console.log(`[db-setup] college already set up (${n} institution${n === 1 ? "" : "s"}); bootstrap skipped`);
  }
  // One-time class rename for the pilot (NEXUS_PILOT_SECTION_RENAME="EEE 3A:EEE A"), run as the owner because the app role
  // cannot rename sections. Skipped once the new name exists, so it runs once; rosters, requests and mentors keep the section.
  const rename = /^([^:]{1,40}):([^:]{1,40})$/.exec((process.env.NEXUS_PILOT_SECTION_RENAME ?? "").trim());
  if (rename) {
    const owner = new Client({ connectionString: url.href });
    await owner.connect();
    const { rowCount } = await owner.query(`UPDATE section SET name=$2 WHERE name=$1
      AND NOT EXISTS (SELECT 1 FROM section s2 WHERE s2.institution_id=section.institution_id AND s2.name=$2)`, [rename[1].trim(), rename[2].trim()])
      .finally(() => owner.end());
    console.log(`[db-setup] class rename ${rename[1].trim()} -> ${rename[2].trim()}: ${rowCount ? "done" : "nothing to rename"}`);
  }
  // Same for the pilot course (NEXUS_PILOT_COURSE_RENAME="EEE Pilot Course:EEE class (all subjects)"), so no placeholder name shows.
  const course = /^([^:]{1,80}):([^:]{1,80})$/.exec((process.env.NEXUS_PILOT_COURSE_RENAME ?? "").trim());
  if (course) {
    const owner = new Client({ connectionString: url.href });
    await owner.connect();
    const { rowCount } = await owner.query(`UPDATE course SET name=$2 WHERE name=$1
      AND NOT EXISTS (SELECT 1 FROM course c2 WHERE c2.institution_id=course.institution_id AND c2.department_id=course.department_id AND c2.name=$2)`,
    [course[1].trim(), course[2].trim()]).finally(() => owner.end());
    console.log(`[db-setup] course rename ${course[1].trim()} -> ${course[2].trim()}: ${rowCount ? "done" : "nothing to rename"}`);
  }
  if (process.env.NEXUS_PILOT_SETUP === "1") {
    run(["scripts/pilot-setup.ts"]);
    console.log("[db-setup] pilot class setup checked");
  }
}

main().catch(error => { console.error((error as Error).message); process.exit(1); });
