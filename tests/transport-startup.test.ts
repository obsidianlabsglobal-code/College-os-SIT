// covers: ID-013, TO-005, TR-006
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { assertTransportStartup } from "../lib/transport/test-environment";

const fixtures = {
  NEXUS_TRANSPORT_LOCAL_TEST: "1",
  NEXUS_TRANSPORT_SIMULATION_ENABLED: "true",
  NEXUS_TRANSPORT_BOARDING_SECRET: "fictional-value-do-not-echo-12345",
};
test("production and pilot refuse each forbidden setting without leaking its value", () => {
  for (const key of Object.keys(fixtures)) for (const env of [{ NODE_ENV: "production" }, { NODE_ENV: "development", NEXUS_FICTIONAL_PILOT: "true" }]) {
    assert.throws(() => assertTransportStartup({ ...env, [key]: "" }), { message: new RegExp(key) });
  }
  assert.doesNotThrow(() => assertTransportStartup({ NODE_ENV: "development", ...fixtures }));
  assert.doesNotThrow(() => assertTransportStartup({ NODE_ENV: "production", NEXUS_TRANSPORT_LIVE_BOARDING_SECRET: "server-only" }));
});
test("the actual Next process refuses production startup and pilot dev startup before readiness", () => {
  for (const command of ["start", "dev"]) {
    const child = spawnSync(process.execPath, ["--import", resolve("lib/transport/startup-hook.mjs"), resolve("node_modules/next/dist/bin/next"), command, "--hostname", "127.0.0.1", "--port", "0"], {
      encoding: "utf8", timeout: 20_000,
      env: { ...process.env, ...fixtures, NODE_ENV: command === "start" ? "production" : "development", NEXUS_FICTIONAL_PILOT: command === "dev" ? "true" : "" },
    });
    const log = child.stdout + child.stderr;
    assert.equal(child.error, undefined, log);
    assert.notEqual(child.status, 0, log);
    for (const key of Object.keys(fixtures)) assert.match(log, new RegExp(key));
    for (const value of Object.values(fixtures).slice(-1)) assert.ok(!log.includes(value));
    assert.doesNotMatch(log, /Ready in/);
  }
});

test("direct Next invocations still stop if a production setting leaks into the host", () => {
  const child = spawnSync(process.execPath, [resolve("node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", "0"], {
    encoding: "utf8", timeout: 20_000, env: { ...process.env, ...fixtures, NODE_ENV: "production" },
  });
  assert.equal(child.error, undefined, child.stdout + child.stderr);
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /remove test-only settings before starting/);
});
