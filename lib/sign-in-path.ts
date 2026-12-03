// Where people are sent to sign in. A college whose teachers and students sign in by email code (the hosted pilot sets
// NEXUS_SIGN_IN_DEFAULT=code) lands on the code page; elsewhere the password page stays the default.
export const signInPath = () => process.env.NEXUS_SIGN_IN_DEFAULT === "code" ? "/login/code" : "/login";
