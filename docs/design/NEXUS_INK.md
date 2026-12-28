# NEXUS Ink (4 Dec 2026)

The design of record for NEXUS College OS. It replaces Living Geometry. Built on branch `claude/project-thread-ercldr`.

## Why this direction

Krishna's brief: the app looked the same after earlier passes, "messy and vague", "standard". He wants it premium and creative. The references below agree on three things, and NEXUS Ink is built on them.

1. **One thing carries weight, the rest goes quiet.** Linear's 2026 refresh: "not every element of the interface should carry equal visual weight", and "structure should be felt not seen"; it moved to a warmer, less saturated gray. NEXUS: warm paper and ink, hairlines instead of shadows, and one ink slab per home screen for the thing a person checks first.
2. **Hierarchy through type, not colour.** Apple's typography guidance: emphasise with "weight, size, and color", "minimize the number of typefaces", avoid light weights. NEXUS: very large display titles, bold figures; no weight below 400.
3. **Vary the sizes of the boxes.** Bento layouts rank content by box size and keep to a handful of boxes. NEXUS: Student Today is a 12-column bento with five boxes at most.

## The system

- **Black, paper and one lime button.** Ink `#0C0C0E`, paper `#F2F1EC` (dark canvas `#0A0A0B`). Lime (`--volt`) marks the page's one main action and nothing else: not the menu, not a status, not a count.
- **Nine colours of college life** (28 December). Each part of the college has one colour family, chosen in `lib/areas.ts` and set in `app/tokens.css` by `data-area`: classes sky, attendance
  mint, marks lavender, exams rose, bus apricot, money teal, notices gold, clubs fuchsia, help cyan. People, reports and settings are steel; Today is paper with a wash of three.
  `Chrome` puts the area on the page. Everything below it reads four names: `--area-solid` (the bright tile under a black icon), `--area-tint` (backgrounds), `--area-text` (words and icons on
  a tint) and `--area-strong` (bars, lines, the first chart colour). The tile is bright only for the place you are in; elsewhere the icon is quiet.
- **A subject keeps its own colour** on every page: `subjectHue(name)` with `data-hue`, always beside the name (`.nx-subject`, the timetable's blocks and rows).
- **Status colours** stay for status only, always with a word. A count waiting is `--badge`.
- **Two typefaces.** Geist for everything that is read, Bricolage Grotesque for headlines and big figures, with one letter spacing (`--track-display`). Noto Sans Kannada loads only for Kannada. The
  signature line is a light greeting and a heavy name in the same face. No capitals-only labels.
- **Shell.** Top bar at every width: the college, search, help, and the person's own menu (profile, settings, help, language, appearance, Sign out). The page's name takes the college's place once
  the headline has scrolled away. Laptop: ink rail. Phone: a floating ink dock, with the page running out into the paper just above it.
- **Page header** (`app/page-header.tsx`): tile, name, one line of context, at most a few links. A way back only where the menu does not already offer it.
- **Signature motif.** The honeycomb of the NEXUS logo on the ink slab, hex timeline nodes.
- **Shape and motion.** Panels 22 px, controls are pills, inputs 14 px. Things arrive once in 200 to 300 ms with a 6 px move and answer a press by shrinking a little; nothing moves with reduced motion.

## Rules

- Lime is never text on paper and never a large background. A page with several equal actions has no lime button at all.
- New colours go into `app/tokens.css` and into `tests/contrast.test.ts`. A new page needs a line in `lib/areas.ts` only if it opens a new part of the college.
- One slab per screen.
- Every accessible name, route and test contract stays as it was; the design changes markup only where a layout needs it.

- **Home is one calm screen for every role** (28 December): one slab with what to do now, at most five lines that need the person, then closed groups
  and a search box. A new page goes into one group of `lib/workspace-menu.ts` (at most six groups a role), never onto the home. Charts, reports and
  long lists go on `/overview`.

## Sources

- Linear, "A calmer interface for a product in motion": https://linear.app/now/behind-the-latest-design-refresh
- Apple Human Interface Guidelines, Typography: https://developer.apple.com/design/human-interface-guidelines/typography
- freeCodeCamp, "Bento grids in web design": https://www.freecodecamp.org/news/bento-grids-in-web-design/
