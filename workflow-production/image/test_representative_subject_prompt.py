import unittest
from pathlib import Path
from runpy import run_path

prompt = run_path(str(Path(__file__).with_name('portrait-native.py')))['prompt']


class RepresentativeSubjectPromptTests(unittest.TestCase):
    def assemble(self, art, pose, **extra):
        return prompt({'character': {'name': 'Fixture'}, 'artDirection': art,
                       'poseDirection': pose, **extra}, None, {})

    def test_nonhuman_and_incorporeal_use_their_own_form(self):
        for art, pose in [('A small weasel with a curved tail', 'Low to the ground'),
                          ('One faint floating light with no face or limbs', 'A narrow shape tilted left')]:
            with self.subTest(art=art):
                rendered = self.assemble(art, pose)
                self.assertIn(art, rendered)
                self.assertIn(pose, rendered)
                self.assertIn('entire intended form', rendered)
                self.assertNotIn('human NPC', rendered)
                self.assertNotIn('head to shoes', rendered)

    def test_human_appearance_remains_available_from_the_plan(self):
        art = 'An elderly man in a plain robe and brown shoes'
        self.assertIn(art, self.assemble(art, 'Standing upright'))

    def test_existing_idle_reference_instructions_are_unchanged(self):
        self.assertIn('full-body noncombat idle portrait',
                      self.assemble('A person', 'Standing', reference={}))

    def test_legacy_representative_also_has_no_required_human_anatomy(self):
        rendered = prompt({'character': {'name': 'Fixture'}, 'intent': 'One floating light',
                           'sourceRefs': [], 'planningContent': 'No anatomy', 'conceptSources': []}, None, {})
        self.assertIn('One floating light', rendered)
        self.assertIn('complete intended form', rendered)
        self.assertNotIn('garment and shoes', rendered)


if __name__ == '__main__':
    unittest.main()
