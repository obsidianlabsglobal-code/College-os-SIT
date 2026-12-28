// The headers every page is sent with: a one-time number for scripts (proxy.ts), and HTTPS only for visits that came over HTTPS
// (next.config.ts). The served pages themselves are read in tests/content-policy.e2e.ts, in a real browser.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { config, proxy } from "../proxy";
import settings from "../next.config";
import { basePolicy, HTTPS_ONLY, pagePolicy } from "../lib/page-headers";

const { NextRequest } = createRequire(import.meta.url)("next/server") as typeof import("next/server");
const visit = () => proxy(new NextRequest("https://college.example.invalid/notices"));

test("each visit gets its own one-time number, the same in the page's request and in the answer", () => {
  const first = visit().headers, second = visit().headers;
  const number = (headers: Headers) => /script-src [^;]*'nonce-([A-Za-z0-9+/=]{24})'/.exec(headers.get("content-security-policy") ?? "")?.[1];
  assert.ok(number(first));
  assert.notEqual(number(first), number(second));
  assert.equal(first.get("x-middleware-request-content-security-policy"), first.get("content-security-policy"), "Next.js reads the number from the request");
});

test("a page runs only its own scripts, cannot be framed, and sends forms only here", () => {
  const policy = pagePolicy("abc");
  assert.match(policy, /script-src 'self' 'nonce-abc' 'strict-dynamic';/);
  for (const rule of ["script-src-attr 'none'", "worker-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'"]) assert.ok(policy.includes(rule), rule);
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/, "nothing weaker in production");
  assert.match(pagePolicy("abc", true), /'unsafe-eval'/, "the development server needs it to show errors");
});

test("the rule covers every page and leaves service workers, the offline page, files and APIs alone", () => {
  const covers = (path: string) => new RegExp(`^${config.matcher[0].source}$`).test(path);
  const pages = globSync("app/**/page.tsx").map(file => `/${file.replace(/\\/g, "/").replace(/^app\//, "").replace(/\/?page\.tsx$/, "").replace(/\[[^\]]+\]/g, "0b9d6c1e-1111-4111-8111-000000000001")}`);
  assert.ok(pages.length > 100, "the pages were read");
  assert.deepEqual(pages.filter(page => !covers(page)), []);
  for (const other of ["/sw.js", "/driver/sw.js", "/offline.html", "/offline-copy.js", "/api/push", "/_next/static/chunks/a.js", "/icons/ink/icon-192.png", "/manifest.webmanifest"]) assert.equal(covers(other), false, other);
});

test("everything else keeps the framing, sniffing and referrer rules, and HTTPS is forced only on visits over HTTPS", async () => {
  const [everything, secure] = await settings("phase-production-build").headers!();
  const value = (rule: typeof everything, key: string) => rule.headers.find(header => header.key === key)?.value;
  assert.equal(value(everything, "X-Content-Type-Options"), "nosniff");
  assert.equal(value(everything, "Content-Security-Policy"), basePolicy);
  assert.equal(value(everything, "Strict-Transport-Security"), undefined);
  assert.equal(value(secure, "Strict-Transport-Security"), HTTPS_ONLY);
  assert.deepEqual(secure.has, [{ type: "header", key: "x-forwarded-proto", value: "https" }]);
});

test("no page brings a script the rule would block: no inline script, no event attribute, no javascript address", () => {
  const found = globSync(["app/**/*.tsx", "lib/**/*.tsx"]).filter(file => /<script\b|<Script\b|["'`]javascript:|\son[a-z]+=["']/.test(readFileSync(file, "utf8")));
  assert.deepEqual(found, []);
});
