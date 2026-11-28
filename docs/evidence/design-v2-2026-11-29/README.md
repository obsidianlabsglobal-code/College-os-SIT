# Design v2: layouts, 29 Nov 2026 (branch cc/design-v2, not merged)

This pass changes page markup to match the design spec and screen board. The spec is "College OS design tokens and screen spec for Claude Code" and the board is "College OS Screen Board". All data is fictional and comes from a local database loaded with `db:seed` plus `db:seed-demo`. One extra past class was added so the teacher's roll sheet has something to show.

Each screen has four shots: `<screen>-390.png` (phone, light), `-1366.png` (laptop, light), `-390-dark.png` and `-1366-dark.png`. The phone light shots of the home screens are full page.

| Screen | What changed |
| --- | --- |
| student-home | Two attendance stat tiles: attendance this semester, and subjects below the planning target. The "At a glance" links are now spec stat tiles (icon tile, 22 px number, label). Fixed the "You're caught up" card, which drew white text on a white card. |
| teacher-home | The teaching hero is the one accent surface, with white primary and outlined secondary buttons. The four overview tiles move up under the hero. "Unpublished assignments" is replaced by "Classes to record attendance" (unpublished work is still listed under "What needs your attention"). |
| teacher-attendance | Each student row has initials, the name, and two 44 px round P and A toggles; P fills green and A fills red. Their accessible names are still "Present" and "Absent". The "Unmarked only" toggle is now an All / Unmarked segmented control with counts. The review note names up to three students who are not marked yet. |
| student-attendance | Unchanged in this pass. It is the timetable attendance section, shown for reference. |
| state-loading | Skeleton blocks shaped like the page, with screen-reader text and no spinner. Used by the student home. A site-wide `app/loading.tsx` was tried and removed: it made pages stream, so refused pages returned HTTP 200 instead of 404. |
| state-error | Icon tile, what failed, what is safe, and a "Try again" button (previously "Retry"; tests/release.e2e.ts updated to match). |
| state-empty | The not-found page as an empty state: one line about what is missing and one next step. |
| state-offline | `public/offline.html` with spec colours and a wifi-off icon. The service-worker cache moved to v2 so installed phones pick it up. |

Also fixed: the `sr-only` class was used in nine places but never defined, so text meant only for screen readers showed on screen. It is now defined in app/styles.css.

Not in this pass:
- The My bus card on the student home and the NEXUS Driver layouts. Those need Dot's transport reads, so they are requested from Dot in the ledger.
- A next-class hero with "Mark attendance" on the teacher home. It needs a next-session read for faculty and will follow.

Taken on 29 Nov (about 04:00 IST) on a clean local database: `db:seed` plus `db:seed-demo`, and one extra past class for the roll sheet. No automated tests had run on it, so there are no leftover test records. All four variants exist for every screen. The phone light shots of the two home screens are full page.

In the demo data Asha has one recorded class, marked absent, so her attendance tile reads 0.0%. This is the data, not a layout fault.

CI on cc/design-v2 after merging audit 55f10d0:
- migrate ×2 + seed, lint, typecheck and build passed;
- 202/202 PostgreSQL;
- Chromium: 83 passed, 13 skipped;
- transport phase: 2/2;
- tutor: 1/1.
