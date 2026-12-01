"""Quarter resize and optional shared NPC palette without changing alpha."""
from collections import Counter
from functools import lru_cache
from pathlib import Path
from runpy import run_path
import sys
from PIL import Image


def open_png(path, shape):
    with Image.open(path) as image:
        if image.format != "PNG" or getattr(image, "n_frames", 1) != 1 or image.size != shape:
            raise ValueError("NPC_ANIMATION_SCALE_SOURCE_INVALID")
        return image.convert("RGBA")


def main():
    mode, path, count, width, height, out_width, out_height = sys.argv[1:8]
    root, count = Path(path), int(count)
    shape, target = (int(width), int(height)), (int(out_width), int(out_height))
    if mode not in ("down", "pixel"):
        raise ValueError("NPC_ANIMATION_SCALE_MODE")
    frames = [open_png(root / ("source-%d.png" % i), shape) for i in range(count)]
    if shape != target:
        frames = [frame.resize(target, Image.Resampling.LANCZOS) for frame in frames]
    if mode == "pixel":
        palette_for = run_path(str(Path(__file__).with_name("postprocess-pixel.py")))["palette_for"]
        # One palette for the chronological chunk avoids per-frame color flicker.
        histogram = Counter(p[:3] for frame in frames for p in frame.getdata() if p[3])
        if histogram:
            palette = palette_for(histogram)
            @lru_cache(maxsize=8192)
            def quantize(color):
                return min(palette, key=lambda c: (sum((a-b)**2 for a,b in zip(color,c)),c))

            # Keep the exact resized alpha mask, including translucent pixels.
            for frame in frames:
                frame.putdata([(*quantize(p[:3]),p[3]) if p[3] else (0,0,0,0) for p in frame.getdata()])
    for i, frame in enumerate(frames):
        frame.save(root / ("output-%d.png" % i), format="PNG", optimize=False)


if __name__ == "__main__":
    main()
