import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { loopbackTrustedOrigins } from "./auth-origins";
import { db } from "./db";
import { sendMail } from "./email";
import { claimSignInSlot, notTaken, returnMail } from "./email/quota";
import { PASSWORD_MIN, weakPassword } from "./password-rules";
import { safeNextPath } from "./safe-next";
import { secondStep } from "./second-step-plugin";
import { clearTries, countTry, waitMessage } from "./sign-in-lock";

export const CODES_PER_EMAIL_PER_HOUR = 5;

/**
 * Sign-in codes sent to this address in the last hour. The auth library stores a new code (and so voids the emailed one)
 * before our sender runs, so the sign-in page checks this first: past the limit it says so instead of quietly replacing
 * the person's last good code with one that is never emailed.
 */
export async function signInCodesThisHour(email: string) {
  const { rows: [{ count }] } = await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM sign_in_code_request WHERE email=$1 AND requested_at > clock_timestamp()-interval '1 hour'", [email.trim().toLowerCase()]);
  return count;
}

/** The sign-in page sends a new code at most once a minute per email; its "Send a new code" button counts down the same minute. */
export const NEW_CODE_AFTER_SECONDS = 60;

/** Whole seconds until this email may be sent a new code from the sign-in page (0 when it may be sent now), and when the last went. */
export async function secondsUntilNewCode(email: string) {
  const { rows: [row] } = await db.query<{ wait: number | null; last: string | null }>(
    `SELECT ceil(extract(epoch FROM max(requested_at) + make_interval(secs => $2) - clock_timestamp()))::int AS wait, max(requested_at)::text AS last
     FROM sign_in_code_request WHERE email=$1`, [email.trim().toLowerCase(), NEW_CODE_AFTER_SECONDS]);
  return { seconds: Math.min(NEW_CODE_AFTER_SECONDS, Math.max(0, row.wait ?? 0)), sentAt: row.last };
}

/**
 * "Continue with Google": on only when the deployment has a Google OAuth client (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).
 * Google confirms the email address, so a Google sign-in reaches the same NEXUS account as an email code for that address,
 * and no email has to be sent. Joining a college still needs a teacher's or the office's approval.
 */
export function googleSignInEnabled(env: NodeJS.ProcessEnv = process.env) {
  return !!env.GOOGLE_CLIENT_ID?.trim() && !!env.GOOGLE_CLIENT_SECRET?.trim();
}

/** The library's answers these two rules add, so a form can show their words. */
export const WAIT_CODE = "WAIT_BEFORE_PASSWORD", WEAK_CODE = "PASSWORD_TOO_WEAK";

