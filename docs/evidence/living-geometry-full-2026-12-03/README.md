# Living Geometry, full pass, 3 Dec 2026 (branch design/living-geometry-full, not merged, not deployed)

Appearance only, on top of `claude/project-thread-eqa941` (a044e7d). Routes, navigation, permissions, data reads, PWA and sign-in are unchanged. The hexagon brand mark and `public/brand/*` are the shipped files. All data is fictional (`db:seed` plus `db:seed-demo`).

Sources: "NEXUS Living Geometry" (13 pages, LG below) and "Graphs, Visuals, Animation and Graphic Systems" (10 pages, GV below).

## What changed in markup

Display-only additions; no handler, query, route or permission changed.

- `data-art="orbital|weave|lattice"` on seven existing focus panels (student next class, teaching focus, three leadership focus panels, timetable next class, AURA ask panel, settings).
- `className="empty-state"` on 233 existing "No ... / Nothing ..." paragraphs. The words are unchanged.
- `StepFlow` (`app/experience/step-flow.tsx`, `aria-hidden`) under the existing status tags of a service request; it reads the request status the page already shows.
- `Sparkline` (`app/experience/sparkline.tsx`) on assessment history, drawn from the published marks that page already loads. It draws only when a course has two or more published results.
- `pathLength={1}` on the My Bus route polyline so the line can draw once.

## Checklist: Living Geometry reference

