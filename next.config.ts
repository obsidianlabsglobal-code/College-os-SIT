import type { NextConfig } from "next";
import { PHASE_PRODUCTION_SERVER } from "next/constants";
import { assertTransportStartup } from "./lib/transport/test-environment";

const config: NextConfig = {
  env: { NEXUS_BUILD_REVISION: process.env.NEXUS_BUILD_REVISION ?? "" },
  experimental: { serverActions: { bodySizeLimit: "4400kb" } },
  agentRules: false,
  async headers() {
    return [{source:"/:path*",headers:[
      {key:"X-Content-Type-Options",value:"nosniff"},
      {key:"Referrer-Policy",value:"strict-origin-when-cross-origin"},
      {key:"Content-Security-Policy",value:"frame-ancestors 'none'; object-src 'none'; base-uri 'self'"},
    ]}];
  },
  poweredByHeader: false,
};
export default function settings(phase:string):NextConfig {
  // Also guard hosts that invoke Next directly, bypassing the package startup command.
  assertTransportStartup(process.env, phase === PHASE_PRODUCTION_SERVER);
  return config;
}
