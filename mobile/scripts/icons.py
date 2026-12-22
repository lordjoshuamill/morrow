# Draws Morrow's Dawn mark for the iPhone app: the App Store icon (full bleed, iOS rounds the
# corners itself), the splash mark and the small in-app mark. Same geometry as brand/logo/morrow-icon.svg.
# Run: python3 -I scripts/icons.py assets
import sys
from pathlib import Path
from PIL import Image, ImageDraw

S = 4  # draw big, then shrink, for smooth edges

def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))

def hexrgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))

TOP, BOTTOM = hexrgb('#3a7bff'), hexrgb('#1f3fd6')

def gradient(size, top, bottom):
    img = Image.new('RGB', (size, size))
    d = ImageDraw.Draw(img)
    for y in range(size):
        d.line([(0, y), (size, y)], fill=lerp(top, bottom, y / (size - 1)))
    return img

def mark(size, sun=(255, 255, 255), sun2=(207, 224, 255), bar=(255, 255, 255, 255), bar2=(255, 255, 255, 140), scale=1.0, dy=0.0):
    # The 128 unit artwork, centred, scaled by `scale`.
    big = size * S
    layer = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    u = big / 128 * scale
    off = (big - 128 * u) / 2
    oy = off + dy * big
    X = lambda v: off + v * u
    Y = lambda v: oy + v * u
    # Sun: half disc, centre (64,78), r 28, with its own top-to-bottom tint.
    sunimg = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sunimg)
    top, bot = Y(50), Y(78)
    for y in range(int(top), int(bot) + 1):
        t = (y - top) / max(1, bot - top)
        sd.line([(0, y), (big, y)], fill=lerp(sun, sun2, t) + (255,))
    maskimg = Image.new('L', (big, big), 0)
    md = ImageDraw.Draw(maskimg)
    md.pieslice([X(36), Y(50), X(92), Y(106)], 180, 360, fill=255)
    layer.paste(sunimg, (0, 0), maskimg)
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle([X(26), Y(84), X(102), Y(91)], radius=3.5 * u, fill=bar)
    d.rounded_rectangle([X(40), Y(97), X(88), Y(102)], radius=2.5 * u, fill=bar2)
    return layer.resize((size, size), Image.LANCZOS)

def app_icon(size=1024):
    bg = gradient(size, TOP, BOTTOM).convert('RGBA')
    m = mark(size, scale=1.0, dy=-0.02)
    bg.alpha_composite(m)
    return bg.convert('RGB')  # no transparency, as the App Store asks

def blue_mark(size):
    c = BOTTOM + (255,)
    return mark(size, sun=TOP, sun2=BOTTOM, bar=c, bar2=BOTTOM + (128,))

def main(out):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    app_icon(1024).save(out / 'icon.png')
    # Splash: the white mark, drawn on the blue by the splash screen's background colour.
    mark(1024, scale=0.9).save(out / 'splash-icon.png')
    blue_mark(256).save(out / 'mark.png')
    app_icon(48).save(out / 'favicon.png')

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'assets')
