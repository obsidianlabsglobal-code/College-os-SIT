# Pre-pilot security review coverage

Initial review at `ddada8c`, then checked the revised route surfaces on audit `9f6ddf7`. All reproductions used isolated local PostgreSQL records. The push test only checks subscription storage with a reserved fictional hostname. Nothing sends mail, connects to push providers, or attempts access to nonlocal data.

| HTTP surface | Checks reviewed |
| --- | --- |
| `/api/auth/[...all]` and session actions | Better Auth database throttling, configured proxy headers, email OTP expiry and attempts, cookie forwarding and revocation paths. Production proxy behavior and log retention are unverified. |
| `/api/health` | Public probe returns status and validated build revision. It touches the database and relies on deployment-side traffic control. |
| `/api/push` and subscription actions | Session-scoped queue, active tenant membership, cache bypass and destination validation. Destination acceptance and staff-only receipt delivery after role revocation reproduced locally. |
| `/api/transport/osmand` | HTTPS and feature gate, streaming input bound, per-device throttling and server-side tenant binding. The earlier Dot review covers the verification perimeter. |
| `/api/transport/boarding`, `/api/transport/driver` | Device and driver credentials, expiry, revocation and state preconditions. Earlier Dot findings remain open. |
| `/api/transport/backup`, `/api/transport/timeline`, `/api/transport/office-alerts` | Session scope, same-origin checks on writes, role-specific domain readers and no-store. Earlier Dot findings cover student coordinates and roster state. |
| `/api/transport/driver/photo` | UUID validation, session identity and a live transport-office grant in the requested institution. |
| `/files/[id]`, `/resources/[id]`, `/records/export` | Session scope, valid IDs and versions, scoped domain lookups, private downloads. The assignment department test documents a shared academic guard gap. |
| `/driver/manifest.webmanifest`, `/driver/sw.js`, `/verify` | Public static driver assets, certificate-code syntax and minimal public result. Certificate-verifier rate control has no hosted evidence. |

All server-action families were inventoried. This pass traced session, switch-dependent academics, push and profile/group flows to their relevant controls. A per-operation SQL and IDOR pass remains for the other action families, including enrollment, CLUBVERSE, sports, operations, cases, AURA, and leadership. See the ledger for the reproduced findings and owner requests. Existing independent transport evidence remains in `codex/transport-review`.

## Results on Design v1

Local PostgreSQL regressions observed seven non-transport and four transport denials missing, with six high and five medium findings. The transport conditions were replayed on the integrated baseline. The test runner reports the failed transport parent as well as the individual cases. The ledger separates additional risks from reproduced findings.
