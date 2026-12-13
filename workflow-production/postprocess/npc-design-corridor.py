"""Single NPC image through the installed 1536x1024 CorridorKey profile."""
from pathlib import Path
import json
import sys

import cv2
import numpy as np
from PIL import Image


def fit(image):
    rgb = image.convert("RGB")
    rotate = rgb.height > rgb.width
    if rotate:
        rgb = rgb.transpose(Image.Transpose.ROTATE_90)
    width, height = rgb.size
    scale = min(1, 1536 / width, 1024 / height)
    w, h = max(1, round(width * scale)), max(1, round(height * scale))
    x, y = (1536 - w) // 2, (1024 - h) // 2
    canvas = Image.new("RGB", (1536, 1024), (0, 255, 0))
    canvas.paste(rgb if (w, h) == rgb.size else rgb.resize((w, h), Image.Resampling.LANCZOS), (x, y))
    return canvas, [x, y, w, h, width, height, rotate]


def restore(frame, layout):
    if frame is None or frame.dtype != np.uint16 or frame.shape != (1024, 1536, 4):
        raise ValueError("invalid CorridorKey output")
    x, y, w, h, width, height, rotate = layout
    rgba = ((frame[y:y+h, x:x+w, [2, 1, 0, 3]].astype(np.uint32) + 128) // 257).astype(np.uint8)
    alpha = rgba[:, :, 3]
    if np.count_nonzero(alpha == 0) * 200 < alpha.size or np.count_nonzero(alpha >= 250) * 100 < alpha.size:
        raise ValueError("missing foreground or transparent background")
    image = Image.fromarray(rgba)
    if (w, h) != (width, height):
        image = image.resize((width, height), Image.Resampling.LANCZOS)
    return image.transpose(Image.Transpose.ROTATE_270) if rotate else image



class BackdropUnsupported(ValueError):
    pass


def require_green_backdrop(source):
    rgb = np.asarray(source.convert("RGB"), dtype=np.uint8)
    rim = np.concatenate((rgb[0], rgb[-1], rgb[1:-1, 0], rgb[1:-1, -1])).astype(np.int16)
    g = rim[:, 1]
    keyed = (g >= 140) & (g - np.maximum(rim[:, 0], rim[:, 2]) >= 60)
    if np.count_nonzero(keyed) * 2 < len(rim):
        raise BackdropUnsupported("unsupported opaque backdrop")

def main(stage, root):
    if stage == "prepare":
        with Image.open(root / "input.png") as original:
            if original.format != "PNG" or original.n_frames != 1:
                raise ValueError("invalid NPC source")
            require_green_backdrop(original)
            canvas, layout = fit(original)
        (root / "corridor-input").mkdir(mode=0o700)
        canvas.save(root / "corridor-input/00000000.png")
        (root / "layout.json").write_text(json.dumps(layout))
    elif stage == "finish":
        folder = root / "corridor/cutout"
        result = folder / "000000.png"
        if set(folder.iterdir()) != {result} or result.is_symlink() or not result.is_file():
            raise ValueError("invalid CorridorKey result")
        frame = cv2.imread(str(result), cv2.IMREAD_UNCHANGED)
        restore(frame, json.loads((root / "layout.json").read_bytes())).save(root / "output.png")
    else:
        raise ValueError("invalid stage")


if __name__ == "__main__":
    try:
        main(sys.argv[1], Path(sys.argv[2]))
    except BackdropUnsupported:
        sys.exit(21)
    except (OSError, ValueError):
        sys.exit(20)
