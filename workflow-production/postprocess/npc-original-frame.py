"""Keep the rendered subject at native scale, with 5% final-canvas padding per edge."""
from pathlib import Path
import sys

from PIL import Image


def frame(original):
    if original.mode != "RGBA" or getattr(original, "n_frames", 1) != 1:
        raise ValueError("expected an RGBA original")
    alpha = original.getchannel("A")
    bbox = alpha.getbbox()
    if not bbox or alpha.getextrema()[0] != 0:
        raise ValueError("expected transparent background and visible content")
    left, top, right, bottom = bbox
    w, h = right - left, bottom - top
    mx, my = (w + 17) // 18, (h + 17) // 18
    if not (64 <= w + 2*mx <= 4096 and 64 <= h + 2*my <= 4096 and
            (w + 2*mx) * (h + 2*my) <= 8388608):
        raise ValueError("padding is outside the NPC media size limits")
    out = Image.new("RGBA", (w + 2*mx, h + 2*my))
    out.paste(original.crop(bbox), (mx, my))
    return out


if __name__ == "__main__":
    with Image.open(Path(sys.argv[1])) as image:
        frame(image).save(Path(sys.argv[2]), format="PNG", optimize=True)
