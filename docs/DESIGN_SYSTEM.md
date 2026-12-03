# NEXUS Living Geometry

Living Geometry is the visual language of NEXUS (registry ID-014). It replaces the Living Atmosphere palette and type while keeping every token name, class name, route, role and workflow. It changes appearance only.

## Tokens

Use the semantic tokens in `app/tokens.css`. Every colour is a `light-dark()` pair and follows the saved Appearance preference.

| Role | Light | Dark |
| --- | --- | --- |
| Canvas | #F5F4F1 | #0D1017 |
| Surface / raised | #FFFFFF | #141821 / #1B202B |
| Ink / secondary | #171922 / #555B69 | #F3F4FA / #A9AEBD |
| Accent text / accent fill | #4038C4 / #4B43D3 | #A5A0FF / #5F57EA |
| Success, attention, danger, info | #14744C, #8A4B00, #B12C38, #235CB2 | #75DBA7, #FFCB75, #FF9CA6, #A6C7FF |
| Rail | #12141C | #090B10 |

`--accent` is the text-safe accent. Filled controls use `--accent-solid` with `--on-accent`. `--sage`, `--lilac` and `--peach` keep their names and now carry the success, information and attention tints. `--forest` keeps its name and carries the graphite rail.

Type is Inter Variable with optical sizing, self-hosted through `@fontsource-variable/inter`, falling back to the system UI stack and Noto Sans Kannada. Headings are 650 weight with negative tracking; body is 15/23; labels are 13 px at 550; kickers are 11 px uppercase. Numbers are tabular. Times in timelines use the monospace stack.

Radii: tag 6, control 10, panel 14, focus card 20, sheet 24. Controls are at least 44 px tall on touch layouts and 36 px in the desktop top bar. Focus is a 2 px ring plus a soft halo. Elevation is a hairline border with a low two-layer shadow; overlays add a deep shadow and a blurred scrim.

## Components

Buttons, inputs, selects, tags, tables, metrics, status tabs, queue rows, record cards, timeline, sheets and dialogs are styled once in `app/styles.css`. Page modules (`app/student`, `app/aura`, `app/timetable`, `app/experience/heading`) only compose them. Every status keeps its text label; the coloured dot is decoration.

The desktop rail shows the current destination with a filled row and an indigo indicator. The mobile bar is a blurred material with a tinted current item, up to four destinations and More. Sheets carry a grabber and rise from the bottom; the review dialog scales in.

## Signature geometry

Four static line drawings live in `public/art` and are referenced only from CSS, so they never enter the accessibility tree: the orbital field (focus card), the continuity weave (AURA), the modular lattice (foot of the rail) and topographic lines (behind the student greeting). Use one per surface.

`app/experience/living-geometry.tsx` provides two display-only graphics, both `aria-hidden` and both repeating a value already shown as text: a dot-matrix clock for the next class time, and a tick ring that draws one tick per recorded class beside the recorded attendance figure. The timeline colours each node from the class state already printed in its row.

Do not add charts, maps or metrics that the application does not compute. Chart and transport-map styles in the founder reference documents stay unimplemented until those features exist.

## Constraints

Keep all transitions and animations inside `prefers-reduced-motion: no-preference`. Keep layouts free of horizontal overflow from 320 px. Keep Kannada text at normal line height or looser. See the [route map](INFORMATION_ARCHITECTURE.md), [motion rules](MOTION_SPEC.md) and [browser evidence](evidence/living-geometry/README.md).
