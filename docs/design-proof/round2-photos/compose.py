# Builds the composites: Figma frame | Before | After (labels on top), each column 390px wide.
import sys, os
from PIL import Image, ImageDraw, ImageFont
shots = sys.argv[1]
here = os.path.dirname(os.path.abspath(__file__))
figma = os.path.join(here, '..', 'figma')
W = 390
def col(p):
    im = Image.open(p).convert('RGB')
    return im.resize((W, round(im.height * W / im.width)), Image.LANCZOS)
def compose(out, columns):
    ims = [(t, col(p)) for t, p in columns]
    h = max(i.height for _, i in ims) + 40
    sheet = Image.new('RGB', (len(ims) * (W + 20) + 20, h + 20), 'white')
    d = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype('DejaVuSans-Bold.ttf', 20)
    except OSError:
        font = ImageFont.load_default()
    for i, (t, im) in enumerate(ims):
        x = 20 + i * (W + 20)
        d.text((x, 10), t, fill='black', font=font)
        sheet.paste(im, (x, 45))
    sheet.quantize(256, dither=Image.Dither.NONE).save(os.path.join(here, out), optimize=True)
    print(out, sheet.size, os.path.getsize(os.path.join(here, out)))
s = lambda n: os.path.join(shots, n)
compose('children-vs-210-155.png', [('Figma 210:155', os.path.join(figma, '210-155.png')), ('Before (main)', s('before-children.png')), ('After', s('after-children.png'))])
compose('home-shift-vs-153-5.png', [('Figma 153:5', os.path.join(figma, '153-5.png')), ('Before (main)', s('before-home.png')), ('After', s('after-home.png'))])
compose('schedule-vs-238-687.png', [('Figma 238:687', os.path.join(figma, '238-687.png')), ('Before (main)', s('before-schedule.png')), ('After', s('after-schedule.png'))])
compose('parent-children.png', [('Before (main), parent', s('before-parent-children.png')), ('After, parent', s('after-parent-children.png')), ('After: Edit Jack', s('after-parent-edit.png'))])
compose('rivera-sofia.png', [('Before (main), Rivera', s('before-rivera-children.png')), ('After, Rivera', s('after-rivera-children.png')), ('After, Rivera Home', s('after-rivera-home.png'))])
compose('parent-home.png', [('Before (main), parent Home', s('before-parent-home.png')), ('After, parent Home', s('after-parent-home.png'))])
