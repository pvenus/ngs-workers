import ast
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
    def test_v2v_runner_recovers_only_the_attested_output_before_base_verification(self):
        source = Path(__file__).with_name("portrait-native.py").read_text()
        bind = next(n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef) and n.name == "bind")
        definition = next(n for n in bind.body if isinstance(n, ast.ClassDef) and n.name == "V2vSpriteReferenceRunner")
        thread = "01234567-8123-4123-8123-0123456789ab"
        call = "exec-0123456789ab"
        verified = []

        class Base:
            def verify_arguments(self, claim, events):
                if claim != "pinned":
                    raise ValueError("argument mismatch")

            def verified(self, claim, result, events):
                verified.append(result.copy())
                return result

        class Evidence:
            @staticmethod
            def native_image_calls(*args):
                return [call]

        names = {"SpriteFrameRedrawRunner": Base, "native": Evidence,
                 "recover_layer_cli_result": native["recover_layer_cli_result"]}
        exec(compile(ast.Module(body=[definition], type_ignores=[]), "<v2v-runner>", "exec"), names)
        runner = names["V2vSpriteReferenceRunner"]()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            events = root / "events.jsonl"
            events.write_text(json.dumps({"type": "thread.started", "thread_id": thread}) + "\n")
            (root / "stderr.log").write_text("attested call fixture")
            runner.output_roots = [(root, root)]
            missing = {"state": "blocked", "outputPath": "", "error": "IMAGE_TOOL_OUTPUT_UNVERIFIED"}
            with self.assertRaisesRegex(ValueError, "PNG_UNAVAILABLE"):
                runner.verified("pinned", missing.copy(), events)
            self.assertEqual(verified, [])
            output = root / thread / (call + ".png")
            output.parent.mkdir()
            output.write_bytes(b"x" * 100)
            with self.assertRaisesRegex(ValueError, "argument mismatch"):
                runner.verified("bad", missing.copy(), events)
            self.assertEqual(runner.verified("pinned", missing.copy(), events)["outputPath"], str(output))
            self.assertEqual(verified[-1]["state"], "generated")
            for reason in ("IMAGE_POLICY_BLOCKED", "IMAGE_TOOL_DENIED", "NODE_IMAGE_REQUEST_SOURCE_CONFLICT"):
                blocked = runner.verified("pinned", {**missing, "error": reason}, events)
                self.assertEqual(blocked["state"], "blocked")

    def test_motion_sheet_is_edit_target_portrait_identity_only(self):
        v2v_prompt = native["npc_spritesheet_prompt"]
        data = {"npcId": "npc.seojin", "v2vItemId": "v2v.walk", "direction": "se",
                "referenceDirection": "center", "variant": "quarter", "reference": {}, "motionReference": {}, "v2vFrameCount": 16}
        instruction = v2v_prompt(data)
        self.assertIn("Edit the first attached image", instruction)
        self.assertIn("second attached image is solely", instruction)
        self.assertIn("same overall character design", instruction)
        self.assertIn("pose only from the first image", instruction)
        rear = v2v_prompt({**data, "direction": "nw"})
        self.assertIn("northwest, rear three-quarter", rear)
        self.assertNotRegex(rear.lower(), r"\b(face|facial|eyes|expression)\b")
        for count, cols, rows in ((9, 3, 3), (12, 4, 3), (16, 4, 4)):
            with self.subTest(count=count):
                prompt = v2v_prompt({**data, "v2vFrameCount": count})
                for requirement in ("geometry reference, cell by cell", "width and height", "matching input cell",
                                    "foot contact or airborne height", "joint bends", "stride phase",
                                    "intentional changes in size and silhouette", "Do not normalize",
                                    "portrait never controls size, pose, or placement"):
                    self.assertIn(requirement, prompt)
                self.assertIn(f"{cols} equal columns and {rows} equal rows", prompt)
                self.assertIn(f"exactly these {count} poses", prompt)
                self.assertNotIn("about five percent", prompt)
                self.assertNotIn("eight silhouettes", prompt)
                self.assertIn("Do not normalize silhouettes to a common size", prompt)
        for bad in (8, "16", True):
            with self.assertRaisesRegex(ValueError, "IMAGE_NATIVE_SPRITESHEET_INPUT_INVALID"):
                v2v_prompt({**data, "v2vFrameCount": bad})
        self.assertIn("transparent RGBA PNG", instruction)
        with self.assertRaisesRegex(ValueError, "IMAGE_NATIVE_SPRITESHEET_INPUT_INVALID"):
            v2v_prompt({**data, "variant": "pixel"})
        with self.assertRaisesRegex(ValueError, "IMAGE_NATIVE_SPRITESHEET_INPUT_INVALID"):
            v2v_prompt({**data, "referenceDirection": "se"})
