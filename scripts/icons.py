# Draws the Morrow mark (a sun on the horizon) at each icon size.
from PIL import Image, ImageDraw
import sys
out = sys.argv[1]
for size in (16, 32, 48, 128):
    S = size * 8
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.24), fill=(36, 69, 200, 255))
    w = max(int(S * 0.085), 8)
    cx, base, r = S / 2, S * 0.64, S * 0.24
    d.arc([cx - r, base - r, cx + r, base + r], 180, 360, fill='white', width=w)
    d.line([S * 0.2, base, S * 0.8, base], fill='white', width=w)
    for x in (S * 0.2, S * 0.8):
        d.ellipse([x - w / 2, base - w / 2, x + w / 2, base + w / 2], fill='white')
    im.resize((size, size), Image.LANCZOS).save(f'{out}/icon{size}.png')