| Page | Item | Status | Notes |
| --- | --- | --- | --- |
| 2 | Graphite desktop rail, tinted current item with left bar | Done | First pass, kept. |
| 2 | 64 px header with breadcrumb and bordered search | Done | Laptop. Search hint still reads "( / )" because "/" is the shortcut the search really uses; "Ctrl K" stays on the rail's "Find a page" control. |
| 2 | Focus card with weave art | Done | Teaching focus, timetable next class, AURA ask panel. |
| 2 | Primary button with trailing arrow | Not done | Would add a glyph to button labels that tests and screen readers read; left as text buttons. |
| 2 | KPI tiles | Done | Mono tabular figures, hairline tiles, arrow on linked tiles. |
| 2 | Operations list with arrow rows | Partial | Rows take the new type, dividers and 44 px height; no arrow glyph added. |
| 2, 7 | Dashed empty state with drawing, title and line | Partial | Dashed frame and orbital drawing on 233 messages. Each keeps its single existing sentence; no new titles were written. |
| 3 | Colour roles, light and dark | Done | Canvas, surface, raised, ink, secondary text, border, accent, tint and the four status colours match the table. Deviation: the dark filled button stays #5F57EA so white text keeps AA contrast; #A5A0FF is used for accent text and lines. |
| 4 | Type scale (26/34 title, 20/28 section, 16/24 label, 15/23 body, 13/20 meta, 11/16 kicker, Kannada 17/28) | Done | Display 32/40 is used on sign-in. |
| 4 | Canvas inset 16/24/32, 4 px grid, card padding and radius, gaps | Done | |
| 4 | Rail width 232 to 248 | Done | Existing width kept. |
| 4 | Mobile 56 px top bar | Not done | The phone header holds the workspace name, appearance control, sign out and search on separate rows. Getting to 56 px means moving controls, which is navigation structure. Its colours, borders and type are updated. |
| 4 | Mobile dock, safe area, 44 px targets | Done | Existing dock restyled; layout tests assert 44 px. |
| 4 | Buttons 44, fields 48, driver 64 | Done | 52 px "large" has no existing use. |
| 4, 5 | Icons 16/20/24 at 1.75 to 2 px | Not done | Existing icon set left as drawn; not audited stroke by stroke. |
| 5 | Orbital field | Done | Sign-in, student next class, error and not-found screens, empty states. |
| 5 | Continuity weave | Done | Focus cards, AURA, student AURA band. |
| 5 | Modular lattice | Done | Rail foot, leadership focus panels, settings. |
| 6 | Primary, secondary, ghost, destructive, disabled buttons | Done | |
| 6 | Hover tint, press 0.98 at 100 ms | Done | |
| 6 | Focus 2 px outline with halo | Done | |
| 6 | Pending keeps width, spinner and text | Partial | Styled for forms that already set `aria-busy` (`app/forms.tsx`). Forms that do not report a pending state are unchanged. |
| 6 | Fields 48 px, labels above, errors below | Done | Order was already so; height and borders updated. |
| 6 | Underline tabs | Partial | Existing status tabs and segmented controls keep their pill shape with the new colours and timing. |
| 7 | Status tags with marks | Partial | Marks on attention, complete and neutral tones, which are the tones the tag markup carries. Error and notice use colour and words only. |
| 7 | Table style | Done | Plain header, hairlines, 44 px rows, tabular figures. |
| 8 | Progress ring with numerator and denominator | Done | Attendance rings. |
| 8 | Stacked bars | Done | Segmented bars, status breakdowns, assignment progress. |
| 8 | Line chart | Partial | Sparkline on assessment history only. No other page holds an ordered series. |
| 8 | Area chart, grouped bars | Not done | No page reads data shaped for them; adding them needs new queries or invented figures. |
| 8 | Timeline | Done | Class timeline, bus stop rail, request step flow. |
| 8 | Chart grammar: 2 px stroke, 6 to 10 px corners, 12 to 13 px labels, tabular figures | Done | |
| 9, 10 | Press 100, reveal 240, sheet 260, drawer 260, toggle 180, skeleton 900, spinner 900 | Done | As tokens in `app/tokens.css`. |
| 9, 10 | Selected marker 200, popover 180 | Partial | Colour transitions use these timings. The marker does not glide between items because each item is a separate link that navigates. |
| 9, 10 | Success trace 500 max, status pulse 600 once | Done | Saved-message tick; current step in the request flow. |
| 9, 10 | Brand morph 500 once (optional) | Not done | Optional; the shipped mark is kept as is. |
| 9, 10 | Never delay navigation, opacity and transform only, reduced motion | Done | All travel, drawing and shimmer sit inside `prefers-reduced-motion: no-preference`. Chart draws also animate stroke offset and clip, which do not move layout. |
| 11 | Student Today | Done | |
| 11 | Faculty workspace | Done | Teaching focus is now a light card with weave; rows 44 to 52 px. No art inside assessment forms. |
| 11 | Admin, HOD, principal | Done | Lattice focus panel, KPI strip, muted dividers. |
| 11 | Timetable | Done | Soft tints by class state, times always shown, list on phones, day strip marks. |
| 11 | Courses and assignments | Partial | Inherit type, tags, bars, tables and empty states; no page-specific layout work. |
| 11 | Attendance and examinations | Partial | Roll sheet (first pass) and rings done; examination pages inherit shared styles only. |
| 12 | Transport, My Bus | Partial | Route line and markers, 48 px ETA, time pill, status badge, route draw and one stop pulse. The seeded student has no route, so the rider view was checked through the transport test phase, not in the screenshots here. |
| 12 | Driver | Done | 64 px controls, Kannada 17/28, all animation switched off. |
| 12 | AURA | Done | Weave behind the ask panel only. |
| 12 | CLUBVERSE and opportunities | Partial | Shared styles and empty states only. |
| 12 | Requests, notices, notifications | Partial | Request step flow done; notices and notifications inherit shared styles. |
| 12 | Sign-in, settings, install | Done | Orbital on sign-in, lattice on settings, install banner restyled. No PWA or sign-in behaviour changed. |
| 13 | Release gates | See Checks | 320 px was not run separately. |

## Checklist: Graphs, Visuals, Animation and Graphic Systems

