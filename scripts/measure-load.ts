// What happens when many students open the same page at the same moment, on a local fictional database and a production build.
//   1. a database with many accounts that share the fixture password, and `npm run build`
//   2. `npm start -- -p 3115`, then: npx tsx scripts/measure-load.ts http://127.0.0.1:3115 "<institution id>" "<email with # for a number>" 50,100,300 [path]
// Every person signs in first, one after another; then all open the page together. It checks that each answer is a whole page for that very person.
import "./environment";
import { Agent, request } from "node:http";
import { demoPassword } from "./fixtures";

const [base = "http://127.0.0.1:3115", institution, pattern = "", counts = "50", path = "/"] = process.argv.slice(2);
type Answer = { status: number; body: string; ms: number; cookies: string[] };
// Everybody has their own connection: one kept from the last round may be closed by the server just as it is used again.
const agent = new Agent({ keepAlive: false, maxSockets: 1_000 });

function ask(url: string, options: { cookie?: string; body?: string; from?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const at = performance.now(), sent = request(base + url, { agent, method: options.body ? "POST" : "GET", headers: { ...options.cookie ? { cookie: options.cookie } : {},
      ...options.from ? { "x-forwarded-for": options.from } : {}, ...options.body ? { "content-type": "application/json", origin: base, "content-length": Buffer.byteLength(options.body) } : {} } }, answer => {
      const parts: Buffer[] = [];
      answer.on("data", part => parts.push(part));
      answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body: Buffer.concat(parts).toString(), ms: performance.now() - at, cookies: answer.headers["set-cookie"] ?? [] }));
    });
    sent.on("error", reject);
    sent.end(options.body);
  });
}

async function main() {
  if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname) || !institution || !pattern.includes("#")) throw new Error("Give a local address, an institution id and an email with # in it.");
  const sizes = counts.split(",").map(Number), cookies: string[] = [];
  for (let n = 0; n < Math.max(...sizes); n++) {
    // The sign-in limit counts by address, as a real college would have more than one.
    const signedIn = await ask("/api/auth/sign-in/email", { body: JSON.stringify({ email: pattern.replace("#", String(n)), password: demoPassword }), from: `10.1.${Math.floor(n / 40)}.9` });
    if (signedIn.status !== 200) throw new Error(`Sign-in ${n} failed: ${signedIn.status}`);
    cookies.push(signedIn.cookies.map(c => c.split(";")[0]).join("; "));
  }
  const url = `${path}${path.includes("?") ? "&" : "?"}institution=${institution}&role=student`;
  for (let i = 0; i < 6; i++) await ask(url, { cookie: cookies[i % cookies.length] });
  for (const size of sizes) {
    await new Promise(done => setTimeout(done, 3_000));
    const answers = await Promise.all(cookies.slice(0, size).map(cookie => ask(url, { cookie }).catch(error => ({ status: 0, body: String(error), ms: NaN, cookies: [] }))));
    const times = answers.map(a => a.ms).sort((a, b) => a - b), at = (share: number) => times[Math.min(size - 1, Math.ceil(size * share) - 1)].toFixed(0);
    const name = (body: string) => /class="account-name">([^<]*)</.exec(body)?.[1];
    console.log(`${String(size).padStart(4)} at once: half within ${at(.5)} ms, 95% within ${at(.95)} ms, slowest ${at(1)} ms; not a 200: ${answers.filter(a => a.status !== 200).length}; `
      + `with a part missing: ${answers.filter(a => a.body.includes("data-part-missing")).length}; different people: ${new Set(answers.map(a => name(a.body))).size}`);
  }
  agent.destroy();
}
main().catch(error => { console.error(error); process.exitCode = 1; });
