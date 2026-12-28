import type { NextConfig } from "next";
import { PHASE_PRODUCTION_SERVER } from "next/constants";
import { basePolicy, HTTPS_ONLY } from "./lib/page-headers";
import { assertTransportStartup } from "./lib/transport/test-environment";

const config: NextConfig = {
  env: {
    NEXUS_BUILD_REVISION: process.env.NEXUS_BUILD_REVISION ?? "",
    // One value per deployment (lib/app-version.ts): an open app compares it with /api/version to pick up a new release.
    NEXUS_APP_VERSION: process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || process.env.NEXUS_BUILD_REVISION || "dev",
  },
  experimental: {
    // A page asked for at the press of a link (app/experience/open-ahead.tsx) is kept by the router for a while. Five minutes is its own choice; half a
    // minute, the least it allows, keeps a page that is opened again from showing old records. Saving anything clears it at once.
    staleTimes: { dynamic: 0, static: 30 },
    serverActions: { bodySizeLimit: "4400kb" },
    // Each page sent the styles of every chart in the app (three of four kilobytes were for other pages). This keeps the order of the rules and
    // prefers one more small file over a large shared one (docs/operation-nexus-ascension/SPEED.md).
    cssChunking: { type: "graph", requestCost: 6_000, weightDistribution: 0.3 },
  },
  agentRules: false,
  async headers() {
    return [{source:"/:path*",headers:[
      {key:"X-Content-Type-Options",value:"nosniff"},
      {key:"Referrer-Policy",value:"strict-origin-when-cross-origin"},
      // Pages get the full rule with a one-time script number from proxy.ts, which replaces this one.
      {key:"Content-Security-Policy",value:basePolicy},
    ]},
    // Only when the visit itself came over HTTPS, so a local or plain-HTTP run is never locked out.
    {source:"/:path*",has:[{type:"header",key:"x-forwarded-proto",value:"https"}],headers:[{key:"Strict-Transport-Security",value:HTTPS_ONLY}]}];
  },
  poweredByHeader: false,
  // Development server only (no effect on next build / next start). The Dec 2 demo runs in development mode with
  // Turbopack (the default): no Next.js badge on the projector, and pages stay compiled once warmed up. Under
  // `--webpack` a request could read a build manifest while webpack was rewriting it ("SyntaxError: Unexpected end of
  // JSON input" / "Manifest file is empty" on /login, /driver and others); Turbopack runs showed none (1 Dec 2026).
  devIndicators: false,
  onDemandEntries: { maxInactiveAge: 24 * 60 * 60 * 1000, pagesBufferLength: 1000 },
};
export default function settings(phase:string):NextConfig {
  // Also guard hosts that invoke Next directly, bypassing the package startup command.
  assertTransportStartup(process.env, phase === PHASE_PRODUCTION_SERVER);
  return config;
}
