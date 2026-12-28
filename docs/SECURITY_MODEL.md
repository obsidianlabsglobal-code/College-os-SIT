# Security model

The browser sends form data and a workspace selection. Server-side code resolves the authenticated account and verifies active membership before use. Domain queries constrain reads by tenant, department, offering and ownership. Transactions check and lock current permissions for critical operations. Composite foreign keys prevent linking records across tenants. The PostgreSQL runtime role is distinct from the migration owner and shares a database across tenants, so application query scope remains a security boundary.

Better Auth owns session cookies and password hashing. Public registration is disabled. Initial administrators and members are provisioned by an authorized operator. Administrators can delegate scoped student, faculty, HOD and principal grants within their institution. Administrator promotion is an operator action.

Files are limited to 4 MiB at application intake, validated for text or basic PDF structure, and served through authorized download routes with cache and content-sniffing controls. PDF validation checks format markers. A real pilot requires private object storage, malware scanning and retention policy confirmation. Release staging uses a separate hosting project and fictional records behind authenticated workflows. Verify the hosting edge forwards the trusted client address and tune throttling with the pilot's network patterns. Apply institutional privacy and academic requirements only after verification. A guardian relationship alone confers no access.

### Signing in

- **Wrong passwords.** After six on one email within a day, from any mix of addresses, the next try waits one minute, and the wait grows to at most an hour. It never becomes permanent, a right password clears it, and an email code still signs the person in. An email without an account gets the same answers. The limit per network address stays as well. Settings shows a person the wrong tries on their own account.
- **New passwords** need ten characters and may not be a well-known password, a run of keys or the person's own name or email (`lib/password-rules.ts`). The list is built in; nothing is sent anywhere. Changing a password asks for the present one and signs out other devices. Someone who signs in with an email code or Google can set a first password in Settings within ten minutes of signing in, or with a new code from their own inbox. Wrong codes and wrong present passwords count towards the same kind of wait. The person gets an in-app notice in every college they belong to. A password typed before the email was confirmed is still removed at the first email-code sign-in.
- **Optional second step** for office, HOD and principal accounts: six numbers from an authenticator app, after a password, an email code or Google. Each person switches it on in Settings; it is never forced. Ten kept codes work once each. Someone who lost both phone and codes asks another office member, who checks who is asking and switches it off on College setup, Privacy and staff sign-in; that ends every session of the account and is recorded. A college that uses it should have at least two office accounts. If the only office account is locked out, the operator with the database's owner login checks who is asking with the college's contact, then clears that account's second step and sessions, with a second person watching.
- **Addresses of the sign-in library.** Only the ones a browser needs are open (`lib/auth-doors.ts`). Names, passwords and the second step change through this app's own forms and rules.

### What a page may run

Every page visit gets its own script mark (a nonce, `proxy.ts` and `lib/page-headers.ts`); a script without it does not run. Framing by other sites, plug-in objects, foreign base addresses and forms sent to other sites are refused, and types are not guessed. A browser that came over HTTPS is told to stay on it for a year, for this address only. `tests/page-headers.test.ts` and `tests/content-policy.e2e.ts` check this.

### Who may change what

`tests/action-refusals.test.ts` reads every server action and route handler from the source and tries each one signed out, from another college, in every other role and, where a record belongs to one person, as another person. Each must be refused with nothing written. A new action without a case fails the test.

`tests/college-filter.test.ts` reads every SQL text of the app and fails when a college-owned table is not held to one college; the few exceptions stand in it with their reasons. See [Row rules](operation-nexus-ascension/ROW_RULES.md).

### Release and assistant trust boundaries

| Threat | Enforced control | Residual exposure |
| --- | --- | --- |
| Misrouted migration or leaked database credential | Before a remote connection, match the password-free endpoint, database, port and project-qualified user to the independently configured NEXUS target. Restrict the migration secret to its workflow step. | A compromised settings administrator can alter both the allowlist and the secret. Rotate credentials and review environment changes. |
| Cross-institution reads or stale access | Domain services check current membership and roster, including when reopening AURA results. | A stolen active session inherits the user's remaining grants. |
| Instructions embedded in external text | Direct lookups use fixed tools. Model interpretation needs consent, a configured institution and an allowed capability. Event writes require server-side review and confirmation. | Live provider quality, retention and external data approval remain unverified. |
| Framing or document MIME confusion | Response headers restrict framing, embedded objects and base URLs, and disable MIME sniffing. React escapes rendered text. | Scripts need the visit's nonce. There is no malware scanning. |
| Provider failure or ambiguous charges | Deterministic workflows operate without a provider. The ledger reserves cost and retains uncertain charges. | Billing reconciliation remains an operator task. |

For a dedicated Supabase deployment, disable its Data API when unused or exclude the Better Auth and NEXUS tables from exposed schemas. Check effective privileges for public API roles before applying migrations; provision RLS and explicit grants if exposure is required. Better Auth sessions are resolved by NEXUS. A Supabase project-level setting does not validate NEXUS memberships. No hosted configuration has been inspected or certified by these local tests.
