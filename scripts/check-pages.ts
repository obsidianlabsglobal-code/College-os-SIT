// Names, labels, headings and structure of every role's pages, read as the server's HTML: no browser needed. On a local fictional database:
//   npm run build && npm start -- -p 3115, then: npx tsx scripts/check-pages.ts http://127.0.0.1:3115 [pages per role, 60] [role …]
// The same rules with real sizes and colours run in a browser: tests/a11y-pages.e2e.ts.
import "./environment";
import { demoEmail, demoPassword, fixtures as f } from "./fixtures";
import type { Role } from "../lib/scope";
import { pageFromHtml } from "../tests/support/html-nodes";
import { judgePage } from "../tests/support/page-check";
import { rolePages } from "../tests/support/role-pages";

const [base = "http://127.0.0.1:3115", want = "60", ...only] = process.argv.slice(2);
const people: [Role, string][] = [["student", "student"], ["faculty", "faculty"], ["hod", "hod"], ["admin", "admin"], ["principal", "principal"], ["transport", "replacement"], ["driver", "replacement"]];

async function main() {
  if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname)) throw new Error("This reads a local app only.");
  const all = new Map<string, Set<string>>();
  let pages = 0;
  for (const [role, person] of people.filter(([role]) => !only.length || only.includes(role))) {
    const signIn = await fetch(`${base}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: base, "x-forwarded-for": `198.18.7.${pages % 250 + 1}` }, body: JSON.stringify({ email: demoEmail(person), password: demoPassword }) });
    if (!signIn.ok) throw new Error(`Sign-in as ${person} failed: ${signIn.status}`);
    const cookie = signIn.headers.getSetCookie().map(c => c.split(";")[0]).join("; "), kept = new Map<string, string>();
    const list = await rolePages(async path => { const r = await fetch(base + path, { headers: { cookie } }), html = await r.text(); kept.set(path, html); return { status: r.headers.get("content-type")?.startsWith("text/html") && !r.headers.get("content-disposition")?.startsWith("attachment") ? r.status : 0, html, url: r.url }; }, f.institution, role, Number(want));
    pages += list.length;
    let faults = 0;
    for (const path of list) for (const x of judgePage(pageFromHtml(kept.get(path)!), { visual: false })) {
      const line = `${x.rule}  ${x.at}${x.detail ? `  (${x.detail})` : ""}`; faults++;
      all.set(line, (all.get(line) ?? new Set()).add(`${role} ${path.replace(/[?&](institution|role)=[^&]*/g, "")}`));
    }
    console.log(`${role.padEnd(10)} ${String(list.length).padStart(3)} pages, ${faults} faults`);
  }
  for (const [line, where] of [...all].sort()) console.log(`${line}\n    on ${where.size}: ${[...where].slice(0, 3).join(" | ")}`);
  if (!pages || all.size) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
