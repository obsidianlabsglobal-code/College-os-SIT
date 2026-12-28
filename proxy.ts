import { NextResponse, type NextRequest } from "next/server";
import { pagePolicy } from "./lib/page-headers";

// Runs before a page: makes this visit's one-time number and sends the script rule (lib/page-headers.ts). It reads nothing about
// the person and touches no database. Next.js finds the number in the request's policy and puts it on its own scripts.
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const policy = pagePolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: [{
    // Pages only: not APIs, built files, or files with an ending (service workers, icons, the offline page, downloads).
    source: "/((?!api/|_next/|.*\\.[a-zA-Z0-9]+$).*)",
    // Links loaded ahead of a tap bring data, not a page with scripts.
    missing: [{ type: "header", key: "next-router-prefetch" }, { type: "header", key: "purpose", value: "prefetch" }],
  }],
};