| Item | Status | Notes |
| --- | --- | --- |
| Line with milestone | Partial | Sparkline with end marker on assessment history. |
| Grouped bars | Not done | No grouped series on any page. |
| Donut or radial | Done | Attendance ring. |
| Heatmap or timetable blocks | Partial | Timetable blocks tinted by state; day strip mark grows with the class count already in the markup. No true heat grid, because the page has no per-hour density data. |
| Sparkline with KPI | Partial | Sparkline sits with the course totals on assessment history. Home and leadership KPI tiles have no history behind them, so they stay as figures. |
| Route map with ETA pill, stop timeline | Done | Existing map and stop rail restyled. |
| Path-draw reveal, stop pulse | Done | 600 ms draw, one pulse. |
| Driver oversized ticks and 64 px controls | Done | |
| Driver checklist tick stroke draw | Not done | The Living Geometry reference asks for no decorative animation on driver screens; that rule was followed. |
| Course tile | Partial | Inherits tokens. |
| Attendance ring | Done | |
| Deadline stack chips | Partial | Existing deadline tags restyled; not stacked. |
| Timetable blocks by type | Partial | Tinted by state (scheduled, conducted, draft, cancelled, live). Class type is not in the page data. |
| Service request flow | Done | Submitted, In progress, Resolved or Declined. |
| Network graphic | Not done | No relationship data to draw. |
| Restrained empty-state illustration | Done | |
| Art usage map, one dominant and one accent family per page | Done | Rail lattice counts as chrome. The topographic corner appears only on pages with no other art. |
| Topographic lines on corners and sheet headers | Done | |
| Button 100 to 120 ms, toggle 160 to 180, tab 180 to 220, sheet and dialog 240 to 280, chart 350 to 650 | Done | |
| Tab indicator glide | Not done | Tabs are links that load a page; there is no shared indicator to move. |
| Hover 140 to 160 ms, desktop only | Partial | 150 ms. Not limited to hover-capable devices. |
| One easing family, no overshoot | Done | |
| Reduced motion removes travel and shimmer | Done | |
| Student Today: card fades in, small graph counts up | Partial | Art fades in and the ring draws. Numbers do not count up; that would replace real figures with script-driven text. |
| Assignments: status chip morphs colour | Not done | Status changes arrive with a page load, so there is no in-place change to animate. |
| Attendance: radial draws, marker lands | Done | |
| AURA: orbital or spark accent on ask | Partial | Weave behind the ask panel; no animation on ask. |
| Service requests: step flow highlights next stage | Done | |
| Notices: unread dot fades, panel expands | Partial | Existing inbox arrival animation kept; disclosure panels reveal in 200 ms. |
| Timetable: day change crossfade | Done | 200 ms fade with 8 px rise on the day list. |
| Transport: route draw and stop pulse | Done | |
| Dialog 0.97 to 1 with fade, More sheet rises | Done | |
| Charts reveal left to right | Done | |
| Do not animate list items, long tables, form fields, all page loads, dense reports | Done | |
| Chart palette (indigo, soft indigo, graphite, success, warning, alert) | Done | `--chart-*` tokens. |
| Strokes: chart 2 to 3 px, card radius 12 to 16, chart corner 6 to 8, focus ring 3 | Done | Map route stroke keeps its existing width in map units. |

## Screenshots

`compare/<screen>.jpg`: the reference page, then before and after at 1440 px and 390 px, light on the top row and dark below. "Before" is the deployed branch at 0340307; both sets use the same fictional data. Phone shots are the first screen; laptop shots are the top of the page.

Screens: sign-in; student home, timetable, AURA, transport, notices, requests, CLUBVERSE, opportunities, examinations, assessment history, settings; faculty home, my work, evaluation queue; HOD home; admin home, administration, requests, audit; principal home.

## Checks (local, Node 22.23.5; the project asks for Node 24)

One run on the final code, on a freshly created database (`db:migrate` twice, `db:seed`):

- lint, typecheck, build: passed.
- `npm test`: 761 of 761 passed.
- Browser suite (production build): 259 passed, 22 skipped, 0 failed. Includes the 390, 1366 and 1920 px layout, overflow, focus and 44 px target tests.
- Transport phase (development server, fictional settings): 13 passed, 1 skipped (WebKit iPhone).
- Tutor config: 1 of 1 passed.

Two things found and fixed on the way:

- The new chart, motion and type tokens were first written inside a media block, so they did not apply and the development server rejected the stylesheet. They now sit in their own `:root` rule.
- Transport-phase runs failed while the development cache (`.next/dev`) still held that broken stylesheet; the sign-in page reloaded in a loop. With the cache cleared the phase passes from a cold start, twice in a row. `tests/transport-design-v2.e2e.ts` clicks "Stops" about as soon as the page becomes interactive after a reload (measured: interactive about 480 ms after the reload began), so it is sensitive to development-server state on any branch.

A local test run rewrites about 170 older evidence images under `docs/evidence`. Those rewrites are not part of this branch; one commit that picked them up is followed by a commit restoring them.

## Not done or not verified

- Items marked "Not done" or "Partial" in the two tables above.
- 320 px width, real devices, WCAG contrast measured per colour pair, Kannada screens other than the driver console in tests.
- No hosted deployment, no merge, no pull request, no user validation.
