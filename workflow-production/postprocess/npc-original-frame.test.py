import importlib.util
from pathlib import Path
import unittest

from PIL import Image

spec = importlib.util.spec_from_file_location("frame_npc", Path(__file__).with_name("npc-original-frame.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class FrameTest(unittest.TestCase):
    def test_crop_and_pad_all_sides_at_exact_native_scale(self):
        image = Image.new("RGBA", (140, 140))
        subject = Image.new("RGBA", (90, 72), (42, 15, 33, 255))
        subject.putpixel((0, 0), (100, 10, 3, 1))
        image.paste(subject, (15, 0))
        before = image.tobytes()
        result = mod.frame(image)
        self.assertEqual(result.size, (100, 80))
        self.assertEqual(result.getchannel("A").getbbox(), (5, 4, 95, 76))
        self.assertEqual(result.crop((5,4,95,76)).tobytes(),subject.tobytes())
        self.assertEqual(image.tobytes(), before)

    def test_no_resampling_when_subject_has_uneven_padding(self):
        image = Image.new("RGBA", (140, 114))
        image.paste(Image.new("RGBA", (91, 73), (13,31,40,255)), (3,6))
        out = mod.frame(image)
        self.assertEqual(out.size, (103, 83))
        self.assertEqual(out.getchannel("A").getbbox(), (6,5,97,78))

    def test_opaque_and_fully_clear_do_not_enter_postprocess(self):
        for color in ((0, 255, 0, 255), (0, 0, 0, 0)):
            with self.assertRaises(ValueError):
                mod.frame(Image.new("RGBA", (100, 100), color))


if __name__ == "__main__":
    unittest.main()
