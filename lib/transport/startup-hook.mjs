// Run before the Next CLI binds a port. next.config.ts independently checks the
// final Next environment too, including direct invocations by hosting providers.
import nextEnv from "@next/env";
import { assertTransportStartup } from "./test-environment.ts";

const command=process.argv[2];
if(command==="dev"||command==="start") {
  nextEnv.loadEnvConfig(process.cwd(), command==="dev");
  assertTransportStartup(process.env, command==="start");
}
