# Morrow brand

Quiet and useful: one mark, one blue, and an interface that shares Slate's clean, Apple-like design language. See `morrow-brand.png` for the sheet.

## Name
Always lowercase in the logo: **morrow**. In sentences, write Morrow.

## Mark
The sun's upper half, lifted just off the horizon. Morning blue on paper, white on a Morning blue tile for the app icon, or pale blue (#8EA4FF) on dark.
Files in `logo/`: mark, wordmark, lockup (ink and paper versions) and the app icon, as SVG with the type converted to outlines, plus PNGs.

## Colour
| Name | Hex | Use |
| --- | --- | --- |
| Morning | #2445C8 | The mark, primary buttons, focus |
| Ink | #17201B | Text |
| Paper | #F3F5F1 | Backgrounds |
| Mist | #DCE1DA | Lines and borders |
| Dusk | #111613 | Dark mode background |

## Interface (from 0.6.0)
The extension's pages use the same design language as Slate:
- Type: the system font (SF Pro on Mac, Segoe UI Variable on Windows). Bold large titles, semibold labels, tight tracking at large sizes.
- Colour: Apple system colours. Text #1D1D1F, secondary #6E6E73, background #F5F5F7, cards white, accent blue #0071E3 (#0A84FF in dark mode), green #34C759 for switches, red #FF3B30 for destructive actions.
- Shapes: grouped cards with 14 to 18 px corners and hairline edges, soft gray fills instead of borders, pill buttons, segmented controls, iOS switches, frosted glass bars.
- Motion: short rises and springy presses; all of it switches off with reduced motion.
The app icon (white mark on a Morning blue tile) stays as it is.

## Type in the logo
Instrument Sans (SIL Open Font License, in `brand/fonts`). Used for the wordmark and the brand sheet only.

## Rebuild
`python3 brand/build.py` remakes the SVGs. `CHROME=/path/to/chrome node scripts/brand-render.mjs` remakes the icons and the sheet.
