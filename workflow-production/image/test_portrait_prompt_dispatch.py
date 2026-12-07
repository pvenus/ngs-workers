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
        for extra in ({},{"reference":{},"imageStyle":"named-portrait.v1","posePreset":"portrait"},
                      {"reference":{},"direction":"n","generationId":"request.official."+"1"*64,
                       "imageStyle":"original-eight-way.v1","posePreset":"standard-idle"}):
            with self.subTest(extra=extra),patch.object(native,"bind",return_value=(None,None,None,None,{"n":"north"},None,None)):
                with patch.object(native,"prompt",side_effect=ReachedPrompt) as prompt:
                    with self.assertRaises(ReachedPrompt):
                        native.run(Session(),{"mode":"render","data":{**base,**extra}},None,None)
                    prompt.assert_called_once()

if __name__=="__main__":
    unittest.main()
