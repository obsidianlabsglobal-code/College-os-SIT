import { APIError } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";

export const SECOND_STEP_PAGE = "/login/second-step";
export const SECOND_STEP_MINUTES = 10;

// The sign-in library's own two factor plugin (authenticator app and backup codes), with one change: the library asks for the second
// step only after a password. Most people here sign in with an email code or Google, so every way in that ends in a session asks.
const waysIn = new Set(["/sign-in/email", "/sign-in/email-otp", "/sign-in/social", "/callback/:id"]);

export function secondStep() {
  const plugin = twoFactor({
    issuer: "College OS",
    // Someone who never had a password proves themselves with a code from their authenticator app instead (lib/second-step.ts).
    allowPasswordless: true,
    twoFactorCookieMaxAge: SECOND_STEP_MINUTES * 60,
    totpOptions: { digits: 6, period: 30 },
    backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: "encrypted" },
    // Ten wrong codes on one account, across all tries, then fifteen minutes.
    accountLockout: { enabled: true, maxFailedAttempts: 10, durationSeconds: 15 * 60 },
  });
  const [ask] = plugin.hooks.after;
  const handler = ask.handler;
  plugin.hooks.after[0] = {
    matcher: context => waysIn.has(context.path ?? ""),
    handler: (async (context: Parameters<typeof handler>[0]) => {
      const result = await handler(context) as unknown as { response?: { twoFactorRedirect?: boolean }; headers?: Headers };
      // Google comes back as a page visit, not a form: send the person on to the second step.
      // The library has already written where Google's visit was going, so the address goes in the shared headers too.
      if (result?.response?.twoFactorRedirect && (context as { path?: string }).path === "/callback/:id") {
        const headers = new Headers(result.headers);
        headers.set("location", SECOND_STEP_PAGE);
        return { ...result, headers, response: new APIError("FOUND", undefined, { location: SECOND_STEP_PAGE }) };
      }
      return result;
    }) as unknown as typeof handler,
  };
  return plugin;
}
