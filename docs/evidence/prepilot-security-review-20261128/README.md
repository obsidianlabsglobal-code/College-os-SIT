# Pre-pilot security review coverage

Reviewed app source at `ddada8c`. All reproductions used isolated local PostgreSQL records. The push test only checks subscription storage with a reserved fictional hostname. Nothing sends mail, connects to push providers, or attempts access to nonlocal data.
Initial review at `ddada8c`, then checked the revised route surfaces on audit `9f6ddf7`. All reproductions used isolated local PostgreSQL records. The push test only checks subscription storage with a reserved fictional hostname. Nothing sends mail, connects to push providers, or attempts access to nonlocal data.

| HTTP surface | Checks reviewed |
| --- | --- |
| `/api/auth/[...all]` and session actions | Better Auth database throttling, configured proxy headers, email OTP expiry and attempts, cookie forwarding and revocation paths. Production proxy behavior and log retention are unverified. |
| `/api/health` | Public probe returns status and validated build revision. It touches the database and relies on deployment-side traffic control. |
| `/api/push` and subscription actions | Session-scoped queue, active tenant membership, cache bypass and destination validation. Destination acceptance reproduced locally. |
| `/api/push` and subscription actions | Session-scoped queue, active tenant membership, cache bypass and destination validation. Destination acceptance and staff-only receipt delivery after role revocation reproduced locally. |
| `/api/transport/osmand` | HTTPS and feature gate, streaming input bound, per-device throttling and server-side tenant binding. The earlier Dot review covers the verification perimeter. |
| `/api/transport/boarding`, `/api/transport/driver` | Device and driver credentials, expiry, revocation and state preconditions. Earlier Dot findings remain open. |
| `/api/transport/backup`, `/api/transport/timeline`, `/api/transport/office-alerts` | Session scope, same-origin checks on writes, role-specific domain readers and no-store. Earlier Dot findings cover student coordinates and roster state. |
| `/api/transport/driver/photo` | UUID validation, session identity and a live transport-office grant in the requested institution. |
| `/files/[id]`, `/resources/[id]`, `/records/export` | Session scope, valid IDs and versions, scoped domain lookups, private downloads. The assignment department test documents a shared academic guard gap. |
| `/driver/manifest.webmanifest`, `/driver/sw.js`, `/verify` | Public static driver assets, certificate-code syntax and minimal public result. Certificate-verifier rate control has no hosted evidence. |

All server-action families were inventoried. This pass traced session, switch-dependent academics, push and profile/group flows to their relevant controls. A per-operation SQL and IDOR pass remains for the other action families, including enrollment, CLUBVERSE, sports, operations, cases, AURA, and leadership. See the ledger for the four reproduced findings and owner requests. Existing independent transport evidence remains in `codex/transport-review`.
All server-action families were inventoried. This pass traced session, switch-dependent academics, push and profile/group flows to their relevant controls. A per-operation SQL and IDOR pass remains for the other action families, including enrollment, CLUBVERSE, sports, operations, cases, AURA, and leadership. See the ledger for the reproduced findings and owner requests. Existing independent transport evidence remains in `codex/transport-review`.

## Results on Design v1

Local PostgreSQL regressions observed seven non-transport and four transport denials missing, with six high and five medium findings. The transport conditions were replayed on the integrated baseline. The test runner reports the failed transport parent as well as the individual cases. The ledger separates additional risks from reproduced findings.

## Additional source review

| Area | Checks reviewed | Open evidence |
| --- | --- | --- |
| CLUBVERSE event actions | `app/actions/club-events.ts` resolves current workspace and delegates IDs to validated services. `lib/club-events.ts:14–22` binds tenant, club and event with an active actor and event row lock. `app/clubverse/[id]/page.tsx:39–46` derives the event list and officer indicator from the scoped club view before calling the extras query. | Exercise membership changes between the club view and extras read. Complete the individual grant, notice and task paths. |
| Cases | `lib/cases.ts:33–76,160–226` binds case reads and writes to the resolved tenant and filters the actor by case type. Students and principals receive no staff note content. | Confirm switch policy for existing department cases and retention of resolved cases. |
| Sports | `lib/sports.ts:13–62` scopes queries to live tenant membership and checks class roster for departmental team eligibility. The published fixture view lists verified players by name to other current campus members (`app/sports/page.tsx:105`). | Confirm the institution's roster publication policy before real records. Narrow the scope or omit names if approval covers only participants and sports staff. |
| Action logs | Reviewed console statements in `app` and `lib`. Scoped action errors generally report a static label and error code. AURA logs an operation after dispatch validates it against a fixed set. | Provider request and infrastructure logs remain unverified. The console mail exception is reproduced in the ledger. |
