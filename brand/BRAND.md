# Morrow brand

Quiet and useful: one mark, one blue, and an interface that shares Slate's clean, Apple-like design language. See `morrow-brand.png` for the sheet.

## Name
Always lowercase in the logo: **morrow**. In sentences, write Morrow.

## Mark
Dawn (chosen 15 December 2026): a soft sun rising over a horizon line, with a fainter second line under it, on a blue tile that runs from #3A7BFF at the top to #1F3FD6 at the bottom. Below 48 px the second line is dropped and the horizon gets bolder (`logo/morrow-icon-small.svg`), so it stays clear in Chrome's toolbar.

Files in `logo/`: the app icon (`morrow-icon.svg`, `morrow-icon-small.svg`), the mark on its own (`morrow-mark.svg`, `morrow-mark-ink.svg` for dark backgrounds), and lockups of the icon with the wordmark (ink and paper versions), as SVG with the type converted to outlines, plus PNGs. The other directions considered are in `logo-options/`.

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
The app icon is Dawn, above.

## Type in the logo
Instrument Sans (SIL Open Font License, in `brand/fonts`). Used for the wordmark and the brand sheet only.

## Rebuild
`python3 brand/build.py` remakes the old sunrise-line SVGs from before Dawn, so don't run it over the Dawn files in `logo/`; those were drawn by hand. `CHROME=/path/to/chrome node scripts/brand-render.mjs` remakes the icons and the sheet.
