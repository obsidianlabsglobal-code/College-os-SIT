// Compiles every page the Dec 2 walkthrough uses on the running development server, one at a time, before the audience
// arrives. The dev server builds each page on first use (10-20 s); warming them serially means no page compiles during
// the demo, and next.config.ts keeps them compiled for the rest of the day. Signed-out requests are enough: a page is
// compiled before it redirects to sign-in. Usage: npx tsx scripts/warm-demo.ts [http://127.0.0.1:3000]
export {};
const base = new URL(process.argv[2] ?? process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3000");
if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw Error("Warm only a local demo server.");

const routes = [
  "/login", "/login/code", "/", "/transport", "/driver", "/timetable", "/aura", "/aura/ask", "/search",
  "/assignments/d0000000-0000-4000-8000-000000000021", "/sports", "/opportunities", "/careers", "/facilities",
  "/requests", "/letters", "/history", "/grading", "/outcomes", "/certificates", "/verify", "/decisions",
  "/indicators", "/notifications", "/settings", "/help",
];

let failed = 0;
for (const route of routes) {
  const started = Date.now();
  try {
    const response = await fetch(new URL(route, base), { redirect: "manual", signal: AbortSignal.timeout(180_000) });
    await response.arrayBuffer();
    const ok = response.status < 500;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${String(response.status).padEnd(3)} ${String(Date.now() - started).padStart(6)} ms  ${route}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ---  ${String(Date.now() - started).padStart(6)} ms  ${route}  ${String(error).slice(0, 120)}`);
  }
}
console.log(failed ? `${failed} page(s) failed. Run this again; if one still fails, restart the dev server.` : "All demo pages are compiled.");
process.exitCode = failed ? 1 : 0;
