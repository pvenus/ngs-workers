"""Private direction-local PNG preparation/final assembly. Never writes to Filex."""
from pathlib import Path
import sys
from PIL import Image


def open_png(path):
    with Image.open(path) as image:
        if image.format != "PNG" or getattr(image, "n_frames", 1) != 1 or image.width * image.height > 8388608:
            raise ValueError("NPC_ANIMATION_SCALE_SOURCE_INVALID")
        return image.convert("RGBA")


def main():
    mode, path, count, width, height, out_width, out_height = sys.argv[1:8]
    root, count, width, height = Path(path), int(count), int(width), int(height)
    out_width, out_height = int(out_width), int(out_height)
    for i in range(count):
        source = open_png(root / ("source-%d.png" % i))
        if source.size != (width, height):
            raise ValueError("NPC_ANIMATION_SCALE_GEOMETRY_INVALID")
        target = root / ("output-%d.png" % i)
        if mode == "prepare":
            rgb = source.convert("RGB")
            # Retain arbitrary source dimensions; only extend the canvas to the model grid.
            out = Image.new("RGB", (out_width, out_height))
            out.paste(rgb)
            if out_width > width:
                out.paste(rgb.crop((width - 1, 0, width, height)).resize((out_width - width, height)), (width, 0))
            if out_height > height:
                out.paste(out.crop((0, height - 1, out_width, height)).resize((out_width, out_height - height)), (0, height))
        elif mode == "up":
            rendered = open_png(root / ("model-%d.png" % i))
            if rendered.width < out_width or rendered.height < out_height:
                raise ValueError("NPC_ANIMATION_SCALE_GEOMETRY_INVALID")
            # Trim only the artificial bottom/right preparation padding. Reapply the source alpha after RGB restoration.
            out = rendered.crop((0, 0, out_width, out_height))
            out.putalpha(source.getchannel("A").resize((out_width, out_height), Image.Resampling.LANCZOS))
        else:
            raise ValueError("NPC_ANIMATION_SCALE_MODE")
        out.save(target, format="PNG", optimize=False)


if __name__ == "__main__":
    main()
