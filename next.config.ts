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
  // Development server only (no effect on next build / next start). The Dec 2 demo runs in development mode:
  // no Next.js badge on the projector, and every page stays compiled once warmed up. With the defaults (5 pages,
  // 60 s) pages were disposed and recompiled mid-demo, and a request could read a build manifest while webpack was
  // rewriting it ("SyntaxError: Unexpected end of JSON input" on /login and /driver in the rehearsal runs).
  devIndicators: false,
  onDemandEntries: { maxInactiveAge: 24 * 60 * 60 * 1000, pagesBufferLength: 1000 },
};
export default function settings(phase:string):NextConfig {
  // Also guard hosts that invoke Next directly, bypassing the package startup command.
  assertTransportStartup(process.env, phase === PHASE_PRODUCTION_SERVER);
  return config;
}
