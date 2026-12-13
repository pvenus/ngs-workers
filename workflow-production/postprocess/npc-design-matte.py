"""Single-image alpha matte using the installed BiRefNet model, without video tracking."""
import os
import sys

import numpy as np
from PIL import Image, ImageFilter


def matte(source, predict):
    rgb = np.asarray(source.convert("RGB"), dtype=np.uint8)
    alpha = np.asarray(predict(rgb))
    if alpha.shape != rgb.shape[:2] or not np.isfinite(alpha).all() or alpha.min() < 0 or alpha.max() > 1:
        raise ValueError("invalid model matte")
    # Remove low-confidence haze but keep the transition band for soft edges.
    mask = np.rint(np.clip((alpha - 0.02) / 0.96, 0, 1) * 255).astype(np.uint8)
    clear = np.count_nonzero(mask == 0)
    foreground = np.count_nonzero(mask >= 250)
    # Validate a real cutout, not its composition. A subject may meet any edge.
    if clear * 200 < mask.size or foreground * 100 < mask.size:
        raise ValueError("missing foreground or transparent background")
    # The image worker still supplies green backing. Suppress its fringe only
    # next to model-transparent pixels; RGB never determines alpha.
    spill_radius = max(2, min(10, min(source.size) // 100))
    edge = np.asarray(Image.fromarray(np.uint8(mask == 0) * 255).filter(ImageFilter.MaxFilter(2 * spill_radius + 1))) > 0
    rgb = rgb.copy()
    ceiling = np.maximum(rgb[..., 0], rgb[..., 2])
    spill = edge & (mask > 0) & (rgb[..., 1] >= 96) & (rgb[..., 1].astype(np.int16) - ceiling >= 24)
    rgb[..., 1][spill] = ceiling[spill]
    return Image.fromarray(np.dstack((rgb, mask)), "RGBA")


def main():
    from workers.resident.postprocess.alpha_models import BiRefNetMatting

    with Image.open(sys.argv[1]) as source:
        model = BiRefNetMatting(os.environ["FRAME_ALPHA_MATTING_MODEL"])
        try:
            image = matte(source, model.predict)
        except ValueError:
            return 20
        image.save(sys.argv[2], format="PNG")
    return 0


if __name__ == "__main__":
    sys.exit(main())
