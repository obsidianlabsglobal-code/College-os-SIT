# Goal-linked revision verification

Application commit `fcff9c5` was tested from audit `fc796fd` with migration `093`. The database was created locally, migrated twice and seeded with fictional records. Lint, typecheck, production build, and the dependency audit passed. The build used Webpack with its disk cache disabled locally because the worktree shares installed packages.

- PostgreSQL and unit tests: 212 passed.
- Chromium: 86 passed, 13 configured skips.
- Fictional transport browser phase: 2 passed after regenerating a valid-length local signing key.
- Standalone tutor browser phase: 1 passed.
- [Mobile learning](learning-390.png) captured from 390 × 844.
- [Desktop learning](learning-1366.png) captured from 1366 × 768.

`tests/learning.test.ts` checks ownership, tenant scope and rejection of a completed goal. `tests/learning.e2e.ts` links a goal to an existing study block and checks the saved label in both layouts.
