// Local demo sign-in works at localhost and 127.0.0.1; production and the fictional pilot gain no extra origins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loopbackTrustedOrigins } from "../lib/auth-origins";

test("a loopback BETTER_AUTH_URL trusts both loopback names on the same port in development", () => {
  const both = ["http://127.0.0.1:3000", "http://localhost:3000"];
  assert.deepEqual(loopbackTrustedOrigins({ NODE_ENV: "development", BETTER_AUTH_URL: "http://127.0.0.1:3000" }), both);
  assert.deepEqual(loopbackTrustedOrigins({ NODE_ENV: "development", BETTER_AUTH_URL: "http://localhost:3000" }), both);
  assert.deepEqual(loopbackTrustedOrigins({ BETTER_AUTH_URL: "http://localhost:3042/" }), ["http://127.0.0.1:3042", "http://localhost:3042"]);
});

test("production, the fictional pilot and non-loopback or HTTPS URLs get no extra origins", () => {
  assert.deepEqual(loopbackTrustedOrigins({ NODE_ENV: "production", BETTER_AUTH_URL: "http://127.0.0.1:3000" }), []);
  assert.deepEqual(loopbackTrustedOrigins({ NEXUS_FICTIONAL_PILOT: "true", BETTER_AUTH_URL: "http://127.0.0.1:3000" }), []);
  assert.deepEqual(loopbackTrustedOrigins({ NODE_ENV: "development", BETTER_AUTH_URL: "https://nexus.example.invalid" }), []);
  assert.deepEqual(loopbackTrustedOrigins({ NODE_ENV: "development", BETTER_AUTH_URL: "http://192.168.1.5:3000" }), []);
  assert.deepEqual(loopbackTrustedOrigins({ NODE_ENV: "development" }), []);
});