export const auth = betterAuth({
  appName: "College OS",
  database: db,
  // A session lasts 30 days and is renewed at most daily while in use, so a student signs in once, not every few days
  // (each sign-in by code costs an email). Shared phones: Settings offers "sign out everywhere".
  session: { expiresIn: 30 * 24 * 3600, updateAge: 24 * 3600 },
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: PASSWORD_MIN },
  hooks: {
    // These run for every way in, whether a form of this app or the library's own address was used.
    before: createAuthMiddleware(async ctx => {
      if (ctx.path === "/sign-in/email") {
        const seconds = typeof ctx.body?.email === "string" ? await countTry(ctx.body.email) : 0;
        if (seconds) throw new APIError("TOO_MANY_REQUESTS", { code: WAIT_CODE, message: waitMessage(seconds) });
      }
      // The library stores a new code before our sender runs, so the limit is checked before a code exists at all.
      if (ctx.path === "/email-otp/send-verification-otp") {
        if (ctx.body?.type !== "sign-in" || typeof ctx.body.email !== "string") throw new APIError("BAD_REQUEST", { message: "Only sign-in codes are sent." });
        // The same answer as for a code that is sent; the sign-in page says the limit itself before it asks.
        if (await signInCodesThisHour(ctx.body.email) >= CODES_PER_EMAIL_PER_HOUR) return ctx.json({ success: true });
      }
      const chosen = ctx.path === "/sign-up/email" ? ctx.body?.password : ctx.path === "/change-password" || ctx.path === "/set-password" || ctx.path === "/reset-password" ? ctx.body?.newPassword : undefined;
      if (typeof chosen === "string") {
        const person = (await getSessionFromCtx(ctx).catch(() => null))?.user;
        const weak = weakPassword(chosen, [person?.name ?? ctx.body?.name, person?.email ?? ctx.body?.email]);
        if (weak) throw new APIError("BAD_REQUEST", { code: WEAK_CODE, message: weak });
      }
    }),
    after: createAuthMiddleware(async ctx => {
      if (ctx.path === "/sign-in/email" && ctx.context.newSession) await clearTries(ctx.context.newSession.user.email);
    }),
  },
  ...(googleSignInEnabled() ? {
    socialProviders: { google: { clientId: process.env.GOOGLE_CLIENT_ID!.trim(), clientSecret: process.env.GOOGLE_CLIENT_SECRET!.trim(), prompt: "select_account" as const } },
    account: { accountLinking: { enabled: true, trustedProviders: ["google"] } },
  } : {}),
  // Local/demo only (empty in production and the fictional pilot): localhost and 127.0.0.1 both sign in.
  trustedOrigins: loopbackTrustedOrigins(process.env),
  advanced: {
    // The session and its account are read with one request, on every page. The library's own schema check stays off: a server that started
    // moments before a release's migrations would keep its first answer and refuse every sign-in and every page until it was restarted.
    database: { joins: true, validateSchema: false },
    ipAddress: {
      // The small fictional pilot uses Better Auth's database-backed shared
      // path bucket rather than interpreting externally supplied proxy headers.
      // Do not set disableIpTracking: Better Auth would skip rate limiting.
      ipAddressHeaders: process.env.NEXUS_FICTIONAL_PILOT === "true"
        ? [] : process.env.VERCEL ? ["x-vercel-forwarded-for"] : ["x-forwarded-for"],
    },
  },
  rateLimit: {
    enabled: true,
    storage: "database",
    // Limits are per IP address. A whole class on the college Wi-Fi, or many students on one mobile network, can share one
    // address, so these allow a class at once. Codes stay safe by their own limits: 5 codes per email an hour, a code
    // works once, expires in 10 minutes and allows three tries.
    customRules: { "/sign-in/email": { window: 60, max: 60 }, "/email-otp/send-verification-otp": { window: 600, max: 300 },
      "/sign-in/email-otp": { window: 60, max: 200 }, "/sign-in/social": { window: 60, max: 200 },
      "/two-factor/*": { window: 60, max: 200 }, "/callback/*": { window: 60, max: 200 } },
  },
  plugins: [secondStep(), emailOTP({
    // AD-002: a 6-digit code that works once, expires in 10 minutes and allows three attempts; stored hashed.
    otpLength: 6, expiresIn: 600, allowedAttempts: 3, storeOTP: "hashed",
    async sendVerificationOTP({ email, otp, type }, ctx) {
      if (type !== "sign-in") return;
      // AD-002 and AD-023: sign-in codes go straight to the email adapter (not the staff outbox) and count against the
      // deployment's email allowance first (lib/email/quota.ts). The sign-in page reserved this email already; claim it now,
      // before any await, so the page cannot give it back while it is in use.
      const slot = await claimSignInSlot();
      if (!slot.ok) throw new APIError("SERVICE_UNAVAILABLE", { message: "Email is at its limit. Try again later." });
      let sent = false;
      try {
        const address = email.trim().toLowerCase();
        const { rows: [{ count }] } = await db.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM sign_in_code_request WHERE email=$1 AND requested_at > clock_timestamp()-interval '1 hour'", [address]);
        if (count >= CODES_PER_EMAIL_PER_HOUR) throw new APIError("TOO_MANY_REQUESTS", { message: "Too many codes for this email. Try again later." });
        await db.query("INSERT INTO sign_in_code_request (email) VALUES ($1)", [address]);
        try {
          // One-tap link: it opens the code page with the email and code filled in, and the person taps Sign in. Opening the
          // link alone signs nobody in, so a mail scanner that follows links cannot use up the code.
          const forPassword = ctx?.request?.headers.get("x-nexus-code-for") === "password";
          const next = safeNextPath(ctx?.request?.headers.get("x-nexus-next"));
          const link = new URL("/login/code", process.env.BETTER_AUTH_URL);
          link.searchParams.set("code", otp);
          link.searchParams.set("email", address);
          if (next) link.searchParams.set("next", next);
          await sendMail(forPassword ? { to: address, subject: `${otp} is your NEXUS code to set a password`,
            text: `Type this code in Settings to set your password: ${otp}\n\nIt works once and expires in 10 minutes. Only the newest NEXUS email works. Never tell it to anyone.\n\nIf you did not ask for it, someone may be using your account: open Settings in NEXUS and end sessions on all devices.` }
          : { to: address, subject: `${otp} is your NEXUS sign-in code`,
            text: `Tap this link to sign in to NEXUS:\n${link.href}\n\nOr type this code: ${otp}\n\nThe link and the code work once and expire in 10 minutes. Only the newest NEXUS email works.\n\nIf you did not ask for it, ignore this email.` });
          sent = true;
        } catch (error) {
          sent = !notTaken(error);  // a timeout may still have been sent, so it keeps its count
          throw error;
        }
      } finally {
        // A code nobody was sent must not stay usable.
        if (!sent) await db.query("DELETE FROM verification WHERE identifier=$1", [`sign-in-otp-${email.trim().toLowerCase()}`]).catch(() => undefined);
        if (!sent) await returnMail("sign_in", slot.day).catch(() => undefined);
      }
    },
  })],
});
