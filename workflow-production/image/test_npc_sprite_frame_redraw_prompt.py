import base64
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from runpy import run_path

native = run_path(str(Path(__file__).with_name("portrait-native.py")))
prompt = native["npc_sprite_frame_redraw_prompt"]
references = native["npc_sprite_frame_redraw_refs"]
digest = lambda obj: hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()


class SpriteFrameRedrawTest(unittest.TestCase):
    def test_current_precedence_and_previous_continuity(self):
        data = {"width": 448, "height": 352, "variant": "pixel", "motionPrompt": "왼발을 조금 들어요",
                "current": {}, "previous": {}}
        guidance = prompt(data)
        self.assertIn("Image 1 is the current frame", guidance)
        self.assertIn("Image 2 is the immediately preceding", guidance)
        self.assertIn("448 by 352", guidance)
        self.assertIn("crisp pixel-art", guidance)
        self.assertIn("왼발을 조금 들어요", guidance)
        data.update(previous=None, variant="quarter")
        self.assertNotIn("Image 2", prompt(data))
        self.assertIn("without a pixel filter", prompt(data))

    def test_same_bytes_still_yield_distinct_role_bound_attachment_paths(self):
        png = b"\x89PNG\r\n\x1a\nfixture"
        sha = hashlib.sha256(png).hexdigest()
        ref = {"assetId": sha+".png", "sha256": sha, "base64": base64.b64encode(png).decode()}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "artifacts").mkdir()
            manifest = references({"current": ref, "previous": ref}, root, digest)
            rows = manifest["references"]
            self.assertEqual(manifest["manifestHash"], digest({"references": rows}))
            self.assertEqual([row["npcId"] for row in rows], ["sprite-redraw-current", "sprite-redraw-previous"])
            paths = [Path(row["localPath"]) for row in rows]
            self.assertNotEqual(*paths)
            self.assertEqual([path.read_bytes() for path in paths], [png, png])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertEqual(len(references({"current": ref, "previous": None}, root, digest)["references"]), 1)
            self.assertFalse((root / "artifacts").exists())

    def test_changed_reference_bytes_rejected(self):
        ref = {"assetId": "a"*64+".png", "sha256": "a"*64, "base64": base64.b64encode(b"other").decode()}
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "IMAGE_NATIVE_REDRAW_REFERENCE_INVALID"):
                references({"current": ref, "previous": None}, Path(directory), digest)


class V2vSpritesheetTest(unittest.TestCase):
    def test_motion_sheet_is_edit_target_portrait_identity_only(self):
        v2v_prompt = native["npc_spritesheet_prompt"]
        data = {"npcId": "npc.seojin", "v2vItemId": "v2v.walk", "direction": "se",
                "referenceDirection": "center", "variant": "quarter", "reference": {}, "motionReference": {}, "v2vFrameCount": 16}
        instruction = v2v_prompt(data)
        rear = v2v_prompt({**data, "direction": "nw"})
        self.assertNotRegex(rear.lower(), r"\b(face|facial|eyes|expression)\b")
        # Facing is taken from Image 1, not a competing text description.
        self.assertEqual(rear, instruction)
        for count, cols, rows in ((9, 3, 3), (12, 4, 3), (16, 4, 4)):
            with self.subTest(count=count):
                prompt = v2v_prompt({**data, "v2vFrameCount": count})
                for requirement in ("Image 1 is the animation guide", "pose, facing",
                                    "on-canvas size, position and foot height", "changes between frames",
                                    "Image 2 is the representative portrait", "design, outfit, colors",
                                    "Do not copy its pose, angle or framing",
                                    "space outside each sprite transparent", "No drawn grid"):
                    self.assertIn(requirement, prompt)
                self.assertIn(f"{cols} columns by {rows} rows", prompt)
                self.assertIn(f"with {count} full-body frames", prompt)
                self.assertNotRegex(prompt, r"eight silhouettes|about five percent|match the character silhouette")
        for bad in (8, "16", True):
            with self.assertRaisesRegex(ValueError, "IMAGE_NATIVE_SPRITESHEET_INPUT_INVALID"):
                v2v_prompt({**data, "v2vFrameCount": bad})
        self.assertIn("one square transparent PNG", instruction)
        self.assertNotIn("1024", instruction)
        with self.assertRaisesRegex(ValueError, "IMAGE_NATIVE_SPRITESHEET_INPUT_INVALID"):
            v2v_prompt({**data, "variant": "pixel"})
        with self.assertRaisesRegex(ValueError, "IMAGE_NATIVE_SPRITESHEET_INPUT_INVALID"):
            v2v_prompt({**data, "referenceDirection": "se"})
