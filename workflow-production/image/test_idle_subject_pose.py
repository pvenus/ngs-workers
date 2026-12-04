import unittest
from pathlib import Path
from runpy import run_path

api = run_path(str(Path(__file__).with_name('portrait-native.py')))


class IdleSubjectPromptTests(unittest.TestCase):
    def test_named_and_standard_idle_allow_humanoid_animal_and_other(self):
        for art, pose in [('Weasel with four paws and tail', 'Natural low crouch'),
                          ('Human in a robe', 'Relaxed upright pose'),
                          ('Small hovering light', 'Hold shape just off ground')]:
            for style in ['', 'named-portrait.v1', 'pixel-sprite.v1']:
                with self.subTest(art=art, style=style):
                    value = api['prompt']({'character': {'name': 'NPC'}, 'reference': {},
                        'artDirection': art, 'poseDirection': pose, 'imageStyle': style, 'posePreset': 'idle'}, None, {})
                    for part in (art, pose, 'Humanoid:', 'Animal:', 'Other or incorporeal form:', 'entire intended form'):
                        self.assertIn(part, value)
                    for part in ('head to shoes', 'same human character', 'feet shoulder-width apart'):
                        self.assertNotIn(part, value)

    def test_six_angle_keeps_existing_subject_without_new_idle_pose(self):
        value = api['prompt']({'character': {'name': 'NPC'}, 'reference': {}, 'direction': 'n',
            'artDirection': 'An alert weasel', 'poseDirection': 'Keep the exact stance',
            'imageStyle':'original-eight-way.v1'}, None, {'n': 'back view'})
        self.assertIn('back view', value)
        self.assertIn('Keep the exact stance', value)
        self.assertIn('entire intended form', value)
        self.assertNotIn('head to shoes', value)
        self.assertNotIn('For idle,', value)

    def test_legacy_idle_does_not_inject_a_human_pose_constant(self):
        class Legacy:
            POSES = {'idle': 'Force the old humanoid stance'}
        value = api['prompt']({'character': {'name': 'NPC'}, 'reference': {}, 'intent': 'Weasel pose',
            'planningContent': 'Natural animal posture', 'conceptSources': []}, Legacy, {})
        self.assertIn('Animal:', value)
        self.assertNotIn('Force the old humanoid stance', value)

    def test_animals_do_not_inherit_upright_cell_scale_or_equipment(self):
        value = api['npc_spritesheet_prompt']({'npcId':'npc.weasel','direction':'n','referenceDirection':'n',
            'variant':'quarter','motionPrompt':'Look around','reference':{}})
        self.assertIn('For humanoids in an upright base stance', value)
        self.assertIn('For animals and other body forms', value)
        self.assertIn('If the subject carries equipment', value)
        self.assertNotIn('one equipment hand', value)
