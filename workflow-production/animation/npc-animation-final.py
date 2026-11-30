"""Private final-size NPC frames and one palette for a whole direction."""
from collections import Counter
from functools import lru_cache
from pathlib import Path
import sys
from PIL import Image

COLORS = 32


def palette_for(hist):
    boxes=[sorted(hist)]
    while len(boxes)<COLORS:
        candidates=[]
        for i,box in enumerate(boxes):
            spans=[max(c[k] for c in box)-min(c[k] for c in box) for k in range(3)]
            axis=max(range(3),key=lambda k:(spans[k],-k))
            if len(box)>1:candidates.append((spans[axis]*sum(hist[c] for c in box),-i,axis))
        if not candidates:break
        _,ni,axis=max(candidates)
        i=-ni;box=sorted(boxes[i],key=lambda c:(c[axis],c))
        half=(sum(hist[c] for c in box)+1)//2;acc=0
        for j,c in enumerate(box[:-1]):
            acc+=hist[c]
            if acc>=half:
                cut=j+1;break
        else:cut=len(box)-1
        boxes[i:i+1]=[box[:cut],box[cut:]]
    return sorted(set(tuple((sum(c[k]*hist[c] for c in box)+sum(hist[c] for c in box)//2)
                            //sum(hist[c] for c in box) for k in range(3)) for box in boxes))


def open_png(path, size):
    with Image.open(path) as image:
        if image.format != "PNG" or getattr(image, "n_frames", 1) != 1 or image.size != size:
            raise ValueError("NPC_ANIMATION_FINAL_PNG_INVALID")
        return image.convert("RGBA")


def main():
    path, mode, *values = sys.argv[1:]
    start, count, w, h, ow, oh = map(int, values)
    root = Path(path)
    out = [root / f"final-{i}.png" for i in range(start, start + count)]
    if mode == "resize":
        for i, dest in enumerate(out, start):
            image = open_png(root / f"up-{i}.png", (w, h))
            image.resize((ow, oh), Image.Resampling.LANCZOS).save(dest)
        return
    if mode != "pixel":
        raise ValueError("NPC_ANIMATION_FINAL_MODE")
    hist = Counter()
    for frame in out:
        hist.update(p[:3] for p in open_png(frame, (ow, oh)).getdata() if p[3])
    if not hist:
        return
    palette = palette_for(hist)

    @lru_cache(maxsize=8192)
    def quantize(color):
        return min(palette, key=lambda c: (sum((a-b)**2 for a,b in zip(color,c)),c))

    for frame in out:
        image = open_png(frame, (ow, oh))
        image.putdata([(*quantize(p[:3]),p[3]) if p[3] else (0,0,0,0) for p in image.getdata()])
        image.save(frame)


if __name__ == "__main__":
    main()
