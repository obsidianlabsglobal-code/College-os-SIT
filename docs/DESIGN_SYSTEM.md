# NEXUS campus workspace

> **Current design: [NEXUS Ink](design/NEXUS_INK.md) (4 Dec 2026).** Sections below on Living Geometry and earlier layers are history.

Use the semantic tokens in `app/tokens.css`. Body text, controls and comparison metrics use the UI sans stack and tabular numbers. Headings use a bold UI sans rather than a separate serif. Font stacks include Kannada fallbacks and use locally available fonts. Near-white, cool gray and blue establish the hierarchy, with restrained accents for different states. Every status has a text label.

The shared shell exposes institution, workspace, account controls and appearance. Appearance supports System, Light and Dark, with a validated cookie read on the server. It has no effect on authorization. Keep independently important records, such as the next class and next coursework deadline, visible side by side or stacked on a phone. Show the source and link directly to the record. Keep longer lists and secondary work below the first decision. Reuse the timeline, metric links, native forms and dialog components for these patterns.

At narrow widths the menu shows up to four primary routes and a More button for remaining authorized destinations. Dialogs retain native modal semantics and visible close controls. The timetable includes a chronological text list alongside its visual grid. Empty states distinguish missing records from a measured zero.

See the [founder-selected Sites direction](NEXUS_SITES_DIRECTION.md), [route map](INFORMATION_ARCHITECTURE.md), [motion rules](MOTION_SPEC.md) and [browser evidence](evidence/living-atmosphere/README.md).

## Text sizes, contrast and titles (28 Dec 2026)

- **Eight text sizes**, all in `app/tokens.css` and nothing else: `--text-xs` 12 px, `sm` 14, `base` 15, `md` 16 (fields), `lg` 18, `xl` 24, `title` 28 to 40 and `hero` 40 to 72 (both follow
  the screen width). Never write a size by hand; `tests/text-sizes.test.ts` fails if one appears. Text inside a chart's `viewBox` uses the same names, so draw charts about 320 to 360 units
  wide for a phone, or let a wider one scroll.
- **Contrast.** `tests/contrast.test.ts` works out every colour pair from the tokens: 4.5 for text, 3 for controls, focus and chart marks, light and dark. When a pair fails, move the
  lightness and keep the hue. Text on an apricot fill is `--volt-ink`; on the other filled families `--on-status`.
- **One colour, one meaning.** A page, its place in the menu and every line that opens it share the colour of their part of the college (`lib/areas.ts`, `data-area`). A subject has one colour
  everywhere (`subjectHue`, `data-hue`); rose is not among them, it belongs to exams. A clash is the red of a warning with stripes and "!".
- **On the ink slab** everything takes the dark side of its colours, in both themes. A colour that differs between light and dark is declared in the first block of `app/tokens.css`, which
  covers the page and the slab.
- **First frame.** Parts of a page may move in but never start see-through (`tests/first-paint.test.ts`).
- **The strip of the day** (`lib/home-day.ts`) runs from eight to five and stretches for earlier or later classes. The present moment is marked above it, never on a name; a phone shows it
  from two classes on.
- **Titles.** Every page exports `metadata` with a short title; the layout adds "· College OS". Never a person's name (`tests/page-titles.test.ts`).
- **Loading.** A page checks who asks, draws the menu and its title, then sends its records inside `Framed` with a `PageFrame` in the page's shape (`app/skeleton.tsx`). Do not add a
  `loading.tsx`: it would answer 200 to someone who must get "not found".
- **A shape for each main page.** Type, spacing and colours are shared; the form is not. Timetable is a day drawn as a line, each class a block as tall as it is long
  (`SlotList line`); My academics starts with a ring for each subject; Examinations with a ticket that counts the days (`app/exams/ticket.tsx`); Notices is a page to read, without
  boxes; My bus is one line of stops with the time as the largest words; fees say what is left. A thing is shown once on a screen.
- **Nothing here yet.** `empty-state` is one short line with the page's icon and, where there is one, the next step. Never a large box.
- **A full day.** `tests/support/full-day.ts` makes a college with a long name, six classes, long names and a class of 62 for the pictures, the colour check and the check with letters twice as large.
- **Long pages.** An index of small views (`/admin`) or closed parts (`/overview`, `app/overview/fold.tsx`). A link with #… opens the part that holds it.

## Living Geometry, full pass (3 Dec 2026, branch design/living-geometry-full, not merged)

Extends the layer below to both founder references. Appearance only. Per-item status: `docs/evidence/living-geometry-full-2026-12-03/README.md`.

- **Art families.** A surface names one family with `data-art="orbital|weave|lattice"`; the drawing sits on its trailing edge behind the text. Orbital: sign-in, student next class, state screens, empty states. Weave: focus cards, AURA. Lattice: rail, leadership focus panels, settings. A topographic corner appears on `.app-main` only when the page has no `data-art`. One dominant and one accent family per page. No art in forms, tables or the driver console.
- **Empty states.** `class="empty-state"` on the existing sentence gives a dashed frame and a small orbital drawing.
- **Data graphics.** `--chart-1..3`, `--chart-success`, `--chart-warning`, `--chart-alert`, `--chart-track`, `--chart-grid`. Rings and bars use a quiet track, 6 px corners and tabular figures. `Sparkline` takes ratios the page already holds and draws nothing for fewer than two points. `StepFlow` is `aria-hidden` and paints its labels with CSS so status words are not duplicated for assistive technology or tests.
- **Charts are only drawn from data a page already reads.** No query was added for a graphic.
- **Type and layout tokens.** `--header-height` (the text names of that time were replaced on 28 Dec 2026, see above).

## Living Geometry layer (3 Dec 2026, branch design/living-geometry, not merged)

A visual layer over Design v1 and v2. It changes appearance only.

- **How it is applied.** Token names in `app/tokens.css` keep their meaning and get new values. A block headed "Living Geometry" is appended to `app/styles.css` and to the student home, roll sheet and leadership board CSS modules. No class, route, test id or accessible name changes. The only markup change is a display-only `data-state` on class timeline rows (recorded, ended, live, upcoming).
- **Colour.** Canvas `#F5F4F1` / `#0D1017`, surface `#FFFFFF` / `#141821`, ink `#171922` / `#F3F4FA`. `--accent` (`#4B43D3` / `#5F57EA`) is for fills only; text and icons on a surface use `--accent-text` (`#4038C4` / `#A5A0FF`). Text on a status fill uses `--on-status`.
- **Shape.** Radii: tag 6, control 10, panel 14, focus card 20, sheet 24 px. Surfaces use a hairline border and a low shadow.
- **Type.** Variable Inter with optical size for headings; JetBrains Mono for times and leadership figures; Noto Sans Kannada unchanged.
- **Shell.** Laptop: graphite rail with the current page filled and marked by an indigo bar, lattice art at its foot. Phone: an edge-attached blurred bar; the current page has a tinted pill behind its icon. The AURA link is no longer raised; it stays in the same position with the same target size.
- **Art.** `public/art/orbital.svg` on the one focus card per page, `weave.svg` on the AURA panel, `lattice.svg` in the rail. Decorative, never behind body text.
- **Brand.** The hexagon mark from `app/experience/brand.tsx` and `public/brand/` is used as shipped.
- **Kept contracts.** 44 px touch targets (controls are 44 px high, down from 48), visible 2 px focus ring with a halo, all motion behind `prefers-reduced-motion: no-preference`, no horizontal overflow at 390 px.
- **Not done.** Pages other than the shell, student home, roll sheet and principal home only inherit the tokens and shared components; they have not been reviewed screen by screen.
