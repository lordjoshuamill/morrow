# Turns raw simulator screenshots into App Store images: a headline over a Dawn-blue background,
# with the screen below it. Output is 1320 x 2868, Apple's 6.9 inch iPhone size.
# Run: python3 -I scripts/frame.py <raw dir> <out dir> [font.ttf]
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H = 1320, 2868
SHOTS = [
    ('1-inbox-light.png', 'What needs you,', 'first.'),
    ('2-email.png', 'Replies in your voice,', 'never sent for you.'),
    ('3-ask.png', 'Ask your inbox', 'anything.'),
    ('4-inbox-dark.png', 'Calm by day.', 'Calm by night.'),
    ('5-settings.png', 'Free with Morrow', 'on your computer.'),
]

def font(path, size):
    for p in [path, '/System/Library/Fonts/SFNS.ttf', '/System/Library/Fonts/SFNSDisplay.ttf', '/Library/Fonts/Arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf']:
        if p and Path(p).exists():
            try:
                f = ImageFont.truetype(p, size)
                try:
                    f.set_variation_by_name('Bold')
                except Exception:
                    pass
                return f
            except Exception:
                continue
    return ImageFont.load_default()

def background():
    top, bottom = (58, 123, 255), (31, 63, 214)
    img = Image.new('RGB', (W, H))
    d = ImageDraw.Draw(img)
    for y in range(H):
        t = y / (H - 1)
        d.line([(0, y), (W, y)], fill=tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return img

def rounded(im, r):
    m = Image.new('L', im.size, 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, im.size[0] - 1, im.size[1] - 1], radius=r, fill=255)
    out = im.convert('RGBA')
    out.putalpha(m)
    return out

def frame(raw, line1, line2, fontpath):
    bg = background().convert('RGBA')
    d = ImageDraw.Draw(bg)
    f = font(fontpath, 104)
    for i, line in enumerate([line1, line2]):
        w = d.textlength(line, font=f)
        d.text(((W - w) / 2, 190 + i * 128), line, font=f, fill=(255, 255, 255, 255))
    shot = Image.open(raw).convert('RGB')
    scale = 0.76
    sw, sh = int(W * scale), int(shot.size[1] * W * scale / shot.size[0])
    shot = shot.resize((sw, sh), Image.LANCZOS)
    border = 14
    phone = Image.new('RGBA', (sw + border * 2, sh + border * 2), (12, 14, 20, 255))
    phone = rounded(phone, 120)
    phone.alpha_composite(rounded(shot, 104), (border, border))
    x, y = (W - phone.size[0]) // 2, 540
    shadow = Image.new('RGBA', bg.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([x + 10, y + 40, x + phone.size[0] - 10, y + phone.size[1] + 30], radius=120, fill=(0, 0, 40, 110))
    bg.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(40)))
    bg.alpha_composite(phone, (x, y))
    return bg.convert('RGB')

def main(raw_dir, out_dir, fontpath=None):
    raw_dir, out_dir = Path(raw_dir), Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, a, b in SHOTS:
        src = raw_dir / name
        if not src.exists():
            print('missing', src)
            continue
        frame(src, a, b, fontpath).save(out_dir / name)
        print('framed', name)

if __name__ == '__main__':
    main(*sys.argv[1:])
