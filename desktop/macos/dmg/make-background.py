"""Draws the DMG window background: an arrow from PairedX to Applications, and the first-launch steps.

Run it after changing the text: python3 dmg/make-background.py (needs Pillow, fontTools and brotli).
It writes background.png and background@2x.png next to this file. settings.py places the icons.
"""
import io
from pathlib import Path

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
FONTS = HERE.parents[2] / "assets/fonts"
WIDTH, HEIGHT = 640, 420              # the Finder window, in points; settings.py uses the same size
APP, APPLICATIONS = (170, 140), (470, 140)   # icon centres, as in settings.py
PAPER, TEAL, INK, MUTED = "#F2F3F1", "#33645C", "#1C2220", "#5D6663"


def font(name, size, *axes):
    """A site font at this size. axes: values for the font's variation axes, in order (weight first)."""
    data = io.BytesIO()
    woff = TTFont(FONTS / name)
    woff.flavor = None
    woff.save(data)
    data.seek(0)
    face = ImageFont.truetype(data, size)
    face.set_variation_by_axes(list(axes))
    return face


def draw(scale):
    image = Image.new("RGB", (WIDTH * scale, HEIGHT * scale), PAPER)
    pen = ImageDraw.Draw(image)
    s = lambda *values: [v * scale for v in values]

    # Arrow between the two icons.
    y = APP[1]
    pen.line(s(APP[0] + 90, y, APPLICATIONS[0] - 96, y), fill=TEAL, width=3 * scale)
    tip = APPLICATIONS[0] - 90
    pen.polygon(s(tip, y, tip - 14, y - 9, tip - 14, y + 9), fill=TEAL)

    title = font("SourceSerif4-latin.woff2", 24 * scale, 500, 24)   # weight, optical size
    body = font("PublicSans-latin.woff2", 13 * scale, 400)
    strong = font("PublicSans-latin.woff2", 13 * scale, 600)
    centre = WIDTH * scale / 2
    pen.text((centre, 270 * scale), "Drag PairedX to Applications", font=title, fill=INK, anchor="mm")
    pen.line(s(WIDTH / 2 - 150, 296, WIDTH / 2 + 150, 296), fill="#DCDFDB", width=scale)
    pen.text((centre, 318 * scale), "Opening it the first time", font=strong, fill=INK, anchor="mm")
    for line, text in enumerate(("If macOS says it could not verify PairedX, click Done.",
                                 "Then open System Settings > Privacy & Security and click Open Anyway.")):
        pen.text((centre, (338 + line * 19) * scale), text, font=body, fill=MUTED, anchor="mm")
    return image


for scale, name in ((1, "background.png"), (2, "background@2x.png")):
    draw(scale).save(HERE / name, dpi=(72 * scale, 72 * scale))
