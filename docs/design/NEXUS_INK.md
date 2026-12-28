# NEXUS Ink (4 Dec 2026)

The design of record for NEXUS College OS. It replaces Living Geometry. Built on branch `claude/project-thread-ercldr`.

## Why this direction

Krishna's brief: the app looked the same after earlier passes, "messy and vague", "standard". He wants it premium and creative. The references below agree on three things, and NEXUS Ink is built on them.

1. **One thing carries weight, the rest goes quiet.** Linear's 2026 refresh: "not every element of the interface should carry equal visual weight", and "structure should be felt not seen"; it moved to a warmer, less saturated gray. NEXUS: warm paper and ink, hairlines instead of shadows, and one ink slab per home screen for the thing a person checks first.
2. **Hierarchy through type, not colour.** Apple's typography guidance: emphasise with "weight, size, and color", "minimize the number of typefaces", avoid light weights. NEXUS: very large display titles, bold figures, mono for times and labels; no weight below 400.
3. **Vary the sizes of the boxes.** Bento layouts rank content by box size and keep to a handful of boxes. NEXUS: Student Today is a 12-column bento with five boxes at most.

## The system

- **Colour.** Ink `#0C0C0E`, paper `#F2F1EC` (dark canvas `#0A0A0B`). One signal colour, the "volt" highlighter `#D4FF3F`, used only as a fill under ink text: the current page, the next class, the main action, live states. Status colours stay for status only, always with a word.
- **Signature motif.** The honeycomb from the NEXUS logo: a hex texture on every ink slab and the rail, hex avatars, hex bullets, hex timeline nodes.
- **Type.** Bricolage Grotesque for display, Instrument Serif italic for the greeting line, Geist for UI, Geist Mono for times, figures and labels, Noto Sans Kannada unchanged.
- **Shell.** Laptop: ink rail with the four main places, then the rest in short labelled groups (Daily, Learning, Campus life, Services, Office and insight, You), "Find a page" with Ctrl K, account at the foot. Phone: page name in the header, a floating ink dock with four places and More, and a grouped More sheet.
- **Shape and motion.** Panels 22 px, controls are pills, inputs 14 px with a volt focus halo. Content rises in with a short stagger; reduced motion is respected.

## Rules

- Volt is never text on paper, never a large background, never two volt elements fighting on one screen.
- One slab per screen.
- Every accessible name, route and test contract stays as it was; the design changes markup only where a layout needs it.

- **Home is one calm screen for every role** (28 December): one slab with what to do now, at most five lines that need the person, then closed groups
  and a search box. A new page goes into one group of `lib/workspace-menu.ts` (at most six groups a role), never onto the home. Charts, reports and
  long lists go on `/overview`.

## Sources

- Linear, "A calmer interface for a product in motion": https://linear.app/now/behind-the-latest-design-refresh
- Apple Human Interface Guidelines, Typography: https://developer.apple.com/design/human-interface-guidelines/typography
- freeCodeCamp, "Bento grids in web design": https://www.freecodecamp.org/news/bento-grids-in-web-design/
