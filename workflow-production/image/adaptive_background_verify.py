"""Verify a decomposition result against its pinned reference before publication."""
import hashlib
from io import BytesIO

import numpy as np
from PIL import Image


def verify_bundle(value, read_asset):
    """Return publication QA. read_asset receives a SHA256, never a path."""
    spec = value['decomposition']
    width, height = spec['width'], spec['height']
    if type(width) is not int or type(height) is not int or not (1 <= width <= 4096 and 1 <= height <= 4096 and width*height <= 9_000_000):
        raise ValueError('invalid original canvas')
    parts, assets = spec['parts'], value['assets']
    if not 1 <= len(parts) <= 48 or len(assets) != len(parts) + 1:
        raise ValueError('invalid asset count')
    original = assets[0]
    if original['id'] != 'original' or original['role'] != 'original' or original['sha256'] != spec['sourceSha256'] or original['sha256'] != value['reference']['sha256']:
        raise ValueError('source pin mismatch')

    def image(asset, expected_size):
        digest = asset['sha256']
        if not isinstance(digest, str) or len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest):
            raise ValueError('invalid asset digest')
        size = asset['bytes']
        if type(size) is not int or not 1 <= size <= 16*1024*1024:
            raise ValueError('invalid asset size')
        data = read_asset(digest)
        if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
            raise ValueError('asset integrity mismatch')
        with Image.open(BytesIO(data), formats=['PNG']) as decoded:
            if decoded.size != expected_size or getattr(decoded, 'n_frames', 1) != 1:
                raise ValueError('invalid PNG geometry')
            return np.asarray(decoded.convert('RGBA'))

    source = image(original, (width, height))
    if np.any(source[:,:,3] != 255):
        raise ValueError('source must be opaque')
    covered = np.zeros((height, width), dtype=bool)
    ids = {'original'}
    for order, (part, asset) in enumerate(zip(parts, assets[1:])):
        part_id, band = part['id'], part['band']
        if part_id in ids or asset['id'] != part_id or band not in {'far','middle','near'} or asset['role'] != band or part['order'] != order:
            raise ValueError('invalid part identity or order')
        ids.add(part_id)
        x, y, w, h = (part[k] for k in ('x','y','width','height'))
        if any(type(n) is not int for n in (x,y,w,h)) or not (0 <= x < x+w <= width and 0 <= y < y+h <= height):
            raise ValueError('part bounds outside original')
        pixels = image(asset,(w,h))
        alpha = pixels[:,:,3]
        visible = alpha == 255
        if not np.any(visible) or np.any((alpha != 0) & ~visible):
            raise ValueError('invalid visible ownership mask')
        canvas = covered[y:y+h,x:x+w]
        if np.any(visible & canvas):
            raise ValueError('overlapping visible ownership')
        if np.any(pixels[visible] != source[y:y+h,x:x+w][visible]):
            raise ValueError('source pixel mismatch')
        canvas |= visible
    if not np.all(covered):
        raise ValueError('source pixel uncovered')
    return {'parts':len(parts),'comparedPixels':width*height,'mismatchedPixels':0}
