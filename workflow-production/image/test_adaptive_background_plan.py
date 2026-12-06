import unittest
from adaptive_background_plan import validate, prompt
def answer(n):
    return {'parts':[dict(id=f'part-{i}',meaning=f'요소 {i}',band=('far','middle','near')[i%3],depth=.4,
        box=[0,0,400,500],positive=[[100,300]],negative=[]) for i in range(n)],
        'groundBoundary':[[0,600],[500,663],[1000,600]]}
class PlanTest(unittest.TestCase):
    def test_counts_are_dynamic(self):
        for n in (1,7,9,12,14,24):self.assertEqual(len(validate(answer(n))['parts']),n)
        for n in (0,25):
            with self.assertRaises(ValueError):validate(answer(n))
        self.assertIn('roughly three',prompt('폐가'))
    def test_rejects_bad_points_and_ids(self):
        p=answer(14)
        p['parts'][6]['positive']=[[900,200]]
        with self.assertRaises(ValueError):validate(p)
        p=answer(14)
        p['parts'][6]['id']=p['parts'][2]['id']
        with self.assertRaises(ValueError):validate(p)
if __name__=='__main__':
    unittest.main()
