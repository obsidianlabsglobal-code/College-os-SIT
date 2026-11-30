# Faculty class-time proposals

Source `ccbd6a3c3a3f51373b35bcf736043e366ba67e82` extends audit `d0c81e09e774b97c15511380bf9a2da6a4504b06`. FC-004 lets a currently assigned teacher propose a new time for a future published class. The timetable stays authoritative until an institution administrator confirms approval. Approval runs through `changeClass`, preserving current teacher grants, revision checks, institutional timezone conversion, room bookings, overlap constraints and audit atomicity. Declining keeps the schedule and records a reason.

Migration `440_class_change_proposals.sql` stores proposal history. Reads require current membership, an active department and the assigned teacher's current roster, or the institution administrator. Students and unrelated teachers cannot read the proposals.

## Executed verification

- Fresh local PostgreSQL on port 55641, migrations twice and fictional seed passed.
- `npm run lint`, `npm run typecheck`, `npm run build -- --webpack` passed. Build output and database lived in disposable memory storage. A dependency symlink there allowed normal module resolution from that output without a product configuration change.
- `node --import tsx --test --test-concurrency=1 --test-reporter=junit tests/*.test.ts` reported 533 passed, zero failed. The JUnit reporter emits 532 file-associated cases, which the per-file recorder uses.
- Production Chromium passed 190 tests with 16 configured skips, zero unexpected failures and zero flaky results.
- Separate fictional transport Chromium passed two tests in development mode using a temporary local `dev --webpack` harness, honoring transport's production-start restrictions. The board route was compiled during readiness. Assertions and timeouts were retained.
- The production fixture-provider tutor browser test passed one test. These are fixture-model results.
- [Phone pending proposal](proposal-390.png) and [desktop confirmed approval](proposal-1366.png) were captured at 390 × 844 and 1366 × 768 from the fresh running application and visually inspected. Both passed overflow checks. The teacher opens the disclosure with the keyboard.

Negative tests cover another tenant, student and unrelated teacher, stale revision, duplicate proposal, altered proposed times, revoked teacher roster, disabled department, conflicting schedule, repeated approval and unauthorized rejection. Injecting an audit-write failure proves both the proposal decision and class mutation roll back together. The recorded SQL revision changes only after office approval.

An initial browser launch found port 3000 already occupied and executed no tests. The complete successful retry above used its own server after the port was free. Prior `dc056df` verification is superseded. Its recovered browser report had 148 passes, 13 skips and one invention-disclosure failure. The updated audit's complete run passed that journey.

## Scope and limitations

These are local fictional-data tests. They provide no hosted or institutional validation. Other faculty partial rows remain with their existing Claude/Dot owners or their outside-service dependencies. All 484 feature IDs are retained.

If a class independently changes after submission, the stale pending proposal requires an office decline before replacement. Approval rejects the stale revision and preserves both records.

The phone capture shows the existing shared skip-link focus overlay near the heading. That shared-shell behavior is outside this timetable change.
