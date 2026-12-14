# Store icon: 128 px with the recommended 16 px padding.
from PIL import Image, ImageDraw
import sys
out = sys.argv[1]

def mark(d, cx, base, r, w, color):
    d.arc([cx - r, base - r, cx + r, base + r], 180, 360, fill=color, width=w)
    d.line([cx - r * 1.25, base, cx + r * 1.25, base], fill=color, width=w)
    for x in (cx - r * 1.25, cx + r * 1.25):
        d.ellipse([x - w / 2, base - w / 2, x + w / 2, base + w / 2], fill=color)

S = 8
icon = Image.new('RGBA', (128 * S, 128 * S), (0, 0, 0, 0))
d = ImageDraw.Draw(icon)
d.rounded_rectangle([16 * S, 16 * S, 112 * S, 112 * S], radius=22 * S, fill=(36, 69, 200, 255))
mark(d, 64 * S, 74 * S, 22 * S, 8 * S, 'white')
icon.resize((128, 128), Image.LANCZOS).save(f'{out}/store-icon-128.png')

