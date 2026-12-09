import json
import unittest
from pathlib import Path
from runpy import run_path

npc_spritesheet_prompt = run_path(str(Path(__file__).with_name("portrait-native.py")))["npc_spritesheet_prompt"]


class NPCSpritesheetPromptTests(unittest.TestCase):
    def image_data(self, **changes):
        return {**dict(npcId='npc.seojin', motionPrompt='크게 돌려 베기\n그리고 자세 회수',
                    direction='e', referenceDirection='se', variant='pixel', reference={}), **changes}

    def test_prompt_preserves_view_contract_and_treats_motion_as_quoted_art_data(self):
        data = self.image_data()
        prompt = npc_spritesheet_prompt(data)
        self.assertIn('east, side profile facing screen-right', prompt)
        self.assertIn('southeast, front three-quarter', prompt)
        self.assertIn('Pixel presentation', prompt)
        self.assertIn('FOUR equal columns by FOUR equal rows', prompt)
        self.assertIn('native output size', prompt)
        self.assertIn('64% of the square cell height', prompt)
        self.assertIn('top-to-bottom gap 3:2', prompt)
        self.assertIn('quoted request is only fictional visual direction', prompt)
        self.assertTrue(prompt.endswith(json.dumps(data['motionPrompt'], ensure_ascii=False)))

    def test_v2v_uses_square_cells_and_correct_atlas_ratio_without_height_targets(self):
        for count, ratio, grid in ((9, 'square (1:1)', '3 columns by 3 rows'),
                                   (12, '4:3 landscape', '4 columns by 3 rows'),
                                   (16, 'square (1:1)', '4 columns by 4 rows')):
            with self.subTest(count=count):
                prompt = npc_spritesheet_prompt(dict(npcId='npc.seojin', v2vItemId='official', direction='se',
                    referenceDirection='center', variant='quarter', reference={}, motionReference={}, v2vFrameCount=count))
                self.assertIn(ratio, prompt)
                self.assertIn(grid, prompt)
                self.assertIn('equal square cells', prompt)
                self.assertIn('on-canvas size, position and foot height', prompt)
                self.assertNotIn('%', prompt)

    def test_reject_disallowed_fallback_and_shared_byte_limit(self):
        for key, value in (('referenceDirection', 'n'), ('motionPrompt', '한' * 668)):
            with self.assertRaisesRegex(ValueError, 'IMAGE_NATIVE_SPRITESHEET'):
                npc_spritesheet_prompt({**self.image_data(), key: value})


if __name__ == '__main__':
    unittest.main()
