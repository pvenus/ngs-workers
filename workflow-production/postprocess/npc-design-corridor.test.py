import importlib.util
from pathlib import Path
import unittest

import numpy as np
from PIL import Image

spec = importlib.util.spec_from_file_location("corridor", Path(__file__).with_name("npc-design-corridor.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class NpcCorridorTest(unittest.TestCase):
    def test_portrait_rotation_roundtrip_with_bottom_edge_contact(self):
        canvas, layout = module.fit(Image.new("RGB", (100, 150)))
        self.assertEqual(canvas.size, (1536, 1024))
        x,y,w,h,_,_,rotated = layout
        self.assertTrue(rotated)
        frame = np.zeros((1024, 1536, 4), dtype=np.uint16)
        frame[y+20:y+80, x+w//2:x+w, :] = [257, 514, 771, 65535]
        out = module.restore(frame, layout)
        self.assertEqual(out.size, (100, 150))
        self.assertEqual(out.getpixel((70, 149)), (3, 2, 1, 255))
        self.assertEqual(out.getpixel((0, 0))[3], 0)

    def test_oversize_preserves_original_result_dimensions(self):
        _, layout = module.fit(Image.new("RGB", (1536, 1536)))
        self.assertEqual(layout[2:4], [1024, 1024])
        frame = np.zeros((1024, 1536, 4), dtype=np.uint16)
        frame[50:900, 600:1000, 3] = 65535
        self.assertEqual(module.restore(frame, layout).size, (1536, 1536))

    def test_green_backing_can_touch_edge_but_white_does_not_enter_model(self):
        rgb = np.full((100, 140, 3), [0, 255, 0], dtype=np.uint8)
        rgb[5:, 15:125, :] = [60, 50, 40]
        module.require_green_backdrop(Image.fromarray(rgb))
        with self.assertRaises(module.BackdropUnsupported):
            module.require_green_backdrop(Image.new("RGB", (140, 100), "white"))

    def test_empty_and_opaque_model_results_fail(self):
        _, layout = module.fit(Image.new("RGB", (100, 150)))
        frame = np.zeros((1024, 1536, 4), dtype=np.uint16)
        with self.assertRaises(ValueError):
            module.restore(frame, layout)
        frame[..., 3] = 65535
        with self.assertRaises(ValueError):
            module.restore(frame, layout)


if __name__ == '__main__':
    unittest.main()
