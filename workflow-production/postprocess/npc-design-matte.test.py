import importlib.util
from pathlib import Path
import unittest

import numpy as np
from PIL import Image

spec = importlib.util.spec_from_file_location("npc_matte", Path(__file__).with_name("npc-design-matte.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class NpcMatteTest(unittest.TestCase):
    def test_bottom_crop_and_soft_alpha_without_changing_canvas(self):
        rgb = np.full((50, 30, 3), [20, 30, 40], dtype=np.uint8)
        alpha = np.zeros((50, 30), dtype=np.float32)
        alpha[3:, 4:26] = 1
        alpha[8, 3] = .5
        out = np.asarray(module.matte(Image.fromarray(rgb), lambda _: alpha))
        self.assertEqual(out.shape, (50, 30, 4))
        self.assertEqual(out[-1, 15, 3], 255)
        self.assertIn(out[8, 3, 3], (127, 128))
        self.assertEqual(out[0, 0, 3], 0)
        self.assertTrue(np.array_equal(out[..., :3], rgb))

    def test_green_fringe_changes_rgb_but_not_model_alpha_or_green_interior(self):
        rgb = np.full((24, 24, 3), [20, 230, 30], dtype=np.uint8)
        alpha = np.zeros((24, 24))
        alpha[4:20, 4:20] = 1
        alpha[8, 4] = .6
        out = np.asarray(module.matte(Image.fromarray(rgb), lambda _: alpha))
        self.assertEqual(out[8, 4, 1], 30)
        self.assertGreater(out[8, 4, 3], 0)
        self.assertEqual(out[12, 12, 1], 230)

    def test_reject_empty_opaque_and_invalid_model_outputs(self):
        image = Image.new("RGB", (10, 10))
        for mask in (np.zeros((10, 10)), np.ones((10, 10)), np.full((10, 10), np.nan), np.zeros((3, 3))):
            with self.subTest(shape=mask.shape), self.assertRaises(ValueError):
                module.matte(image, lambda _: mask)


if __name__ == "__main__":
    unittest.main()
