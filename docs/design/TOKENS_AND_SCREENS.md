# College OS design tokens and screen spec

Copied on 29 Nov 2026 from the Claude Docs page "College OS design tokens and screen spec for Claude Code" (28 Nov 2026, NEXUS College OS, Dec 2 demo), so every coder can read it without Krishna's sign-in. The screen board it refers to is `docs/design/screen-board.html`: open it in a browser and use the Light / Dark switch. The text below is the source unchanged, apart from this note and the markdown formatting.

Where the app already implements these tokens: `app/tokens.css` (the spec's `--color-*` names alias the app's names) and `app/styles.css` (component layer, design v1 and v2).

This is the styling-only change for Claude Code to apply after the Dec 2 build freeze. It changes colours, type, spacing, radius and shadows. It must not change markup structure, routes, data or test IDs, so the 72 passing browser tests stay green. Figma file: College OS · NEXUS Design System v1 (private, in Krishna's drafts).

## 1. Principles

- **Light theme is the default.** Students use cheap Android phones outdoors in Mysuru sun. Dark theme is a full second theme, switched by `prefers-color-scheme` plus a manual toggle.
- **Every text pair passes WCAG AA (4.5:1), checked.** Lowest pair in light: tertiary text on canvas at 5.5:1. Lowest in dark: danger text on danger subtle at 6.3:1.
- **One accent.** Indigo `#4F46E5` is the only brand colour. Green, amber and red mean bus state only, never decoration.
- **Colour is never the only signal.** Every status has a word and a dot or icon.
- **Glass only on floating chrome:** the tab bar, map overlays and the route pill. Never on content cards.
- **8 pt grid.** All spacing is 4, 8, 12, 16, 20, 24, 32, 40, 48 or 64 px.
- **Kannada is first class.** Noto Sans Kannada with taller line heights (1.6) so vowel signs never clip.

## 2. CSS variables

Paste into `app/globals.css` (or the existing tokens file). Names match the Figma variables one to one.

```css
:root {
  /* surfaces */
  --color-bg-canvas: #F7F8FA;
  --color-bg-surface: #FFFFFF;
  --color-bg-raised: #FFFFFF;
  --color-bg-sunken: #F1F3F6;
  --color-bg-inverse: #101828;
  /* borders */
  --color-border-subtle: #E4E7EC;
  --color-border-default: #D0D5DD;
  --color-border-focus: #4F46E5;
  /* text */
  --color-text-primary: #101828;
  --color-text-secondary: #475467;
  --color-text-tertiary: #5B6577;
  --color-text-on-accent: #FFFFFF;
  --color-text-on-warning: #101828;
  --color-text-inverse: #FFFFFF;
  /* accent */
  --color-accent-solid: #4F46E5;
  --color-accent-pressed: #4338CA;
  --color-accent-subtle: #EEF0FF;
  --color-accent-text: #4338CA;
  /* status */
  --color-success-solid: #067647;
  --color-success-subtle: #ECFDF3;
  --color-success-text: #067647;
  --color-warning-solid: #F79009;
  --color-warning-subtle: #FFFAEB;
  --color-warning-text: #B54708;
  --color-danger-solid: #D92D20;
  --color-danger-subtle: #FEF3F2;
  --color-danger-text: #B42318;
  --color-info-subtle: #EFF8FF;
  --color-info-text: #175CD3;
  /* glass and overlay */
  --color-glass-fill: rgba(255, 255, 255, 0.80);
  --color-glass-stroke: rgba(255, 255, 255, 0.90);
  --color-overlay-scrim: rgba(16, 24, 40, 0.48);

  /* spacing (8 pt grid) */
  --space-1: 4px;  --space-2: 8px;  --space-3: 12px; --space-4: 16px;
  --space-5: 20px; --space-6: 24px; --space-8: 32px; --space-10: 40px;
  --space-12: 48px; --space-16: 64px;
  /* radius */
  --radius-sm: 8px; --radius-md: 12px; --radius-lg: 16px; --radius-xl: 24px; --radius-sheet: 28px; --radius-full: 999px;
  /* touch targets */
  --size-touch: 48px; --size-driver-touch: 64px;
  /* elevation */
  --shadow-1: 0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.08);
  --shadow-2: 0 2px 4px -2px rgba(16,24,40,.06), 0 6px 16px -4px rgba(16,24,40,.10);
  --shadow-3: 0 4px 8px -4px rgba(16,24,40,.06), 0 16px 32px -8px rgba(16,24,40,.16);
  --ring-focus: 0 0 0 4px rgba(79,70,229,.32);
  --blur-glass: 24px;
  /* type */
  --font-sans: 'Inter', 'Noto Sans Kannada', system-ui, sans-serif;
  --font-kannada: 'Noto Sans Kannada', 'Inter', sans-serif;
  --font-mono: 'JetBrains Mono', ui-monospace, monospace;
}

[data-theme='dark'] {
  --color-bg-canvas: #090B10;
  --color-bg-surface: #0E1117;
  --color-bg-raised: #141821;
  --color-bg-sunken: #1B202B;
  --color-bg-inverse: #FFFFFF;
  --color-border-subtle: #262C39;
  --color-border-default: #353C4C;
  --color-border-focus: #8590FF;
  --color-text-primary: #FFFFFF;
  --color-text-secondary: #D0D5DD;
  --color-text-tertiary: #98A2B3;
  --color-text-on-accent: #090B10;
  --color-text-on-warning: #090B10;
  --color-text-inverse: #101828;
  --color-accent-solid: #8590FF;
  --color-accent-pressed: #A5AEFF;
  --color-accent-subtle: #1A1745;
  --color-accent-text: #A5AEFF;
  --color-success-solid: #47CD89;
  --color-success-subtle: #0A2A1B;
  --color-success-text: #47CD89;
  --color-warning-solid: #FEC84B;
  --color-warning-subtle: #2E1E06;
  --color-warning-text: #FEC84B;
  --color-danger-solid: #F97066;
  --color-danger-subtle: #2E1110;
  --color-danger-text: #F97066;
  --color-info-subtle: #0B2142;
  --color-info-text: #53B1FD;
  --color-glass-fill: rgba(20, 24, 33, 0.72);
  --color-glass-stroke: rgba(255, 255, 255, 0.08);
  --color-overlay-scrim: rgba(0, 0, 0, 0.64);
  --shadow-1: 0 1px 2px rgba(0,0,0,.40);
  --shadow-2: 0 6px 16px -4px rgba(0,0,0,.50);
  --shadow-3: 0 16px 32px -8px rgba(0,0,0,.60);
  --ring-focus: 0 0 0 4px rgba(133,144,255,.36);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) { /* copy the [data-theme='dark'] block here */ }
}
```

Fonts: load Inter (400, 500, 600), Noto Sans Kannada (400, 500, 600, 700) and JetBrains Mono (500) with `next/font/google`, `display: 'swap'`, and subset Kannada only on routes that show it (driver app, notices).

## 3. Tailwind theme

If the project uses Tailwind, extend the theme so classes read the variables. Existing class names keep working.

```js
// tailwind.config.js (theme.extend)
colors: {
  canvas: 'var(--color-bg-canvas)', surface: 'var(--color-bg-surface)', raised: 'var(--color-bg-raised)', sunken: 'var(--color-bg-sunken)',
  line: { subtle: 'var(--color-border-subtle)', DEFAULT: 'var(--color-border-default)', focus: 'var(--color-border-focus)' },
  ink: { DEFAULT: 'var(--color-text-primary)', 2: 'var(--color-text-secondary)', 3: 'var(--color-text-tertiary)', 'on-accent': 'var(--color-text-on-accent)' },
  accent: { DEFAULT: 'var(--color-accent-solid)', pressed: 'var(--color-accent-pressed)', subtle: 'var(--color-accent-subtle)', text: 'var(--color-accent-text)' },
  success: { DEFAULT: 'var(--color-success-solid)', subtle: 'var(--color-success-subtle)', text: 'var(--color-success-text)' },
  warning: { DEFAULT: 'var(--color-warning-solid)', subtle: 'var(--color-warning-subtle)', text: 'var(--color-warning-text)' },
  danger: { DEFAULT: 'var(--color-danger-solid)', subtle: 'var(--color-danger-subtle)', text: 'var(--color-danger-text)' },
  info: { subtle: 'var(--color-info-subtle)', text: 'var(--color-info-text)' },
  glass: 'var(--color-glass-fill)',
},
borderRadius: { sm: '8px', md: '12px', lg: '16px', xl: '24px', sheet: '28px' },
boxShadow: { 1: 'var(--shadow-1)', 2: 'var(--shadow-2)', 3: 'var(--shadow-3)', focus: 'var(--ring-focus)' },
fontFamily: { sans: ['var(--font-sans)'], kn: ['var(--font-kannada)'], mono: ['var(--font-mono)'] },
fontSize: {
  eta: ['44px', { lineHeight: '48px', letterSpacing: '-0.02em', fontWeight: '600' }],
  'title-l': ['28px', { lineHeight: '34px', letterSpacing: '-0.015em', fontWeight: '600' }],
  'title-m': ['22px', { lineHeight: '28px', letterSpacing: '-0.01em', fontWeight: '600' }],
  'title-s': ['18px', { lineHeight: '24px', letterSpacing: '-0.005em', fontWeight: '600' }],
  'body-l': ['17px', '26px'], body: ['16px', '24px'], callout: ['14px', '20px'], caption: ['12px', { lineHeight: '16px', letterSpacing: '0.01em', fontWeight: '500' }],
  'kn-title': ['24px', '36px'], 'kn-body': ['17px', '28px'], 'kn-button': ['22px', { lineHeight: '32px', fontWeight: '700' }], 'kn-caption': ['14px', '22px'],
},
```

## 4. Type scale

| Style | Font | Size / line | Use |
| --- | --- | --- | --- |
| Display ETA | Inter 600 | 44 / 48, -2% | The minutes number on My bus only |
| Title L | Inter 600 | 28 / 34, -1.5% | Screen titles, breakdown headline |
| Title M | Inter 600 | 22 / 28 | Section titles, stat values |
| Title S | Inter 600 | 18 / 24 | Inline top bar title |
| Body M | Inter 400 / 500 | 16 / 24 | All body text. Nothing smaller for reading. |
| Callout | Inter 400 / 500 | 14 / 20 | Secondary lines, chips |
| Caption | Inter 500 | 12 / 16 | Tab labels, map chips only |
| Mono | JetBrains Mono 500 | 14 / 20 | Bus registration, USN, codes |
| Kannada Title | Noto Sans Kannada 600 | 24 / 36 | Driver screen headings |
| Kannada Body | Noto Sans Kannada 400 / 500 | 17 / 28 | Notices, checklist |
| Kannada Button XL | Noto Sans Kannada 700 | 22 / 32 | Driver buttons |

Use `font-variant-numeric: tabular-nums` on every time, ETA and percentage so numbers do not jump as they update.

## 5. Components

- **Button.** M is 48 px tall, `radius-md`, 20 px side padding, 8 px gap, 16 px semibold label. S is 36 px, only inside dense rows. Primary = accent fill, Secondary = surface fill with 1 px default border, Ghost = accent text, Danger = danger fill. One Primary per screen. Pressed state: `accent-pressed` and `transform: scale(0.98)`.
- **Driver button.** Full width, minimum 64 px (72 px with the English caption), `radius-lg`, 28 px icon, Kannada label over a 12 px English caption. Tones: Primary, Success, Warning (dark text via `--color-text-on-warning`), Danger, Neutral (2 px border). While the bus is moving, every driver button except SOS gets `disabled` plus a lock icon.
- **Status chip.** 28 px pill, 12 px side padding, 8 px dot plus a word. On time = success, Delayed = warning, Breakdown = danger, Boarding = accent, Info = info, Neutral = sunken.
- **Banner.** Subtle tone fill, `radius-lg`, 16 px padding, 32 px white icon tile, title in tone text colour (semibold), body in secondary, optional Kannada line in Kannada Caption. Order of copy: what happened, what to do, apology if we caused it.
- **Install banner.** Raised surface, `shadow-2`, 1 px subtle border, small Primary "Install" button. Show once, after the second visit, never on My bus during a disruption.
- **List row.** 64 px minimum, 16 px insets, 40 px leading tile (`radius-md`, accent subtle), bottom hairline in `border-subtle`, optional value and chevron.
- **Search field.** 48 px, sunken fill, 20 px search icon, a `/` key hint on laptops. Focus: surface fill, 2 px accent border, `ring-focus`.
- **Segmented control.** Sunken track with 3 px inset, selected segment on raised fill with `shadow-1`.
- **Tab bar.** Floating, 16 px from the sides and bottom, 64 px tall, `radius-xl`, glass fill, glass stroke, `backdrop-filter: blur(24px) saturate(180%)`, `shadow-2`. Active tab: accent text plus an accent-subtle pill behind icon and label. Add `padding-bottom: env(safe-area-inset-bottom)` to the page so content clears it.
- **Stop row (timeline).** 56 px row, 28 px rail with a 2 px line. Nodes: passed = 10 px accent dot at 45% opacity, bus = 28 px accent circle with a white bus icon and focus ring, your stop = 18 px ring with a 4 px accent border, upcoming = 12 px hollow dot. Hide the line above the first row and below the last.
- **Map.** Muted tile style (MapLibre or Leaflet with a light Carto/OSM style), route polyline 6 px accent on an 11 px surface casing, bus marker 40 px with a 3 px surface ring and `shadow-3`, your stop 22 px ring. Keep the "© OpenStreetMap contributors" credit visible, it is a licence requirement.
- **Attendance row.** 72 px, avatar, name, USN, two 44 px circular P and A toggles. Present fills success, Absent fills danger. Optional warning line "Bus 3 late · excused" with a clock icon.
- **Check row (driver).** Whole row is the target, 72 px, 32 px checkbox. Done: success border 2 px and filled box with a white check.
- **Stat tile.** Half width, 16 px padding, `radius-lg`, `shadow-1`, icon, value in Title M, label in Callout.

## 6. Screens designed in Figma

**Student · My bus (390 x 844), three states.** Full-bleed map (340 px) behind the status bar with a top fade. Floating glass route pill ("Bus 3 · Morning route") and a glass bell button. A bottom sheet starts at y 316 with a 28 px top radius, `shadow-3` and a grabber. Inside the sheet, top to bottom: status chip and bus registration; the ETA as "6 min" (44 px number, 24 px unit in secondary); "Arrives at Hebbal Bus Stand at 8:21" with the time in semibold; a three-row timeline (bus, your stop, college); "Scan to board" as a Secondary button with the hint "Scanning opens when Bus 3 reaches your stop".

- **Delayed:** amber bus marker with a clock icon, chip "Delayed 12 min", ETA "18 min", subline "Now 8:33 at Hebbal Bus Stand, was 8:21" with the old time struck through, a warning banner (puncture, stay at your stop, late mark excused) with a Kannada line, and a two-row timeline.
- **Breakdown:** the route goes grey, a red wrench marker shows Bus 3, a pulsing accent marker shows Bus 5 coming. The ETA is replaced by "Bus 5 is coming for you" (Title L), "Pickup at Hebbal Bus Stand by 8:40", a danger banner with an apology and the attendance excuse, and "Call transport desk" as a Secondary button.

## 7. Screens still to draw

Figma's free Starter plan stopped the build after the My bus screens (it allows 20 tool calls a month). These are specified here and in the components above, and can be drawn the moment Figma allows more calls:

- **NEXUS Driver · Pre-trip (Kannada).** Title "ಪ್ರಯಾಣದ ಮೊದಲು ಪರಿಶೀಲನೆ" (Kannada Title), progress "4 / 6", six Check rows (tyres, brakes, lights, fuel, first-aid kit, door), then a full-width Success driver button "ಪ್ರಯಾಣ ಪ್ರಾರಂಭಿಸಿ / Start trip" that stays disabled until all six are done.
- **NEXUS Driver · On trip (Kannada).** Big next-stop card (stop name in Kannada Title, ETA in Display), a slim "Moving · controls locked" bar with a lock icon, then driver buttons: Delay notice (Warning), Breakdown (Warning), Show door QR (Primary), End trip (Neutral), and SOS (Danger) pinned at the bottom, the only one live while moving. Long-press SOS for 2 seconds to confirm.
- **Home · Student.** Large title "Good morning, Asha", the live bus card (mini map, chip, ETA) as the first card, two Stat tiles (attendance 92%, classes at risk), today's timetable as List rows, and the Install banner after the second visit.
- **Home · Teacher.** Large title, "Next class · Power Electronics · Room 204 · 9:00" card with a Primary "Mark attendance" button, two Stat tiles (classes today, pending approvals), and a "Bus delays this morning" banner listing affected students.
- **Attendance · Teacher marking.** Inline top bar, class and period header, Segmented control (All / Bus late), a sticky "Mark all present" Secondary button, Attendance rows, and a sticky Primary "Submit 62 of 64" button.
- **Attendance · Student view.** Overall 92% in Display, a per-subject list with progress bars (warning below 75%, danger below 65%), and the note "Bus delayed this morning, period 1 excused".
- **Search.** Focused Search field, a "Did you mean attendance shortage?" row in accent text, then grouped results (People, Classes, Buses, Notices) as List rows, each group capped at three with "See all".
- **My bus · laptop (1366 x 768).** Two columns: map fills the left two thirds, the sheet becomes a 400 px right panel with the same content, plus the full seven-stop timeline. Global search in the top bar, `/` focuses it.

## 8. States every screen needs

- **Loading:** skeleton blocks in `bg-sunken` with a 1.2 s shimmer, same shapes as the real content. Never a full-screen spinner.
- **Empty:** one line of what is missing and one action. Example for a teacher with no classes today: "No classes today" plus "See this week".
- **Error:** say what failed and what still works. "Couldn't reach the bus. Showing its last position from 8:10." plus "Try again".
- **Offline:** a slim info banner "You're offline. Showing data from 8:12." The map switches to its Stale state (grey route, "Last seen 2 min ago"). QR boarding keeps working because the code is cached per trip.

## 9. Motion

- Standard easing `cubic-bezier(0.2, 0.8, 0.2, 1)`. Durations: 150 ms for taps, 250 ms for chips and banners, 350 ms for the sheet.
- Bus marker moves along the route with a 1 s linear tween between GPS fixes, never jumps.
- The live marker pulses: a ring scales 1 to 1.8 and fades over 2 s, repeating. Off when the bus is stopped or stale.
- ETA number cross-fades (roll up 8 px) when it changes.
- Banners slide down 8 px and fade in. Breakdown also gives one short haptic on phones that support it.
- Respect `prefers-reduced-motion`: no pulse, no roll, fades only.

## 10. How to apply safely after the freeze

1. Add the variables and fonts. No component code yet. Run the 72 browser tests.
2. Swap hard-coded colours, radii and shadows for the variables, one screen per commit: My bus, Driver, Home, Attendance, Search. Run the tests after each.
3. Do not rename classes, change DOM order or touch `data-testid` attributes.
4. Screenshot each screen at 390 x 844 and 1366 x 768 and compare with Figma.
