// The script rule every page is sent with (proxy.ts). A page's scripts carry a one-time number (nonce) that Next.js puts on them
// while it renders; a script without it, however it got into the page, does not run. Every page is already rendered per request
// (the root layout reads the theme cookie), so nothing that was static had to become dynamic.
//
// Not limited here, and why: styles (the app and Next.js write inline styles), pictures and requests (map tiles come from the
// address the college sets). Service workers are named on their own because they would otherwise need the one-time number.
export function pagePolicy(nonce: string, development = false) {
  return [
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    "script-src-attr 'none'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    // "Continue with Google" leaves through a form when scripts have not loaded yet.
    "form-action 'self' https://accounts.google.com",
  ].join("; ");
}

/** For files, APIs and anything else that is not a page. */
export const basePolicy = "frame-ancestors 'none'; object-src 'none'; base-uri 'self'";

/** One year, this address only: a college may run other sites on names below its own. Sent only when the visit came over HTTPS. */
export const HTTPS_ONLY = "max-age=31536000";
