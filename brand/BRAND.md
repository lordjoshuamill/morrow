# Morrow brand

Quiet and useful: one mark, one typeface, one blue. See `morrow-brand.png` for the sheet.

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

## Type
Instrument Sans (SIL Open Font License, bundled in `static/fonts`). Semibold for names and headings, regular for everything else. Sentence case, slightly tight tracking at large sizes.

## Rebuild
`python3 brand/build.py` remakes the SVGs. `CHROME=/path/to/chrome node scripts/brand-render.mjs` remakes the icons and the sheet.
