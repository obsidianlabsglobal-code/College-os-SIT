import "./environment";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { databaseConnection } from "../lib/database-target";
import { storageBudget, storageLimitBytes, storageReport } from "../lib/storage-budget";

// ID-010 (free hosting): database size against the free plan's storage limit, with the biggest tables. Warns at 80%.
// Reads MIGRATION_DATABASE_URL, checked like scripts/migrate.ts. Reads catalog sizes only, never rows.
//   npx tsx scripts/storage-budget.ts [--limit-mb 512] [--top 10] [--json] [--strict]
// --strict exits with 2 at the warning level or above (for a scheduled check that should fail loudly).
async function main() {
  const { values } = parseArgs({ options: { "limit-mb": { type: "string" }, top: { type: "string", default: "10" }, json: { type: "boolean", default: false }, strict: { type: "boolean", default: false } } });
  const limitBytes = storageLimitBytes(process.env, values["limit-mb"]);
  const client = new Client({ connectionString: databaseConnection("migration"), application_name: "nexus-storage-budget", connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const budget = await storageBudget(client, { limitBytes, top: Number(values.top) || 10 });
    if (values.json) console.log(JSON.stringify(budget));
    else for (const line of storageReport(budget)) console.log(line);
    if (budget.level !== "ok" && process.env.GITHUB_ACTIONS === "true") {
      console.log(`::warning title=Database storage::${budget.usedPercent}% of the free storage limit is used.`);
    }
    if (values.strict && budget.level !== "ok") process.exitCode = 2;
  } finally {
    await client.end();
  }
}

main().catch(error => {
  // Never print the connection string: only the message, which for a refused target names no secret.
  console.error(error instanceof Error && /approved NEXUS|Neon|storage limit/.test(error.message) ? error.message : "Storage check failed.");
  process.exitCode = 1;
});
