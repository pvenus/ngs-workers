"""Regression: the portrait route must reach its prompt builder even if preflight shares the dispatcher."""
import importlib.util
from pathlib import Path
from threading import Event
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("native_portrait",Path(__file__).with_name("portrait-native.py"))
native=importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)

class ReachedPrompt(Exception):
    pass

class PromptDispatch(unittest.TestCase):
    def test_original_named_and_directional_portrait_reach_prompt_factory(self):
        class Session:
            stopped=Event()
        base={"character":{},"artDirection":"Preserve art","poseDirection":"Standing"}
        for extra in ({},{"reference":{},"imageStyle":"named-portrait","posePreset":"portrait"},
                      {"reference":{},"direction":"n","generationId":"request.official."+"1"*64,
                       "imageStyle":"original-eight-way.v1","posePreset":"standard-idle"}):
            with self.subTest(extra=extra),patch.object(native,"bind",return_value=(None,None,None,None,{"n":"north"},None,None)):
                with patch.object(native,"prompt",side_effect=ReachedPrompt) as prompt:
                    with self.assertRaises(ReachedPrompt):
                        native.run(Session(),{"mode":"render","data":{**base,**extra}},None,None)
                    prompt.assert_called_once()

class DirectionalPrompt(unittest.TestCase):
    def setUp(self):
        self.data = {"character": {}, "artDirection": "Preserve art", "poseDirection": "Keep the source stance",
                     "imageStyle": "original-eight-way.v1"}
        self.views = {"s": "front view, facing toward the camera", "sw": "front three-quarter view facing screen-left",
                      "n": "rear view, facing away from the camera"}

    def test_south_keeps_frontal_reference_and_locks_whole_body_facing(self):
        text = native.prompt({**self.data, "direction": "s"}, None, self.views)
        for phrase in ("Edit the attached image", "straight-on front view", "head, torso and feet",
                       "face the camera squarely", "keep its viewing angle unchanged",
                       "No three-quarter view, side view, rear view", "over-the-shoulder glance",
                       "takes priority over any pose"):
            self.assertIn(phrase, text)
        self.assertNotIn("Turn the camera around", text)
        self.assertNotIn("Respect rear occlusion", text)

    def test_other_directions_still_change_viewpoint(self):
        for direction in ("n", "sw"):
            with self.subTest(direction=direction):
                text = native.prompt({**self.data, "direction": direction}, None, self.views)
                self.assertIn(self.views[direction], text)
                self.assertIn("Turn the camera around", text)

    def test_pixel_source_remains_a_view_preserving_redraw(self):
        text = native.prompt({**self.data, "direction": "s", "imageStyle": "production-pixel.v1"},
                             None, self.views)
        self.assertIn("using the supplied angle, without rotating", text)
        self.assertNotIn("Edit the attached image into one full-body straight-on front view", text)

if __name__=="__main__":
    unittest.main()
