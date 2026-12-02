// Allowlist values are independently configured, password-free PostgreSQL URIs.
// A shared pooler hostname alone does not identify a Supabase project.
// "restore" (ID-010) is the server a restore drill creates its scratch database on: NEXUS_RESTORE_DATABASE_URL, approved
// by NEXUS_RESTORE_TARGET when it is not on this machine.
//
// Vercel + Neon integration (NEXUS_DB_FROM_NEON=true): the integration keeps the host in its own sensitive variables, which
// nobody can read back to type an allowlist. Then the runtime and worker URLs, and their targets, are built here from the
// integration's pooled host (NEON_PGHOST) and database (NEON_PGDATABASE) with the restricted roles nexus_app and
// nexus_worker and their passwords (NEXUS_APP_DB_PASSWORD, NEXUS_WORKER_DB_PASSWORD), always with sslmode=verify-full.
// Values that are already set are never replaced. Only a Neon host is accepted.
export function applyNeonIntegration(env:Record<string,string|undefined>) {
  if (env.NEXUS_DB_FROM_NEON!=="true") return env;
  const host=(env.NEON_PGHOST??"").trim(), database=(env.NEON_PGDATABASE??"").trim();
  if (!/^[a-z0-9-]+-pooler\.[a-z0-9.-]+\.neon\.tech$/.test(host) || !/^[A-Za-z0-9_-]+$/.test(database)) return env;
  for (const [role,password,urlKey,targetKey] of [["nexus_app",env.NEXUS_APP_DB_PASSWORD,"DATABASE_URL","NEXUS_RUNTIME_TARGET"],
    ["nexus_worker",env.NEXUS_WORKER_DB_PASSWORD,"WORKER_DATABASE_URL","NEXUS_WORKER_TARGET"]] as const) {
    if (env[urlKey] || !password || !/^[A-Za-z0-9]{32,128}$/.test(password)) continue;
    env[urlKey]=`postgresql://${role}:${password}@${host}/${database}?sslmode=verify-full`;
    env[targetKey]=`postgresql://${role}@${host}/${database}`;
  }
  return env;
}
applyNeonIntegration(process.env);

export function databaseConnection(purpose:"runtime"|"migration"|"worker"|"restore", env:Readonly<Record<string,string|undefined>>=process.env) {
  const connection=purpose==="runtime" ? env.DATABASE_URL : purpose==="worker" ? env.WORKER_DATABASE_URL :
    purpose==="restore" ? env.NEXUS_RESTORE_DATABASE_URL : env.MIGRATION_DATABASE_URL;
  const expected=purpose==="runtime" ? env.NEXUS_RUNTIME_TARGET : purpose==="worker" ? env.NEXUS_WORKER_TARGET :
    purpose==="restore" ? env.NEXUS_RESTORE_TARGET : env.NEXUS_MIGRATION_TARGET;
  const denied=()=>new Error("Database connection does not match the approved NEXUS "+purpose+" target.");
  if (!connection || !URL.canParse(connection)) throw denied();
  const url=new URL(connection);
  if (!["postgres:","postgresql:"].includes(url.protocol) || !url.username || !url.hostname ||
      !/^\/[A-Za-z0-9_-]+$/.test(url.pathname) || url.hash) throw denied();
  // pg accepts routing overrides in the query string. Never allow them, even on a loopback URI.
  if ([...url.searchParams.keys()].some(key=>key!=="sslmode") || url.searchParams.getAll("sslmode").length>1) throw denied();
  const local=["127.0.0.1","localhost","[::1]"].includes(url.hostname);
  if (!local || expected) {
    if (!expected || url.searchParams.get("sslmode")!=="verify-full" ||
        (purpose==="runtime" && !/^nexus_app(?:\.[a-z0-9]+)?$/.test(url.username)) ||
        (purpose==="worker" && !/^nexus_worker(?:\.[a-z0-9]+)?$/.test(url.username))) throw denied();
    url.password="";
    url.search="";
    if (url.href!==expected) throw denied();
  }
  // Neon (docs/DEPLOY_FREE.md): the web app connects through the pooled endpoint ("-pooler" in the first host label), so
  // many short serverless connections share a few server ones (required when serverless). Migrations hold a session advisory lock and backups hold
  // one snapshot for the whole dump, so they (and restore drills) must use the direct endpoint. The worker may use either.
  if (url.hostname.endsWith(".neon.tech")) {
    const pooled=/^[a-z0-9-]+-pooler\./.test(url.hostname);
    // A long-running server (the Render pilot) may hold direct connections; only a serverless runtime must use the pooler.
    const serverless=env.VERCEL==="1" || env.NEXUS_DB_SERVERLESS==="true";
    if ((purpose==="runtime" && serverless && !pooled) || ((purpose==="migration" || purpose==="restore") && pooled)) {
      throw new Error("Use Neon's pooled host (with -pooler) for the NEXUS app and the direct host for migrations, backups and restores.");
    }
  }
  return connection;
}
