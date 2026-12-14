# Builds Morrow's logo files from the mark geometry and Instrument Sans (OFL).
# Usage: python3 brand/build.py   (needs fonttools and brotli)
import os
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'logo')
os.makedirs(OUT, exist_ok=True)

INK, PAPER, MORNING = '#17201B', '#F3F5F1', '#2445C8'

# The mark: the sun's upper half, lifted just off the horizon. 24-unit grid.
def mark(color, stroke=1.9):
    return (f'<g fill="none" stroke="{color}" stroke-width="{stroke}" stroke-linecap="round">'
            f'<path d="M6.75 14.6a5.25 5.25 0 0 1 10.5 0"/>'
            f'<path d="M3 17.75h18"/></g>')

def svg(w, h, body, bg=None):
    rect = f'<rect width="{w}" height="{h}" fill="{bg}"/>' if bg else ''
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{rect}{body}</svg>\n'

# Wordmark "morrow" as outlines, so it renders the same everywhere.
font = TTFont(os.path.join(HERE, '..', 'static', 'fonts', 'InstrumentSans.woff2'))
font = instancer.instantiateVariableFont(font, {'wght': 560})
gs = font.getGlyphSet()
cmap = font.getBestCmap()
upm = font['head'].unitsPerEm
TRACK = -0.025 * upm
x, paths = 0, []
for ch in 'morrow':
    g = cmap[ord(ch)]
    pen = SVGPathPen(gs)
    gs[g].draw(pen)
    paths.append(f'<path transform="translate({x:.1f} 0)" d="{pen.getCommands()}"/>')
    x += gs[g].width + TRACK
x -= TRACK
xh = font['OS/2'].sxHeight

def wordmark(color, scale, ox, baseline):
    return (f'<g fill="{color}" transform="translate({ox:.2f} {baseline:.2f}) scale({scale:.5f} {-scale:.5f})">'
            + ''.join(paths) + '</g>')

# Wordmark alone: x-height 40 px.
s = 40 / xh
ww, wh = x * s, 40 * 1.0
files = {
    'morrow-wordmark-ink.svg': svg(round(ww + 2), 58, wordmark(INK, s, 1, 48)),
    'morrow-wordmark-paper.svg': svg(round(ww + 2), 58, wordmark(PAPER, s, 1, 48)),
}
# Lockup: mark (80 px) + wordmark, the horizon line sitting on the text baseline.
m = 80 / 24
lock_w = round(80 + 10 + ww + 4)
def lockup(mark_c, word_c):
    return svg(lock_w, 68, f'<g transform="translate(0 -6) scale({m})">{mark(mark_c)}</g>' + wordmark(word_c, s, 90, -6 + 17.75 * m + 1))
files['morrow-lockup-ink.svg'] = lockup(MORNING, INK)
files['morrow-lockup-paper.svg'] = lockup('#8EA4FF', PAPER)
files['morrow-mark.svg'] = svg(24, 24, mark(MORNING))
files['morrow-mark-ink.svg'] = svg(24, 24, mark(INK))
# App icon: white mark on Morning blue, rounded square.
files['morrow-icon.svg'] = svg(24, 24, f'<rect width="24" height="24" rx="5.6" fill="{MORNING}"/>'
                               f'<g transform="translate(2.4 1.6) scale(0.8)">{mark("#FFFFFF", 2.2)}</g>')
for name, data in files.items():
    open(os.path.join(OUT, name), 'w').write(data)
print('wrote', len(files), 'files; wordmark width', round(ww))
