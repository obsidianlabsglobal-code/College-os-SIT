# Previous-baseline evidence checkpoint

These captures and results belong to old audit `dc056df`, source `f9d4caf`. The environment restarted before its full Chromium gate finished. They do not verify the rebased branch.

# Faculty class-time proposals

Source `f9d4caf` extends audit `dc056df`. FC-004 lets a current teacher propose a new time for a future published class. The current timetable remains authoritative until an institution administrator confirms approval. Approval runs through `changeClass`, preserving current teacher grants, optimistic revision checks, institutional timezone conversion, room bookings, teacher/section/room overlap constraints and audit atomicity. Declining preserves the timetable and records a reason.

Previous migration `320_class_change_proposals.sql` (now renumbered to 440 before publication) records bounded proposal history. Read access requires current institutional membership, an active department and the assigned teacher's current roster, or the institution administrator. Student and unrelated faculty reads are empty.

Observed so far

- Fresh PostgreSQL migrations twice, fictional seed, lint, typecheck and production Webpack build passed. The build used a shared dependency symlink outside the product because its output lives in disposable memory storage.
- Whole PostgreSQL/unit run passed 429 cases, zero failures.
- Focused Chromium passed one journey with keyboard operation at 390 × 844 and 1366 × 768.
- [Phone pending proposal](proposal-390.png) and [desktop confirmed approval](proposal-1366.png) were captured from the running app and inspected. No sideways scrolling was observed in either viewport.
- Negative coverage includes foreign tenant, student, unrelated teacher, stale session, duplicate request, mismatched proposed time, changed roster, disabled department, schedule conflicts, repeated approval and audit-write rollback.

The full Chromium gate and separate transport/tutor phases are still running. This row remains partial until those checks pass. These are fictional-data local results.

The phone capture shows the existing shared skip-link focus overlay near the heading. It belongs to the shared shell and was retained during this scoped timetable change. The proposal controls use the existing NEXUS components and tokens.

If a class is independently changed after submission, its pending proposal requires an office decline before a replacement proposal. Approval rechecks the original revision and rejects the stale proposal without changing either record.
