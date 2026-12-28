// The sign-in library has many addresses of its own (changing a name, an email or a password, for example). This app does each of
// those through its own actions, with its own rules, so only what a browser really needs is open at /api/auth. Anything new the
// library brings stays closed until it is added here.
export const openAuthPaths = ["sign-in/email", "sign-in/email-otp", "email-otp/send-verification-otp", "callback/google", "get-session", "sign-out", "error", "ok"] as const;

export function authPathOpen(pathname: string) {
  const path = pathname.replace(/^\/api\/auth\/?/, "").replace(/\/+$/, "");
  return (openAuthPaths as readonly string[]).includes(path);
}
